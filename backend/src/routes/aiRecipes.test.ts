import { describe, expect, it, vi } from 'vitest';
import type { AiConsent, DietProfilePayload, GeneratedRecipe, GeneratedRecipeDraft } from '@ikuck/shared/contracts';
import { AI_RECIPE_MAX_GENERATION_INGREDIENTS } from '@ikuck/shared/limits';
import { createApp } from '../app.js';
import type { AuthService } from '../auth/service.js';
import { hashOpaqueToken } from '../auth/tokens.js';
import type { GenerationRateLimiter } from '../ai/rateLimit.js';
import { createMemorySyncRepository, DEFAULT_AI_CONSENT_REVISION } from '../sync/repository.js';
import type { DinnerReconstructionProvider } from '../providers/types.js';
import type { RecipeGenerationProvider } from '../providers/types.js';
import { ProviderTimeoutError } from '../providers/types.js';

const appOrigin = 'http://127.0.0.1:5173';
const headers = {
  cookie: 'ikuck_session=session-token',
  origin: appOrigin,
  'x-csrf-token': 'csrf-token',
};

const profile: DietProfilePayload = {
  diet: 'vegan',
  excludedAllergens: [],
  nutrition: { maxCaloriesPerServing: null, minProteinGramsPerServing: null },
};

const generatedDraft: GeneratedRecipeDraft = {
  title: 'Ceci croccanti',
  description: 'Una ricetta semplice e veloce.',
  ingredients: [{ name: 'Ceci', amount: '240 g' }],
  steps: ['Scola i ceci.', 'Rosolali in padella.'],
  diets: ['vegan'],
  allergens: [],
};

const session = (userId = 'user-1') => ({
  id: `session-${userId}`,
  userId,
  email: `${userId}@example.com`,
  emailVerifiedAt: new Date('2026-09-24T00:00:00.000Z'),
  csrfTokenHash: hashOpaqueToken('csrf-token'),
  expiresAt: new Date('2026-10-12T12:00:00.000Z'),
});

interface AiAppOptions {
  userId?: string;
  authenticated?: boolean;
  provider?: RecipeGenerationProvider;
  dinnerProvider?: DinnerReconstructionProvider;
  limiter?: GenerationRateLimiter;
  recipeProvider?: 'openai' | 'gemini';
}

const createAiApp = ({
  userId = 'user-1',
  authenticated = true,
  provider = { generate: vi.fn().mockResolvedValue(generatedDraft) },
  dinnerProvider = { reconstruct: vi.fn().mockResolvedValue([]) },
  limiter = { consume: vi.fn().mockResolvedValue({ allowed: true, used: 1, remaining: 4 }) },
  recipeProvider = 'openai',
}: AiAppOptions = {}) => {
  const repository = createMemorySyncRepository();
  const authService = {
    authenticate: vi.fn().mockResolvedValue(authenticated ? session(userId) : null),
  } as unknown as AuthService;
  const app = createApp({
    database: { ping: async () => undefined },
    cache: { ping: async () => undefined },
    auth: { service: authService, appOrigin, secureCookies: false },
    aiRecipes: { provider, dinnerReconstructionProvider: dinnerProvider, limiter, repository, authService, appOrigin, recipeProvider },
  });
  return { app, repository, provider, limiter };
};

const consent = async (app: ReturnType<typeof createApp>, enabled: boolean): Promise<AiConsent> => {
  const current = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
  const response = await app.inject({
    method: 'PUT', url: '/v1/ai-recipes/consent', headers,
    payload: {
      enabled,
      ...(enabled ? {
        homeProvider: current.json().selectedProvider,
        expectedRevision: current.json().consent.updatedAt,
      } : {}),
    },
  });
  expect(response.statusCode).toBe(200);
  return response.json().consent as AiConsent;
};

const generate = (
  app: ReturnType<typeof createApp>,
  input: Partial<{
    dietProfile: DietProfilePayload;
    dishTitle: string;
    dishDescription: string;
    constraints: string[];
    ingredients: string[];
    existingRecipes: Array<{ title: string; ingredients: Array<{ name: string; amount: string }> }>;
  }> = {},
) => app.inject({
  method: 'POST',
  url: '/v1/ai-recipes',
  headers,
  payload: {
    ...(input.dishTitle === undefined ? {} : { dishTitle: input.dishTitle }),
    ...(input.dishDescription === undefined ? {} : { dishDescription: input.dishDescription }),
    ingredients: input.ingredients ?? ['Ceci', 'Pomodoro'],
    constraints: input.constraints ?? ['Una sola padella'],
    dietProfile: input.dietProfile ?? profile,
    existingRecipes: input.existingRecipes ?? [],
  },
});

const saveRecipe = (app: ReturnType<typeof createApp>, recipe: unknown) => app.inject({
  method: 'POST',
  url: '/v1/ai-recipes/save',
  headers,
  payload: { recipe },
});

