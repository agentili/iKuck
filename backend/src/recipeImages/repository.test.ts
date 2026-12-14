import { describe, expect, it, vi } from 'vitest';
import type { ApplicationDatabase } from '../db/client.js';
import type { ImageConfig } from './config.js';
import { createImageProvider } from './providers.js';
import { runImageTick } from './repository.js';

type Database = ApplicationDatabase['db'];
type Provider = ReturnType<typeof createImageProvider>;

const baseConfig: ImageConfig = {
  enabled: true,
  provider: 'openai',
  apiKey: 'test',
  model: 'image-model',
  visionModel: 'vision-model',
  dailyLimit: 5,
  generationsDisabled: false,
};

// Issue #93 follow-up (Muso review): already-queued jobs must not reach the
// provider (search/generate) or the separate image quota while the global
// kill-switch is on. The tick returns before claiming any job.
describe('recipe image worker kill-switch (issue #93)', () => {
  it('does not claim jobs or call the provider when generations are disabled', async () => {
    const tx = { execute: vi.fn(async () => []) };
    const db = { transaction: vi.fn(async () => undefined) };
    const provider = { search: vi.fn(async () => null), generate: vi.fn(async () => null) };
    await runImageTick(
      db as unknown as Database,
      { ...baseConfig, generationsDisabled: true },
      provider as unknown as Provider,
    );
    expect(db.transaction).not.toHaveBeenCalled();
    expect(tx.execute).not.toHaveBeenCalled();
    expect(provider.search).not.toHaveBeenCalled();
    expect(provider.generate).not.toHaveBeenCalled();
  });

  it('claims work as before when the kill-switch is off', async () => {
    const txExecute = vi.fn(async () => []);
    const tx = { execute: txExecute };
    const db = {
      transaction: vi.fn(async (callback: (arg: { execute: typeof txExecute }) => Promise<unknown>) => callback(tx)),
    };
    const provider = { search: vi.fn(async () => null), generate: vi.fn(async () => null) };
    await runImageTick(
      db as unknown as Database,
      { ...baseConfig, generationsDisabled: false },
      provider as unknown as Provider,
    );
    // The claim transaction ran (and found no job), so the gate is open;
    // with no claimed job the provider is still untouched.
    expect(db.transaction).toHaveBeenCalledTimes(1);
    expect(provider.search).not.toHaveBeenCalled();
    expect(provider.generate).not.toHaveBeenCalled();
  });
});
