import { describe, expect, it, vi } from 'vitest';
import type { ApplicationDatabase } from '../db/client.js';
import type { SyncRepository } from '../sync/repository.js';
import { createDrizzleProfileRepository } from './repository.js';

const sync = { readAll: vi.fn().mockResolvedValue([]) } as unknown as SyncRepository;

describe('Drizzle profile repository', () => {
  it('self-heals a missing profile row instead of returning null', async () => {
    const healed = { displayName: null, updatedAt: new Date('2026-09-13T12:00:00.000Z') };
    const limit = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([healed]);
    const select = vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(() => ({ limit })) })) }));
    const onConflictDoNothing = vi.fn().mockResolvedValue(undefined);
    const values = vi.fn(() => ({ onConflictDoNothing }));
    const insert = vi.fn(() => ({ values }));
    const database = { select, insert } as unknown as ApplicationDatabase['db'];
    const repository = createDrizzleProfileRepository(database, sync);

    await expect(repository.getProfile('google-user-1')).resolves.toEqual(healed);
    expect(values).toHaveBeenCalledWith({ userId: 'google-user-1' });
    expect(onConflictDoNothing).toHaveBeenCalledOnce();
  });

  it('returns 401 session_required instead of a generic 500 when the account is gone on export', async () => {
    const limit = vi.fn().mockResolvedValue([]);
    const select = vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(() => ({ limit })) })) }));
    const database = { select } as unknown as ApplicationDatabase['db'];
    const repository = createDrizzleProfileRepository(database, sync);

    await expect(repository.exportAccount('missing-user'))
      .rejects.toMatchObject({ code: 'session_required', status: 401 });
  });

  it('returns null instead of a foreign-key 500 when the account vanished before self-healing', async () => {
    const limit = vi.fn().mockResolvedValue([]);
    const select = vi.fn(() => ({ from: vi.fn(() => ({ where: vi.fn(() => ({ limit })) })) }));
    const fkViolation = Object.assign(new Error('insert violates foreign key constraint'), { code: '23503' });
    const insert = vi.fn(() => ({ values: vi.fn(() => ({ onConflictDoNothing: vi.fn().mockRejectedValue(fkViolation) })) }));
    const database = { select, insert } as unknown as ApplicationDatabase['db'];
    const repository = createDrizzleProfileRepository(database, sync);
    await expect(repository.getProfile('deleted-user')).resolves.toBeNull();
  });
});