describe('AI recipe routes', () => {
  it('grants only chat consent for the selected provider through the verified endpoint', async () => {
    const { app } = createAiApp();
    const current = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
    const response = await app.inject({ method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { enabled: true, chatProvider: 'openai', chatPolicyVersion: 'chef-chat-v1', expectedRevision: current.json().consent.updatedAt },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().consent).toMatchObject({ enabled: true, chatProvider: 'openai', chatPolicyVersion: 'chef-chat-v1' });
    expect(response.json().consent).not.toHaveProperty('homeProvider');
    expect(response.json().consent).not.toHaveProperty('dinnerProvider');
    await app.close();
  });

  it('rejects a chat grant combined with global revocation', async () => {
    const { app } = createAiApp();
    const initial = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
    const granted = await app.inject({ method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { enabled: true, chatProvider: 'openai', chatPolicyVersion: 'chef-chat-v1', expectedRevision: initial.json().consent.updatedAt },
    });
    expect(granted.statusCode).toBe(200);
    const conflicting = await app.inject({ method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { enabled: false, chatProvider: 'openai', chatPolicyVersion: 'chef-chat-v1', expectedRevision: granted.json().consent.updatedAt },
    });
    expect(conflicting.statusCode).toBe(403);
    const after = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
    expect(after.json().consent).toEqual(granted.json().consent);
    await app.close();
  });

  it('fails closed for legacy consent enables without a current revision', async () => {
    const { app, repository } = createAiApp();

    const current = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
    expect(current.statusCode).toBe(200);
    expect(current.json().consent).toEqual({ enabled: false, updatedAt: '1970-01-01T00:00:00.000Z' });
    const legacyEnable = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers, payload: { enabled: true },
    });

    expect(legacyEnable.statusCode).toBe(428);
    expect(legacyEnable.json()).toMatchObject({ code: 'ai_consent_revision_required' });
    await expect(repository.readEntity('user-1', 'ai_consent', 'profile')).resolves.toBeNull();
    await app.close();
  });

  it('requires an explicit server-selected Home provider as well as a revision for legacy enables', async () => {
    const { app, repository } = createAiApp();
    const current = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });

    const oldClient = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { enabled: true, expectedRevision: current.json().consent.updatedAt },
    });

    expect(oldClient.statusCode).toBe(428);
    expect(oldClient.json()).toMatchObject({ code: 'ai_consent_revision_required' });
    await expect(repository.readEntity('user-1', 'ai_consent', 'profile')).resolves.toBeNull();
    await app.close();
  });

  it('accepts the exact image-only consent request without creating Home, Dinner or chat grants', async () => {
    vi.stubEnv('RECIPE_IMAGES_ENABLED', 'true');
    vi.stubEnv('RECIPE_IMAGE_PROVIDER', 'openai');
    vi.stubEnv('RECIPE_IMAGE_MODEL', 'test-image');
    vi.stubEnv('RECIPE_IMAGE_VISION_MODEL', 'test-vision');

    vi.stubEnv('OPENAI_API_KEY', 'test-image-provider');
    const { app, repository, provider } = createAiApp({ recipeProvider: 'gemini' });

    try {
      const current = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
      const imageOnlyPayload = {
        enabled: true,
        imagePolicyVersion: 'recipe-images-v2',
        imageProvider: current.json().selectedImageProvider as 'openai',
        expectedRevision: current.json().consent.updatedAt as string,
      };
      const granted = await app.inject({ method: 'PUT', url: '/v1/ai-recipes/consent', headers, payload: imageOnlyPayload });

      expect(current.json().selectedProvider).toBe('gemini');
      expect(current.json().selectedImageProvider).toBe('openai');
      expect(granted.statusCode).toBe(200);
      expect(granted.json().consent).toMatchObject({
        enabled: true,
        imagePolicyVersion: 'recipe-images-v2',
        imageProvider: 'openai',
      });
      expect(granted.json().consent).not.toHaveProperty('homeProvider');
      expect(granted.json().consent).not.toHaveProperty('dinnerProvider');
      expect(granted.json().consent).not.toHaveProperty('chatProvider');
      await expect(repository.readEntity('user-1', 'ai_consent', 'profile')).resolves.toMatchObject({
        payload: { enabled: true, imagePolicyVersion: 'recipe-images-v2', imageProvider: 'openai' },
      });
      await expect(repository.withAiConsentDispatch('user-1', { kind: 'home', provider: 'gemini' }, async () => 'dispatched'))
        .rejects.toMatchObject({ code: 'ai_consent_required' });
      const homeGeneration = await generate(app);
      expect(homeGeneration.statusCode).toBe(403);
      expect(homeGeneration.json()).toMatchObject({ code: 'ai_consent_required' });
      expect(provider.generate).not.toHaveBeenCalled();

      const missingRevision = await app.inject({
        method: 'PUT', url: '/v1/ai-recipes/consent', headers,
        payload: { enabled: true, imagePolicyVersion: 'recipe-images-v2', imageProvider: 'openai' },
      });
      expect(missingRevision.statusCode).toBe(428);
      expect(missingRevision.json()).toMatchObject({ code: 'ai_consent_revision_required' });

      const staleRevision = await app.inject({
        method: 'PUT', url: '/v1/ai-recipes/consent', headers,
        payload: { ...imageOnlyPayload, expectedRevision: current.json().consent.updatedAt },
      });
      expect(staleRevision.statusCode).toBe(409);
      expect(staleRevision.json()).toMatchObject({ code: 'ai_consent_revision_conflict' });

      const mismatchedProvider = await app.inject({
        method: 'PUT', url: '/v1/ai-recipes/consent', headers,
        payload: { ...imageOnlyPayload, imageProvider: 'gemini', expectedRevision: granted.json().consent.updatedAt },
      });
      expect(mismatchedProvider.statusCode).toBe(409);
      expect(mismatchedProvider.json()).toMatchObject({ code: 'ai_provider_mismatch' });

      const revoked = await app.inject({ method: 'PUT', url: '/v1/ai-recipes/consent', headers, payload: { enabled: false } });
      expect(revoked.statusCode).toBe(200);
      expect(revoked.json().consent).toMatchObject({ enabled: false });
      expect(revoked.json().consent).not.toHaveProperty('imagePolicyVersion');
      expect(revoked.json().consent).not.toHaveProperty('imageProvider');
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it('rejects image consent while the server image service is disabled', async () => {
    vi.stubEnv('RECIPE_IMAGES_ENABLED', 'false');
    const { app, repository } = createAiApp();

    try {
      const current = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
      const response = await app.inject({
        method: 'PUT', url: '/v1/ai-recipes/consent', headers,
        payload: {
          enabled: true,
          imagePolicyVersion: 'recipe-images-v2',
          imageProvider: 'openai',
          expectedRevision: current.json().consent.updatedAt,
        },
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: 'provider_unavailable' });
      await expect(repository.readEntity('user-1', 'ai_consent', 'profile')).resolves.toBeNull();
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it('rejects image consent when the enabled image service is incompletely configured', async () => {
    vi.stubEnv('RECIPE_IMAGES_ENABLED', 'true');
    vi.stubEnv('RECIPE_IMAGE_PROVIDER', 'openai');
    vi.stubEnv('RECIPE_IMAGE_MODEL', '');
    const { app, repository } = createAiApp();

    try {
      const response = await app.inject({
        method: 'PUT', url: '/v1/ai-recipes/consent', headers,
        payload: {
          enabled: true,
          imagePolicyVersion: 'recipe-images-v2',
          imageProvider: 'openai',
          expectedRevision: DEFAULT_AI_CONSENT_REVISION,
        },
      });

      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ code: 'provider_unavailable' });
      await expect(repository.readEntity('user-1', 'ai_consent', 'profile')).resolves.toBeNull();
    } finally {
      await app.close();
      vi.unstubAllEnvs();
    }
  });

  it('rejects Home consent for a provider other than the server-selected recipient', async () => {
    const { app, repository } = createAiApp({ recipeProvider: 'gemini' });
    const current = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });

    const response = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: {
        enabled: true,
        homeProvider: 'openai',
        expectedRevision: current.json().consent.updatedAt,
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'ai_provider_mismatch' });
    await expect(repository.readEntity('user-1', 'ai_consent', 'profile')).resolves.toBeNull();
    await app.close();
  });

  it.each([
    { name: 'capacity exhaustion', code: 'ai_dispatch_capacity' },
    { name: 'request abort', code: 'ai_dispatch_aborted' },
  ])('releases the quota and returns 503 on $name', async ({ code }) => {
    const release = vi.fn().mockResolvedValue(undefined);
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const { app, repository } = createAiApp({
      provider,
      limiter: {
        consume: vi.fn(),
        reserve: vi.fn().mockResolvedValue({
          quota: { allowed: true, used: 1, remaining: 9999 }, commit: vi.fn(), release,
        }),
      },
    });
    await consent(app, true);
    vi.spyOn(repository, 'withAiConsentDispatch').mockRejectedValue(Object.assign(new Error('dispatch unavailable'), { code }));

    const response = await generate(app);

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: 'provider_unavailable' });
    expect(release).toHaveBeenCalledOnce();
    expect(provider.generate).not.toHaveBeenCalled();
    await app.close();
  });

  it('fails closed for legacy Dinner provider grants without a current revision', async () => {
    const { app, repository } = createAiApp({ recipeProvider: 'gemini' });
    await consent(app, true);

    const legacyGrant = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers, payload: { dinnerProvider: 'gemini' },
    });

    expect(legacyGrant.statusCode).toBe(428);
    expect(legacyGrant.json()).toMatchObject({ code: 'ai_consent_revision_required' });
    await expect(repository.readEntity('user-1', 'ai_consent', 'profile')).resolves.toMatchObject({
      payload: { enabled: true },
    });
    const stored = await repository.readEntity('user-1', 'ai_consent', 'profile');
    expect(stored?.payload).not.toHaveProperty('dinnerProvider');
    await app.close();
  });

  it('allows only one of two tabs using the same consent revision to enable Home', async () => {
    const { app, repository } = createAiApp();
    const current = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
    const expectedRevision = current.json().consent.updatedAt as string;
    const request = () => app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { enabled: true, homeProvider: 'openai', expectedRevision },
    });

    const [first, second] = await Promise.all([request(), request()]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 409]);
    const conflict = first.statusCode === 409 ? first : second;
    expect(conflict.json()).toMatchObject({ code: 'ai_consent_revision_conflict' });
    const stored = await repository.readEntity('user-1', 'ai_consent', 'profile');
    expect(stored?.payload).toMatchObject({ enabled: true });
    expect((stored?.payload as AiConsent).updatedAt).not.toBe(expectedRevision);
    await app.close();
  });

  it('rejects a delayed Dinner grant after global revoke and re-enable even for the same provider', async () => {
    const { app, repository } = createAiApp({ recipeProvider: 'gemini' });
    const initial = await consent(app, true);
    const firstGrant = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { dinnerProvider: 'gemini', expectedRevision: initial.updatedAt },
    });
    expect(firstGrant.statusCode).toBe(200);

    const revoked = await consent(app, false);
    const reenabled = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { enabled: true, homeProvider: 'gemini', expectedRevision: revoked.updatedAt },
    });
    expect(reenabled.statusCode).toBe(200);
    expect(reenabled.json().consent).not.toHaveProperty('dinnerProvider');

    const delayedGrant = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { dinnerProvider: 'gemini', expectedRevision: initial.updatedAt },
    });

    expect(delayedGrant.statusCode).toBe(409);
    expect(delayedGrant.json()).toMatchObject({ code: 'ai_consent_revision_conflict' });
    const stored = await repository.readEntity('user-1', 'ai_consent', 'profile');
    expect(stored?.payload).toMatchObject({ enabled: true });
    expect(stored?.payload).not.toHaveProperty('dinnerProvider');
    await app.close();
  });

  it('reports the server-selected Dinner provider with personal consent state', async () => {
    const { app } = createAiApp({ recipeProvider: 'gemini' });

    const response = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ consent: { enabled: false }, selectedProvider: 'gemini' });
    await app.close();
  });

  it('rejects a client provider that differs from the server-selected provider without writing consent', async () => {
    const { app, repository } = createAiApp({ recipeProvider: 'gemini' });

    const response = await app.inject({
      method: 'PUT',
      url: '/v1/ai-recipes/consent',
      headers,
      payload: { dinnerProvider: 'openai' },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'ai_provider_mismatch' });
    expect(await repository.readEntity('user-1', 'ai_consent', 'profile')).toBeNull();
    await app.close();
  });

  it('keeps Home consent enabled while independently setting and revoking Dinner provider consent', async () => {
    const { app, repository, provider } = createAiApp({ recipeProvider: 'gemini' });
    await consent(app, true);

    const enabledConsent = await consent(app, true);
    const approved = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { dinnerProvider: 'gemini', expectedRevision: enabledConsent.updatedAt },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json()).toMatchObject({
      consent: { enabled: true, dinnerProvider: 'gemini' },
      selectedProvider: 'gemini',
    });
    expect(await repository.readEntity('user-1', 'ai_consent', 'profile')).toMatchObject({ payload: { enabled: true, dinnerProvider: 'gemini' } });

    const revoked = await app.inject({ method: 'PUT', url: '/v1/ai-recipes/consent', headers, payload: { dinnerProvider: null } });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json()).toMatchObject({ consent: { enabled: true } });
    expect(revoked.json().consent).not.toHaveProperty('dinnerProvider');
    await expect(generate(app)).resolves.toMatchObject({ statusCode: 201 });
    expect(provider.generate).toHaveBeenCalledOnce();
    await app.close();
  });

  it('rejects a forged stale Dinner grant after global revocation until a fresh grant', async () => {
    const { app, repository } = createAiApp({ recipeProvider: 'gemini' });
    const initiallyEnabled = await consent(app, true);
    const initialDinnerGrant = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { dinnerProvider: 'gemini', expectedRevision: initiallyEnabled.updatedAt },
    });
    expect(initialDinnerGrant.statusCode).toBe(200);

    const revoked = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers, payload: { enabled: false },
    });
    expect(revoked.statusCode).toBe(200);
    expect(revoked.json().consent).toMatchObject({ enabled: false });
    expect(revoked.json().consent).not.toHaveProperty('dinnerProvider');

    const forgedStaleGrant = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { dinnerProvider: 'gemini', expectedRevision: initiallyEnabled.updatedAt },
    });
    expect(forgedStaleGrant.statusCode).toBe(409);
    expect(forgedStaleGrant.json()).toMatchObject({ code: 'ai_consent_revision_conflict' });
    await expect(repository.readEntity('user-1', 'ai_consent', 'profile')).resolves.toMatchObject({
      payload: { enabled: false },
    });
    const afterStaleRequest = await repository.readEntity('user-1', 'ai_consent', 'profile');
    expect(afterStaleRequest?.payload).not.toHaveProperty('dinnerProvider');

    const combinedReenableAndGrant = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { enabled: true, homeProvider: 'gemini', dinnerProvider: 'gemini', expectedRevision: revoked.json().consent.updatedAt },
    });
    expect(combinedReenableAndGrant.statusCode).toBe(403);
    expect(combinedReenableAndGrant.json()).toMatchObject({ code: 'ai_consent_required' });
    const afterCombinedRequest = await repository.readEntity('user-1', 'ai_consent', 'profile');
    expect(afterCombinedRequest?.payload).toMatchObject({ enabled: false });
    expect(afterCombinedRequest?.payload).not.toHaveProperty('dinnerProvider');

    const reenabled = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { enabled: true, homeProvider: 'gemini', expectedRevision: revoked.json().consent.updatedAt },
    });
    expect(reenabled.statusCode).toBe(200);
    expect(reenabled.json().consent).toMatchObject({ enabled: true });
    expect(reenabled.json().consent).not.toHaveProperty('dinnerProvider');
    const freshDinnerGrant = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { dinnerProvider: 'gemini', expectedRevision: reenabled.json().consent.updatedAt },
    });
    expect(freshDinnerGrant.statusCode).toBe(200);
    expect(freshDinnerGrant.json().consent).toMatchObject({ enabled: true, dinnerProvider: 'gemini' });
    await app.close();
  });

  it('returns disabled consent, supports revocation and keeps private recipes removable', async () => {
    const { app } = createAiApp();

    const initial = await app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
    expect(initial.statusCode).toBe(200);
    expect(initial.json()).toMatchObject({ consent: { enabled: false } });

    await expect(consent(app, true)).resolves.toMatchObject({ enabled: true });
    const generated = await generate(app);
    expect(generated.statusCode).toBe(201);
    expect(generated.json()).toMatchObject({ recipe: { source: 'ai', title: generatedDraft.title } });

    const savedRecipe = await saveRecipe(app, generated.json().recipe);
    expect(savedRecipe.statusCode).toBe(200);

    await expect(consent(app, false)).resolves.toMatchObject({ enabled: false });
    const saved = await app.inject({ method: 'GET', url: '/v1/ai-recipes', headers });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().recipes).toHaveLength(1);

    const removed = await app.inject({ method: 'DELETE', url: `/v1/ai-recipes/${saved.json().recipes[0].id}`, headers });
    expect(removed.statusCode).toBe(204);
    await expect(app.inject({ method: 'GET', url: '/v1/ai-recipes', headers })).resolves.toMatchObject({ statusCode: 200 });
    const afterRemoval = await app.inject({ method: 'GET', url: '/v1/ai-recipes', headers });
    expect(afterRemoval.json()).toEqual({ recipes: [] });
    await app.close();
  });

  it('requires authentication, same origin and CSRF for private mutations', async () => {
    const unauthenticated = createAiApp({ authenticated: false });
    const missingSession = await unauthenticated.app.inject({ method: 'GET', url: '/v1/ai-recipes/consent', headers });
    expect(missingSession.statusCode).toBe(401);
    await unauthenticated.app.close();

    const { app } = createAiApp();
    const foreignOrigin = await app.inject({
      method: 'PUT',
      url: '/v1/ai-recipes/consent',
      headers: { ...headers, origin: 'https://attacker.example' },
      payload: { enabled: true },
    });
    expect(foreignOrigin.statusCode).toBe(403);
    expect(foreignOrigin.json()).toMatchObject({ code: 'csrf_failed' });

    const missingCsrf = await app.inject({
      method: 'POST',
      url: '/v1/ai-recipes',
      headers: { cookie: headers.cookie, origin: appOrigin },
      payload: { ingredients: ['Ceci'], constraints: [], dietProfile: profile },
    });
    expect(missingCsrf.statusCode).toBe(403);
    expect(missingCsrf.json()).toMatchObject({ code: 'csrf_failed' });
    await app.close();
  });

  it('blocks generation until consent is active and rejects invalid requests', async () => {
    const { app, provider } = createAiApp();
    const withoutConsent = await generate(app);
    expect(withoutConsent.statusCode).toBe(403);
    expect(withoutConsent.json()).toMatchObject({ code: 'ai_consent_required' });
    expect(provider.generate).not.toHaveBeenCalled();

    await consent(app, true);
    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/ai-recipes',
      headers,
      payload: { ingredients: [], constraints: [], dietProfile: profile },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ code: 'invalid_payload' });
    await app.close();
  });

  it('denies Home dispatch when consent is bound to a different provider', async () => {
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const { app, repository } = createAiApp({ provider, recipeProvider: 'gemini' });
    await repository.updateAiConsent('user-1', {
      enabled: true,
      homeProvider: 'openai',
      expectedRevision: '1970-01-01T00:00:00.000Z',
    });

    const response = await generate(app);

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'ai_consent_required' });
    expect(provider.generate).not.toHaveBeenCalled();
    await app.close();
  });

  it('generates from a trimmed dish title without pantry ingredients', async () => {
    const provider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const { app } = createAiApp({ provider });
    await consent(app, true);
    const result = await generate(app, { dishTitle: '  Ceci croccanti  ', ingredients: [] });
    expect(result.statusCode).toBe(201);
    expect(provider.generate).toHaveBeenCalledWith(expect.objectContaining({ dishTitle: 'Ceci croccanti', ingredients: [], dietProfile: profile }));
    expect((await app.inject({ method: 'GET', url: '/v1/ai-recipes', headers })).json().recipes).toEqual([]);
    await app.close();
  });

  it('generates from a description and portion constraint without pantry ingredients', async () => {
    const provider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const { app } = createAiApp({ provider });
    await consent(app, true);
    const constraints = ['Prepara ingredienti e dosi per 4 porzioni.'];
    const result = await generate(app, { dishDescription: '  Un risotto cremoso al limone  ', ingredients: [], constraints });
    expect(result.statusCode).toBe(201);
    expect(provider.generate).toHaveBeenCalledWith(expect.objectContaining({ dishDescription: 'Un risotto cremoso al limone', ingredients: [], constraints, dietProfile: profile }));
    expect((await app.inject({ method: 'GET', url: '/v1/ai-recipes', headers })).json().recipes).toEqual([]);
    await app.close();
  });

  it('requires a nonblank bounded title or at least one ingredient', async () => {
    const provider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const { app } = createAiApp({ provider });
    await consent(app, true);
    for (const input of [{ ingredients: [] }, { ingredients: [], dishTitle: '   ' }, { ingredients: [], dishTitle: 'x'.repeat(241) }, { ingredients: [], dishDescription: '   ' }, { ingredients: [], dishDescription: 'x'.repeat(241) }]) {
      expect((await generate(app, input)).statusCode).toBe(400);
    }
    expect(provider.generate).not.toHaveBeenCalled();
    await app.close();
  });

  it('keeps consent mandatory for generation from a dish title', async () => {
    const provider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const { app } = createAiApp({ provider });
    expect((await generate(app, { dishTitle: 'Ceci croccanti', ingredients: [] })).statusCode).toBe(403);
    expect(provider.generate).not.toHaveBeenCalled();
    await app.close();
  });

  it('accepts a pantry up to the centralized ingredient limit and rejects longer lists', async () => {
    const { app } = createAiApp();
    await consent(app, true);

    const fullPantry = Array.from({ length: AI_RECIPE_MAX_GENERATION_INGREDIENTS }, (_, index) => `Ingrediente ${index + 1}`);
    const accepted = await generate(app, { ingredients: fullPantry });
    expect(accepted.statusCode).toBe(201);

    const rejected = await generate(app, { ingredients: [...fullPantry, 'Oltre il limite'] });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toMatchObject({ code: 'invalid_payload' });
    await app.close();
  });

  it('accepts saved-preview ingredient amounts up to the recipe schema limit', async () => {
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const { app } = createAiApp({ provider });
    await consent(app, true);
    const existingRecipes = [{
      title: 'Ricetta già proposta',
      ingredients: [{ name: 'Ingrediente di prova', amount: 'x'.repeat(70) }],
    }];

    const response = await generate(app, { existingRecipes });

    expect(response.statusCode).toBe(201);
    expect(provider.generate).toHaveBeenCalledWith(expect.objectContaining({ existingRecipes }));
    await app.close();
  });

  it('uses saved and previously proposed recipes as novelty constraints and retries similar output', async () => {
    const savedRecipe: GeneratedRecipe = {
      id: 'saved-pasta',
      title: 'Pasta al pomodoro',
      description: 'Pasta semplice.',
      ingredients: [
        { name: 'Pasta', amount: '80 g' },
        { name: 'Passata di pomodoro', amount: '100 g' },
        { name: 'Aglio', amount: '1 spicchio' },
        { name: 'Olio', amount: 'q.b.' },
      ],
      steps: ['Cuoci la pasta.'],
      diets: ['vegan'],
      allergens: ['gluten'],
      source: 'ai',
      createdAt: '2026-09-01T10:00:00.000Z',
      updatedAt: '2026-09-01T10:00:00.000Z',
    };
    const duplicateDraft: GeneratedRecipeDraft = {
      title: savedRecipe.title,
      description: savedRecipe.description,
      ingredients: savedRecipe.ingredients,
      steps: savedRecipe.steps,
      diets: savedRecipe.diets,
      allergens: savedRecipe.allergens,
    };
    const provider: RecipeGenerationProvider = {
      generate: vi.fn().mockResolvedValueOnce(duplicateDraft).mockResolvedValueOnce(generatedDraft),
    };
    const { app, repository } = createAiApp({ provider });
    await consent(app, true);
    await saveRecipe(app, savedRecipe);
    const proposed = { title: 'Zuppa di lenticchie', ingredients: [{ name: 'Lenticchie', amount: '100 g' }] };

    const response = await generate(app, { existingRecipes: [proposed] });

    expect(response.statusCode).toBe(201);
    expect(response.json().recipe.title).toBe(generatedDraft.title);
    expect(provider.generate).toHaveBeenCalledTimes(2);
    expect(provider.generate).toHaveBeenNthCalledWith(1, expect.objectContaining({
      existingRecipes: expect.arrayContaining([
        expect.objectContaining({ title: savedRecipe.title }),
        expect.objectContaining({ title: proposed.title }),
      ]),
    }));
    expect(provider.generate).toHaveBeenNthCalledWith(2, expect.objectContaining({
      existingRecipes: expect.arrayContaining([
        expect.objectContaining({ title: duplicateDraft.title }),
      ]),
    }));
    const stored = await repository.readAll('user-1');
    expect(stored.filter((change) => change.entityType === 'generated_recipe')).toHaveLength(1);
    await app.close();
  });

  it('never returns a similar recipe when all bounded retries repeat existing ideas', async () => {
    const savedRecipe: GeneratedRecipe = {
      id: 'saved-pasta',
      title: 'Pasta al pomodoro',
      description: 'Pasta semplice.',
      ingredients: [
        { name: 'Pasta', amount: '80 g' },
        { name: 'Pomodoro', amount: '100 g' },
        { name: 'Aglio', amount: '1 spicchio' },
        { name: 'Olio', amount: 'q.b.' },
      ],
      steps: ['Cuoci la pasta.'],
      diets: ['vegan'],
      allergens: ['gluten'],
      source: 'ai',
      createdAt: '2026-09-01T10:00:00.000Z',
      updatedAt: '2026-09-01T10:00:00.000Z',
    };
    const similarDraft: GeneratedRecipeDraft = {
      ...generatedDraft,
      title: 'Pasta al pomodoro croccante',
      ingredients: [...savedRecipe.ingredients, { name: 'Pangrattato', amount: '20 g' }],
      diets: ['vegan'],
      allergens: ['gluten'],
    };
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(similarDraft) };
    const release = vi.fn().mockResolvedValue(undefined);
    const commit = vi.fn().mockResolvedValue(undefined);
    const { app } = createAiApp({
      provider,
      limiter: { consume: vi.fn(), reserve: vi.fn().mockResolvedValue({ quota: { allowed: true, used: 1, remaining: 4 }, release, commit }) },
    });
    await consent(app, true);
    await saveRecipe(app, savedRecipe);

    const response = await generate(app);

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'ai_recipe_not_novel' });
    expect(provider.generate).toHaveBeenCalledTimes(3);
    // Issue #93: each of the 3 novelty retries reached the provider, so each
    // consumes one quota unit (commit x3, never released).
    expect(commit).toHaveBeenCalledTimes(3);
    expect(release).not.toHaveBeenCalled();
    await app.close();
  });

  it('consumes five daily attempts and rejects the sixth without calling the provider', async () => {
    let used = 0;
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const limiter: GenerationRateLimiter = {
      consume: vi.fn(async () => {
        used += 1;
        return { allowed: used <= 5, used, remaining: Math.max(0, 5 - used) };
      }),
    };
    const { app } = createAiApp({ provider, limiter });
    await consent(app, true);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(generate(app)).resolves.toMatchObject({ statusCode: 201 });
    }
    const exhausted = await generate(app);
    expect(exhausted.statusCode).toBe(429);
    expect(exhausted.json()).toMatchObject({ code: 'ai_daily_limit_reached' });
    expect(provider.generate).toHaveBeenCalledTimes(5);
    await app.close();
  });

  it('commits quota for every attempt that reaches the provider (success, failure, invalid draft, timeout)', async () => {
    const commit = vi.fn().mockResolvedValue(undefined);
    const release = vi.fn().mockResolvedValue(undefined);
    const limiter: GenerationRateLimiter = {
      consume: vi.fn(),
      reserve: vi.fn().mockResolvedValue({
        quota: { allowed: true, used: 1, remaining: 4 },
        commit,
        release,
      }),
    };
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const { app } = createAiApp({ provider, limiter });
    await consent(app, true);

    await expect(generate(app)).resolves.toMatchObject({ statusCode: 201 });
    expect(commit).toHaveBeenCalledOnce();
    expect(release).not.toHaveBeenCalled();

    const failedCommit = vi.fn().mockResolvedValue(undefined);
    const failedRelease = vi.fn().mockResolvedValue(undefined);
    const failedProvider: RecipeGenerationProvider = { generate: vi.fn().mockRejectedValue(new Error('provider failed')) };
    const failed = createAiApp({
      provider: failedProvider,
      limiter: {
        consume: vi.fn(),
        reserve: vi.fn().mockResolvedValue({
          quota: { allowed: true, used: 1, remaining: 4 },
          commit: failedCommit,
          release: failedRelease,
        }),
      },
    });
    await consent(failed.app, true);

    await expect(generate(failed.app)).resolves.toMatchObject({ statusCode: 503 });
    // Issue #93: the provider was reached (and failed) — the attempt consumed
    // a provider call, so quota is committed, not released.
    expect(failedCommit).toHaveBeenCalledOnce();
    expect(failedRelease).not.toHaveBeenCalled();

    const invalidCommit = vi.fn().mockResolvedValue(undefined);
    const invalidRelease = vi.fn().mockResolvedValue(undefined);
    const invalid = createAiApp({
      provider: { generate: vi.fn().mockResolvedValue({ ...generatedDraft, title: '' }) },
      limiter: {
        consume: vi.fn(),
        reserve: vi.fn().mockResolvedValue({
          quota: { allowed: true, used: 1, remaining: 4 },
          commit: invalidCommit,
          release: invalidRelease,
        }),
      },
    });
    await consent(invalid.app, true);
    await expect(generate(invalid.app)).resolves.toMatchObject({ statusCode: 503 });
    expect(invalidCommit).toHaveBeenCalledOnce();
    expect(invalidRelease).not.toHaveBeenCalled();

    const timeoutCommit = vi.fn().mockResolvedValue(undefined);
    const timeoutRelease = vi.fn().mockResolvedValue(undefined);
    const timedOut = createAiApp({
      provider: { generate: vi.fn().mockRejectedValue(new ProviderTimeoutError('recipes')) },
      limiter: {
        consume: vi.fn(),
        reserve: vi.fn().mockResolvedValue({
          quota: { allowed: true, used: 1, remaining: 4 },
          commit: timeoutCommit,
          release: timeoutRelease,
        }),
      },
    });
    await consent(timedOut.app, true);
    await expect(generate(timedOut.app)).resolves.toMatchObject({ statusCode: 503 });
    expect(timeoutCommit).toHaveBeenCalledOnce();
    expect(timeoutRelease).not.toHaveBeenCalled();

    await app.close();
    await failed.app.close();
    await invalid.app.close();
    await timedOut.app.close();
  });

  it('does not let concurrent generations exceed the reserved quota', async () => {
    let active = 0;
    let resolveProvider: ((draft: GeneratedRecipeDraft) => void) | undefined;
    const provider: RecipeGenerationProvider = {
      generate: vi.fn(() => new Promise<GeneratedRecipeDraft>((resolve) => {
        resolveProvider = resolve;
      })),
    };
    const limiter: GenerationRateLimiter = {
      consume: vi.fn(),
      reserve: vi.fn(async () => {
        if (active >= 1) {
          return {
            quota: { allowed: false, used: 2, remaining: 0 },
            commit: async () => undefined,
            release: async () => undefined,
          };
        }
        active += 1;
        return {
          quota: { allowed: true, used: 1, remaining: 4 },
          commit: async () => undefined,
          release: async () => { active -= 1; },
        };
      }),
    };
    const { app } = createAiApp({ provider, limiter });
    await consent(app, true);

    const first = generate(app);
    await vi.waitFor(() => expect(provider.generate).toHaveBeenCalledOnce());
    await expect(generate(app)).resolves.toMatchObject({ statusCode: 429 });
    resolveProvider?.(generatedDraft);
    await expect(first).resolves.toMatchObject({ statusCode: 201 });
    await app.close();
  });

  it('rechecks global consent after quota reserve before dispatching Home data', async () => {
    let markReserveStarted!: () => void;
    let resumeReserve!: () => void;
    const reserveStarted = new Promise<void>((resolve) => { markReserveStarted = resolve; });
    const reserveGate = new Promise<void>((resolve) => { resumeReserve = resolve; });
    const release = vi.fn().mockResolvedValue(undefined);
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const limiter: GenerationRateLimiter = {
      consume: vi.fn(),
      reserve: vi.fn(async () => {
        markReserveStarted();
        await reserveGate;
        return { quota: { allowed: true, used: 1, remaining: 4 }, commit: vi.fn(), release };
      }),
    };
    const { app } = createAiApp({ provider, limiter });
    await consent(app, true);

    const pendingGeneration = generate(app);
    await reserveStarted;
    const revoked = await consent(app, false);
    expect(revoked.enabled).toBe(false);
    resumeReserve();

    const response = await pendingGeneration;
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'ai_consent_required' });
    expect(provider.generate).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    await app.close();
  });

  it('rechecks consent before each Home novelty retry and releases quota after a revoke between attempts', async () => {
    let repository: ReturnType<typeof createMemorySyncRepository> | null = null;
    let providerCalls = 0;
    let revoke: Promise<AiConsent> | undefined;
    const release = vi.fn().mockResolvedValue(undefined);
    const provider: RecipeGenerationProvider = {
      generate: vi.fn(async () => {
        providerCalls += 1;
        if (providerCalls === 1) {
          if (repository === null) throw new Error('Repository not initialized');
          revoke = repository.updateAiConsent('user-1', { enabled: false });
        }
        return generatedDraft;
      }),
    };
    const { app, repository: currentRepository } = createAiApp({
      provider,
      limiter: {
        consume: vi.fn(),
        reserve: vi.fn().mockResolvedValue({
          quota: { allowed: true, used: 1, remaining: 4 },
          commit: vi.fn().mockResolvedValue(undefined),
          release,
        }),
      },
    });
    repository = currentRepository;
    await consent(app, true);

    const response = await generate(app, {
      existingRecipes: [{
        title: generatedDraft.title,
        ingredients: [{ name: 'Ceci', amount: '240 g' }],
      }],
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'ai_consent_required' });
    expect(providerCalls).toBe(1);
    await expect(revoke).resolves.toMatchObject({ enabled: false });
    expect(release).toHaveBeenCalledOnce();
    await app.close();
  });

  it('rechecks Dinner consent after quota reserve before dispatching dinner text', async () => {
    let markReserveStarted!: () => void;
    let resumeReserve!: () => void;
    const reserveStarted = new Promise<void>((resolve) => { markReserveStarted = resolve; });
    const reserveGate = new Promise<void>((resolve) => { resumeReserve = resolve; });
    const release = vi.fn().mockResolvedValue(undefined);
    const dinnerProvider: DinnerReconstructionProvider = { reconstruct: vi.fn().mockResolvedValue([]) };
    const limiter: GenerationRateLimiter = {
      consume: vi.fn(),
      reserve: vi.fn(async () => {
        markReserveStarted();
        await reserveGate;
        return { quota: { allowed: true, used: 1, remaining: 4 }, commit: vi.fn(), release };
      }),
    };
    const { app } = createAiApp({ dinnerProvider, limiter });
    const enabled = await consent(app, true);
    const granted = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers,
      payload: { dinnerProvider: 'openai', expectedRevision: enabled.updatedAt },
    });
    expect(granted.statusCode).toBe(200);

    const pendingGeneration = app.inject({
      method: 'POST', url: '/v1/ai-dinner-reconstruction', headers,
      payload: { dinnerText: 'Cena privata', servings: 2 },
    });
    await reserveStarted;
    const revoked = await app.inject({
      method: 'PUT', url: '/v1/ai-recipes/consent', headers, payload: { dinnerProvider: null },
    });
    expect(revoked.statusCode).toBe(200);
    resumeReserve();

    const response = await pendingGeneration;
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'ai_consent_required' });
    expect(dinnerProvider.reconstruct).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
    await app.close();
  });

  it('returns only the authenticated account recipes and rejects incompatible output', async () => {
    const repository = createMemorySyncRepository();
    const privateRecipe = {
      id: 'private-user-2',
      ...generatedDraft,
      source: 'ai' as const,
      createdAt: '2026-09-13T10:00:00.000Z',
      updatedAt: '2026-09-13T10:00:00.000Z',
    };
    await repository.applyMutation('user-2', {
      mutationId: 'private-user-2',
      deviceId: 'device-2',
      entityType: 'generated_recipe',
      entityId: privateRecipe.id,
      operation: 'upsert',
      payload: privateRecipe,
      clientUpdatedAt: privateRecipe.updatedAt,
    });
    const { app } = createAiApp();
    const listed = await app.inject({ method: 'GET', url: '/v1/ai-recipes', headers });
    expect(listed.statusCode).toBe(200);
    expect(listed.json()).toEqual({ recipes: [] });
    await app.close();

    const incompatible: RecipeGenerationProvider = {
      generate: vi.fn().mockResolvedValue({ ...generatedDraft, allergens: ['fish'] }),
    };
    const isolated = createAiApp({ provider: incompatible });
    await consent(isolated.app, true);
    const response = await generate(isolated.app, {
      dietProfile: { ...profile, excludedAllergens: ['fish'] },
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'ai_recipe_incompatible' });
    const stored = await isolated.repository.readAll('user-1');
    expect(stored.filter((change) => change.entityType === 'generated_recipe')).toEqual([]);
    await isolated.app.close();
  });

  it('maps provider and limiter failures to stable unavailable responses', async () => {
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockRejectedValue(new Error('provider details')) };
    const { app } = createAiApp({ provider });
    await consent(app, true);
    const response = await generate(app);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ code: 'provider_unavailable', message: 'AI recipe provider is unavailable' });
    await app.close();

    const failingLimiter: GenerationRateLimiter = { consume: vi.fn().mockRejectedValue(new Error('redis details')) };
    const unavailable = createAiApp({ limiter: failingLimiter });
    await consent(unavailable.app, true);
    const limited = await generate(unavailable.app);
    expect(limited.statusCode).toBe(503);
    expect(limited.json()).toMatchObject({ code: 'provider_unavailable' });
    await unavailable.app.close();
  });

  it('keeps a generated preview private until an explicit save', async () => {
    const { app, repository } = createAiApp();
    await consent(app, true);

    const generated = await generate(app);
    expect(generated.statusCode).toBe(201);
    const draft = generated.json().recipe as GeneratedRecipe;

    const beforeSave = await app.inject({ method: 'GET', url: '/v1/ai-recipes', headers });
    expect(beforeSave.json()).toEqual({ recipes: [] });
    const storedBeforeSave = await repository.readAll('user-1');
    expect(storedBeforeSave.filter((change) => change.entityType === 'generated_recipe')).toEqual([]);

    const saved = await saveRecipe(app, draft);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ recipe: { id: draft.id, title: generatedDraft.title, source: 'ai' } });

    const listed = await app.inject({ method: 'GET', url: '/v1/ai-recipes', headers });
    expect(listed.json().recipes).toHaveLength(1);
    expect(listed.json().recipes[0]).toMatchObject({ id: draft.id });

    const savedAgain = await saveRecipe(app, draft);
    expect(savedAgain.statusCode).toBe(200);
    const listedAgain = await app.inject({ method: 'GET', url: '/v1/ai-recipes', headers });
    expect(listedAgain.json().recipes).toHaveLength(1);
    await app.close();
  });

  it('requires session, same origin and CSRF to save and validates the stored shape', async () => {
    const { app } = createAiApp();
    await consent(app, true);
    const generated = await generate(app);
    const draft = generated.json().recipe;

    const missingCsrf = await app.inject({
      method: 'POST',
      url: '/v1/ai-recipes/save',
      headers: { cookie: headers.cookie, origin: appOrigin },
      payload: { recipe: draft },
    });
    expect(missingCsrf.statusCode).toBe(403);
    expect(missingCsrf.json()).toMatchObject({ code: 'csrf_failed' });

    const foreignOrigin = await app.inject({
      method: 'POST',
      url: '/v1/ai-recipes/save',
      headers: { ...headers, origin: 'https://attacker.example' },
      payload: { recipe: draft },
    });
    expect(foreignOrigin.statusCode).toBe(403);

    const anonymous = createAiApp({ authenticated: false });
    const unauthenticated = await anonymous.app.inject({
      method: 'POST',
      url: '/v1/ai-recipes/save',
      headers,
      payload: { recipe: draft },
    });
    expect(unauthenticated.statusCode).toBe(401);
    await anonymous.app.close();

    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/ai-recipes/save',
      headers,
      payload: { recipe: { id: 'not-a-recipe' } },
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ code: 'invalid_payload' });

    const unexpected = await app.inject({
      method: 'POST',
      url: '/v1/ai-recipes/save',
      headers,
      payload: { recipe: draft, extra: true },
    });
    expect(unexpected.statusCode).toBe(400);
    await app.close();
  });
});

