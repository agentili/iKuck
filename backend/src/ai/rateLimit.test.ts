import { describe, expect, it, vi } from 'vitest';
import {
  createRedisGenerationRateLimiter,
} from './rateLimit.js';

describe('AI generation rate limiter', () => {
  it('allows only five generations per day by default (README product limit)', async () => {
    let used = 0;
    const incrementWithExpiry = vi.fn(async () => used += 1);
    const limiter = createRedisGenerationRateLimiter({
      incrementWithExpiry,
      clock: () => new Date('2026-09-13T12:00:00.000Z'),
    });

    await expect(limiter.consume('user-1')).resolves.toEqual({ allowed: true, used: 1, remaining: 4 });
    await limiter.consume('user-1');
    await limiter.consume('user-1');
    await limiter.consume('user-1');
    await expect(limiter.consume('user-1')).resolves.toEqual({ allowed: true, used: 5, remaining: 0 });
    const sixth = await limiter.consume('user-1');
    expect(sixth.allowed).toBe(false);
    expect(sixth.used).toBe(6);
    expect(sixth.remaining).toBe(0);
    expect(incrementWithExpiry).toHaveBeenCalledWith(expect.stringContaining('2026-09-13'), expect.any(Number));
  });

  it('reports seconds until the UTC-day reset when the daily limit is reached', async () => {
    let used = 0;
    const limiter = createRedisGenerationRateLimiter({
      incrementWithExpiry: vi.fn(async () => used += 1),
      clock: () => new Date('2026-09-13T12:00:00.000Z'),
    });
    for (let index = 0; index < 5; index += 1) await limiter.consume('user-1');

    const exhausted = await limiter.consume('user-1');
    expect(exhausted.allowed).toBe(false);
    expect(exhausted.retryAfterSeconds).toBeGreaterThan(0);
    expect(exhausted.retryAfterSeconds).toBeLessThanOrEqual(12 * 3600 + 120);
  });

  it('honours a configured daily limit instead of the default', async () => {
    let used = 0;
    const limiter = createRedisGenerationRateLimiter({
      incrementWithExpiry: vi.fn(async () => used += 1),
      dailyLimit: 2,
      clock: () => new Date('2026-09-13T12:00:00.000Z'),
    });

    await expect(limiter.consume('user-1')).resolves.toMatchObject({ allowed: true, used: 1, remaining: 1 });
    await expect(limiter.consume('user-1')).resolves.toMatchObject({ allowed: true, used: 2, remaining: 0 });
    await expect(limiter.consume('user-1')).resolves.toMatchObject({ allowed: false, remaining: 0 });
  });

  it('uses a new UTC key on the next day so the daily quota resets', async () => {
    const keys: Array<[string, number]> = [];
    let currentDay = new Date('2026-09-13T23:59:59.000Z');
    const perKey = new Map<string, number>();
    const incrementWithExpiry = vi.fn(async (key: string) => {
      const next = (perKey.get(key) ?? 0) + 1;
      perKey.set(key, next);
      keys.push([key, next]);
      return next;
    });
    const limiter = createRedisGenerationRateLimiter({
      incrementWithExpiry,
      dailyLimit: 1,
      clock: () => currentDay,
    });

    await expect(limiter.consume('user-1')).resolves.toMatchObject({ allowed: true, used: 1, remaining: 0 });
    await expect(limiter.consume('user-1')).resolves.toMatchObject({ allowed: false });

    currentDay = new Date('2026-09-14T00:00:01.000Z');
    await expect(limiter.consume('user-1')).resolves.toMatchObject({ allowed: true, used: 1, remaining: 0 });
    expect(incrementWithExpiry.mock.calls[0]?.[0]).toContain('2026-09-13');
    expect(incrementWithExpiry.mock.calls[2]?.[0]).toContain('2026-09-14');
    expect(keys.map(([key]) => key)).toEqual([
      expect.stringContaining('2026-09-13'),
      expect.stringContaining('2026-09-13'),
      expect.stringContaining('2026-09-14'),
    ]);
  });

  it('rejects invalid configured daily limits at construction (fail-fast)', () => {
    const incrementWithExpiry = vi.fn(async () => 1);
    for (const dailyLimit of [0, -1, 1.5, Number.NaN, 1001]) {
      expect(() => createRedisGenerationRateLimiter({ incrementWithExpiry, dailyLimit })).toThrow();
    }
    expect(() => createRedisGenerationRateLimiter({ incrementWithExpiry, dailyLimit: 1 })).not.toThrow();
    expect(() => createRedisGenerationRateLimiter({ incrementWithExpiry, dailyLimit: 1000 })).not.toThrow();
  });

  it('kill-switch: consume is denied as disabled without touching the counter', async () => {
    const incrementWithExpiry = vi.fn(async () => 1);
    const limiter = createRedisGenerationRateLimiter({
      incrementWithExpiry,
      disabled: true,
      clock: () => new Date('2026-09-13T12:00:00.000Z'),
    });

    await expect(limiter.consume('user-1')).resolves.toEqual({
      allowed: false, used: 0, remaining: 0, disabled: true,
    });
    expect(incrementWithExpiry).not.toHaveBeenCalled();
  });

  it('kill-switch: reserve is denied as disabled without touching the counter', async () => {
    const reserveWithExpiry = vi.fn().mockResolvedValue({ allowed: true, used: 1 });
    const releaseReservation = vi.fn().mockResolvedValue(0);
    const limiter = createRedisGenerationRateLimiter({
      incrementWithExpiry: vi.fn(),
      reserveWithExpiry,
      releaseReservation,
      disabled: true,
      clock: () => new Date('2026-09-13T12:00:00.000Z'),
    });

    const reservation = await limiter.reserve?.('user-1');
    expect(reservation?.quota).toEqual({ allowed: false, used: 0, remaining: 0, disabled: true });
    await reservation?.commit();
    await reservation?.release();
    expect(reserveWithExpiry).not.toHaveBeenCalled();
    expect(releaseReservation).not.toHaveBeenCalled();
  });

  it('reserves atomically with the configured limit and commits without releasing a successful slot', async () => {
    const reserveWithExpiry = vi.fn().mockResolvedValue({ allowed: true, used: 1 });
    const releaseReservation = vi.fn().mockResolvedValue(0);
    const limiter = createRedisGenerationRateLimiter({
      incrementWithExpiry: vi.fn(),
      reserveWithExpiry,
      releaseReservation,
      clock: () => new Date('2026-09-13T12:00:00.000Z'),
    });

    const reservation = await limiter.reserve?.('user-1');

    expect(reservation?.quota).toEqual({ allowed: true, used: 1, remaining: 4 });
    await reservation?.commit();
    expect(releaseReservation).not.toHaveBeenCalled();
    expect(reserveWithExpiry).toHaveBeenCalledWith(expect.stringContaining('2026-09-13'), 5, expect.any(Number));
  });

  it('releases a reserved slot when generation fails', async () => {
    const releaseReservation = vi.fn().mockResolvedValue(0);
    const reservation = await createRedisGenerationRateLimiter({
      incrementWithExpiry: vi.fn(),
      reserveWithExpiry: vi.fn().mockResolvedValue({ allowed: true, used: 1 }),
      releaseReservation,
    }).reserve?.('user-1');

    await reservation?.release();
    await reservation?.release();

    expect(reservation?.quota).toMatchObject({ allowed: true, used: 1 });
    expect(releaseReservation).toHaveBeenCalledOnce();
  });
});
