import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AuthService } from '../auth/service.js';
import { hashOpaqueToken } from '../auth/tokens.js';
import { imageRoutes } from './routes.js';

const appOrigin = 'http://127.0.0.1:5173';
const authService = {
  authenticate: async () => ({
    id: 'session',
    userId: 'user-1',
    emailVerifiedAt: new Date(),
    csrfTokenHash: hashOpaqueToken('csrf-token'),
  }),
} as unknown as AuthService;

const stubImageEnv = (generationsDisabled: boolean) => {
  vi.stubEnv('RECIPE_IMAGES_ENABLED', 'true');
  vi.stubEnv('RECIPE_IMAGE_PROVIDER', 'openai');
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  vi.stubEnv('RECIPE_IMAGE_MODEL', 'image-model');
  vi.stubEnv('RECIPE_IMAGE_VISION_MODEL', 'vision-model');
  vi.stubEnv('AI_GENERATIONS_DISABLED', generationsDisabled ? 'true' : 'false');
};

afterEach(() => {
  vi.unstubAllEnvs();
});

// Issue #93 follow-up (Muso review): the global kill-switch must refuse
// image queueing before any consent/DB work, without touching the separate
// recipe-image quota. With the switch off the queueing behaviour is unchanged.
describe('recipe image routes kill-switch (issue #93)', () => {
  it('refuses the collection queue with 503 ai_generations_disabled and never touches the DB', async () => {
    stubImageEnv(true);
    const db = {
      execute: vi.fn(async () => { throw new Error('db must not be touched'); }),
      transaction: vi.fn(async () => { throw new Error('db must not be touched'); }),
    };
    const app = Fastify();
    await app.register(imageRoutes(db as unknown as Parameters<typeof imageRoutes>[0], authService, appOrigin));
    try {
      const cookie = 'ikuck_session=session-token';
      const response = await app.inject({
        method: 'POST',
        url: '/v1/recipe-images/generate',
        headers: { origin: appOrigin, cookie, 'x-csrf-token': 'csrf-token' },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: 'ai_generations_disabled', message: 'AI generations are temporarily disabled' });
      expect(db.execute).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('refuses a single catalog image with 503 ai_generations_disabled and never touches the DB', async () => {
    stubImageEnv(true);
    const db = {
      execute: vi.fn(async () => { throw new Error('db must not be touched'); }),
      transaction: vi.fn(async () => { throw new Error('db must not be touched'); }),
    };
    const app = Fastify();
    await app.register(imageRoutes(db as unknown as Parameters<typeof imageRoutes>[0], authService, appOrigin));
    try {
      const cookie = 'ikuck_session=session-token';
      const response = await app.inject({
        method: 'POST',
        url: '/v1/recipe-images/pollo-al-limone/generate?kind=catalog',
        headers: { origin: appOrigin, cookie, 'x-csrf-token': 'csrf-token' },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: 'ai_generations_disabled' });
      expect(db.execute).not.toHaveBeenCalled();
      expect(db.transaction).not.toHaveBeenCalled();
    } finally { await app.close(); }
  });

  it('queues as before when the kill-switch is off', async () => {
    stubImageEnv(false);
    const consentRow = [{ payload: { enabled: true, imagePolicyVersion: 'recipe-images-v2', imageProvider: 'openai' } }];
    const txExecute = vi.fn(async () => []);
    const tx = { execute: txExecute };
    const db = {
      execute: vi.fn(async () => consentRow),
      transaction: vi.fn(async (callback: (arg: { execute: typeof txExecute }) => Promise<unknown>) => callback(tx)),
    };
    const app = Fastify();
    await app.register(imageRoutes(db as unknown as Parameters<typeof imageRoutes>[0], authService, appOrigin));
    try {
      const cookie = 'ikuck_session=session-token';
      const response = await app.inject({
        method: 'POST',
        url: '/v1/recipe-images/generate',
        headers: { origin: appOrigin, cookie, 'x-csrf-token': 'csrf-token' },
      });
      expect(response.statusCode).toBe(202);
      expect(response.json()).toEqual({ queued: 0 });
      expect(db.transaction).toHaveBeenCalledTimes(1);
    } finally { await app.close(); }
  });
});