// Issue #93: real daily quota — every provider attempt consumes one unit,
// kill-switch denies before any provider call. Non-vacuous: each test fails
// if counting returns to one reservation per request or the limit returns
// to 10000.
describe('AI quota per provider attempt (issue #93)', () => {
  const countingLimiter = (dailyLimit = 5) => {
    let used = 0;
    const commits: Array<ReturnType<typeof vi.fn>> = [];
    const releases: Array<ReturnType<typeof vi.fn>> = [];
    const limiter: GenerationRateLimiter = {
      consume: vi.fn(async () => {
        used += 1;
        return { allowed: used <= dailyLimit, used, remaining: Math.max(0, dailyLimit - used) };
      }),
      reserve: vi.fn(async () => {
        used += 1;
        const allowed = used <= dailyLimit;
        const commit = vi.fn(async () => undefined);
        const release = vi.fn(async () => { used -= 1; });
        commits.push(commit);
        releases.push(release);
        return {
          quota: {
            allowed,
            used,
            remaining: Math.max(0, dailyLimit - used),
            ...(allowed ? {} : { retryAfterSeconds: 3600 }),
          },
          commit,
          release,
        };
      }),
    };
    const settleCounts = () => ({
      commitCount: commits.reduce((total, fn) => total + fn.mock.calls.length, 0),
      releaseCount: releases.reduce((total, fn) => total + fn.mock.calls.length, 0),
      reserveCount: (limiter.reserve as ReturnType<typeof vi.fn>).mock.calls.length,
    });
    return { limiter, settleCounts };
  };

  const duplicateDraft: GeneratedRecipeDraft = {
    title: 'Ceci croccanti',
    description: 'Una ricetta semplice e veloce.',
    ingredients: [{ name: 'Ceci', amount: '240 g' }],
    steps: ['Scola i ceci.', 'Rosolali in padella.'],
    diets: ['vegan'],
    allergens: [],
  };

  it('consumes one quota unit per novelty retry attempt', async () => {
    const novelDraft: GeneratedRecipeDraft = {
      ...duplicateDraft,
      title: 'Zuppa di ceci e spinaci',
      ingredients: [
        { name: 'Ceci', amount: '240 g' },
        { name: 'Spinaci', amount: '200 g' },
        { name: 'Carote', amount: '2' },
      ],
    };
    const provider: RecipeGenerationProvider = {
      generate: vi.fn()
        .mockResolvedValueOnce(duplicateDraft)
        .mockResolvedValueOnce(duplicateDraft)
        .mockResolvedValueOnce(novelDraft),
    };
    const { limiter, settleCounts } = countingLimiter();
    const { app } = createAiApp({ provider, limiter });
    await consent(app, true);

    const response = await generate(app, {
      existingRecipes: [{
        title: duplicateDraft.title,
        ingredients: duplicateDraft.ingredients,
      }],
    });

    expect(response.statusCode).toBe(201);
    expect(provider.generate).toHaveBeenCalledTimes(3);
    expect(response.json().quota).toMatchObject({ used: 3, remaining: 2 });
    expect(settleCounts()).toEqual({ commitCount: 3, releaseCount: 0, reserveCount: 3 });
    await app.close();
  });

  it('does not refund attempts exhausted by novelty conflicts', async () => {
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(duplicateDraft) };
    const { limiter, settleCounts } = countingLimiter();
    const { app } = createAiApp({ provider, limiter });
    await consent(app, true);

    const response = await generate(app, {
      existingRecipes: [{
        title: duplicateDraft.title,
        ingredients: duplicateDraft.ingredients,
      }],
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'ai_recipe_not_novel' });
    expect(provider.generate).toHaveBeenCalledTimes(3);
    expect(settleCounts()).toEqual({ commitCount: 3, releaseCount: 0, reserveCount: 3 });
    await app.close();
  });

  it('stops with 429 mid-loop when the daily limit is reached, without extra provider calls', async () => {
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(duplicateDraft) };
    const { limiter, settleCounts } = countingLimiter(1);
    const { app } = createAiApp({ provider, limiter });
    await consent(app, true);

    const response = await generate(app, {
      existingRecipes: [{
        title: duplicateDraft.title,
        ingredients: duplicateDraft.ingredients,
      }],
    });

    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({ code: 'ai_daily_limit_reached' });
    expect(response.json().message).toContain('midnight UTC');
    expect(provider.generate).toHaveBeenCalledTimes(1);
    expect(settleCounts().commitCount).toBe(1);
    expect(settleCounts().releaseCount).toBe(0);
    await app.close();
  });

  it('kill-switch: returns 503 ai_generations_disabled and never calls the provider', async () => {
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockResolvedValue(generatedDraft) };
    const limiter: GenerationRateLimiter = {
      consume: vi.fn(async () => ({ allowed: false, used: 0, remaining: 0, disabled: true })),
      reserve: vi.fn(async () => ({
        quota: { allowed: false, used: 0, remaining: 0, disabled: true },
        commit: vi.fn(async () => undefined),
        release: vi.fn(async () => undefined),
      })),
    };
    const { app } = createAiApp({ provider, limiter });
    await consent(app, true);

    const response = await generate(app);

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: 'ai_generations_disabled' });
    expect(provider.generate).not.toHaveBeenCalled();
    await app.close();
  });

  it('consumes the attempt when the provider was reached but failed', async () => {
    const provider: RecipeGenerationProvider = { generate: vi.fn().mockRejectedValue(new Error('provider failed')) };
    const { limiter, settleCounts } = countingLimiter();
    const { app } = createAiApp({ provider, limiter });
    await consent(app, true);

    const response = await generate(app);

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: 'provider_unavailable' });
    expect(provider.generate).toHaveBeenCalledTimes(1);
    expect(settleCounts()).toEqual({ commitCount: 1, releaseCount: 0, reserveCount: 1 });
    await app.close();
  });

  const grantDinnerConsent = async (app: ReturnType<typeof createApp>) => {
    const enabled = await consent(app, true);
    const granted = await app.inject({
      method: 'PUT',
      url: '/v1/ai-recipes/consent',
      headers,
      payload: { dinnerProvider: 'openai', expectedRevision: enabled.updatedAt },
    });
    expect(granted.statusCode).toBe(200);
  };

  it('kill-switch: dinner reconstruction returns 503 ai_generations_disabled without calling the provider', async () => {
    const dinnerProvider: DinnerReconstructionProvider = { reconstruct: vi.fn().mockResolvedValue([]) };
    const limiter: GenerationRateLimiter = {
      consume: vi.fn(async () => ({ allowed: false, used: 0, remaining: 0, disabled: true })),
      reserve: vi.fn(async () => ({
        quota: { allowed: false, used: 0, remaining: 0, disabled: true },
        commit: vi.fn(async () => undefined),
        release: vi.fn(async () => undefined),
      })),
    };
    const { app } = createAiApp({ dinnerProvider, limiter });
    await grantDinnerConsent(app);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/ai-dinner-reconstruction',
      headers,
      payload: { dinnerText: 'Pasta e ceci', servings: 2 },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: 'ai_generations_disabled' });
    expect(dinnerProvider.reconstruct).not.toHaveBeenCalled();
    await app.close();
  });

  it('consumes the dinner attempt when the provider returns invalid output', async () => {
    const dinnerProvider: DinnerReconstructionProvider = {
      reconstruct: vi.fn().mockResolvedValue([{ draftId: 'x' }] as never),
    };
    const { limiter, settleCounts } = countingLimiter();
    const { app } = createAiApp({ dinnerProvider, limiter });
    await grantDinnerConsent(app);

    const response = await app.inject({
      method: 'POST',
      url: '/v1/ai-dinner-reconstruction',
      headers,
      payload: { dinnerText: 'Pasta e ceci', servings: 2 },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: 'provider_unavailable' });
    expect(dinnerProvider.reconstruct).toHaveBeenCalledTimes(1);
    expect(settleCounts()).toEqual({ commitCount: 1, releaseCount: 0, reserveCount: 1 });
    await app.close();
  });
});
