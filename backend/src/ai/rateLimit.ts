import type { CacheAdapter } from '../cache/client.js';

export interface GenerationRateLimitResult {
  allowed: boolean;
  used: number;
  remaining: number;
  /** Seconds until the UTC-day quota reset; present when the daily limit is reached. */
  retryAfterSeconds?: number;
  /** True when generations are disabled by the kill-switch (no counter was touched). */
  disabled?: boolean;
}

export interface GenerationRateReservation {
  quota: GenerationRateLimitResult;
  commit: () => Promise<void>;
  release: () => Promise<void>;
}

export interface GenerationRateLimiter {
  consume: (userId: string) => Promise<GenerationRateLimitResult>;
  reserve?: (userId: string) => Promise<GenerationRateReservation>;
}

interface RedisGenerationRateLimiterOptions {
  incrementWithExpiry: CacheAdapter['incrementWithExpiry'];
  reserveWithExpiry?: CacheAdapter['reserveWithExpiry'];
  releaseReservation?: CacheAdapter['releaseReservation'];
  clock?: () => Date;
  /** Daily provider attempts allowed per user. Defaults to the README product limit (5). */
  dailyLimit?: number;
  /** Kill-switch: when true every consume/reserve is denied as disabled without touching the counter. */
  disabled?: boolean;
}

/** Product default (README): five AI generations per UTC day per user. */
export const DEFAULT_AI_GENERATION_DAILY_LIMIT = 5;
/** Accepted bounds for the configured daily limit; above the max the limit would be effectively-absent again. */
export const AI_GENERATION_DAILY_LIMIT_MIN = 1;
export const AI_GENERATION_DAILY_LIMIT_MAX = 1000;

const assertValidDailyLimit = (dailyLimit: number): void => {
  if (!Number.isInteger(dailyLimit) || dailyLimit < AI_GENERATION_DAILY_LIMIT_MIN || dailyLimit > AI_GENERATION_DAILY_LIMIT_MAX) {
    throw new RangeError(
      `AI generation daily limit must be an integer between ${AI_GENERATION_DAILY_LIMIT_MIN} and ${AI_GENERATION_DAILY_LIMIT_MAX}`,
    );
  }
};

/** Validates a configured daily limit (fail-fast at startup / construction). */
export const assertValidAiGenerationDailyLimit = assertValidDailyLimit;

const utcDayKey = (date: Date): string => date.toISOString().slice(0, 10);

const secondsUntilNextUtcDay = (date: Date): number => {
  const nextDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
  return Math.max(1, Math.ceil((nextDay.getTime() - date.getTime()) / 1000) + 60);
};

/**
 * Per-user daily quota for AI generation provider *attempts*.
 *
 * Counting semantics (issue #93): routes reserve one unit before each
 * provider attempt and commit it as soon as the provider has been reached
 * (a returned draft, a provider error, or a rejected draft all consumed a
 * provider call); only failures before dispatch (consent/capacity aborts)
 * release the reservation. The kill-switch denies without touching the
 * counter, so re-enabling generations resumes the same daily quota.
 */
export const createRedisGenerationRateLimiter = ({
  incrementWithExpiry,
  reserveWithExpiry,
  releaseReservation,
  clock = () => new Date(),
  dailyLimit = DEFAULT_AI_GENERATION_DAILY_LIMIT,
  disabled = false,
}: RedisGenerationRateLimiterOptions): GenerationRateLimiter => {
  assertValidDailyLimit(dailyLimit);
  const disabledResult = (): GenerationRateLimitResult => ({
    allowed: false,
    used: 0,
    remaining: 0,
    disabled: true,
  });
  return {
    consume: async (userId) => {
      if (disabled) return disabledResult();
      const now = clock();
      const count = await incrementWithExpiry(`ikuck:ai-generations:${userId}:${utcDayKey(now)}`, secondsUntilNextUtcDay(now));
      const allowed = count <= dailyLimit;
      return {
        allowed,
        used: count,
        remaining: Math.max(0, dailyLimit - count),
        ...(allowed ? {} : { retryAfterSeconds: secondsUntilNextUtcDay(now) }),
      };
    },
    reserve: async (userId) => {
      if (disabled) {
        return {
          quota: disabledResult(),
          commit: async () => undefined,
          release: async () => undefined,
        };
      }
      const now = clock();
      const key = `ikuck:ai-generations:${userId}:${utcDayKey(now)}`;
      const ttl = secondsUntilNextUtcDay(now);
      const result = reserveWithExpiry === undefined
        ? await incrementWithExpiry(key, ttl).then((used) => ({
          allowed: used <= dailyLimit,
          used,
        }))
        : await reserveWithExpiry(key, dailyLimit, ttl);
      const quota: GenerationRateLimitResult = {
        allowed: result.allowed,
        used: result.used,
        remaining: Math.max(0, dailyLimit - result.used),
        ...(result.allowed ? {} : { retryAfterSeconds: ttl }),
      };
      let state: 'reserved' | 'committed' | 'released' = result.allowed ? 'reserved' : 'released';
      return {
        quota,
        commit: async () => {
          if (state === 'reserved') state = 'committed';
        },
        release: async () => {
          if (state !== 'reserved') return;
          state = 'released';
          if (releaseReservation !== undefined) await releaseReservation(key);
        },
      };
    },
  };
};
