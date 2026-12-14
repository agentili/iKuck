import { imageConfig } from '../recipeImages/config.js';
import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { AiConsent, AiRecipeProvider, DietProfilePayload, GeneratedRecipe, GeneratedRecipeDraft, SyncChange, SyncMutation, SyncMutationScope } from '@ikuck/shared/contracts';
import { AI_RECIPE_MAX_GENERATION_INGREDIENTS, DIARY_MAX_RECIPES, DIARY_SERVINGS_MAX, DIARY_SERVINGS_MIN, DIARY_TEXT_MAX_LENGTH } from '@ikuck/shared/limits';
import { isDiaryRecipeDraft, type DiaryRecipeDraft } from '@ikuck/shared/dinnerDiary';
import { isGeneratedRecipeCompatible, isAiConsent, isGeneratedRecipe, parseGeneratedRecipeDraft, generatedRecipeSchema } from '../ai/validation.js';
import {
  MAX_NOVELTY_GENERATION_ATTEMPTS,
  MAX_NOVELTY_REFERENCES_IN_PROMPT,
  findRecipeNoveltyConflict,
  recipeReferenceKey,
  type RecipeReference,
} from '../ai/recipeNovelty.js';
import type { GenerationRateLimiter, GenerationRateReservation } from '../ai/rateLimit.js';
import { AuthServiceError, type AuthService } from '../auth/service.js';
import { dietProfilePayloadSchema } from '../diet/validation.js';
import type { DinnerReconstructionProvider, RecipeGenerationProvider } from '../providers/types.js';
import {
  AiConsentRequiredError,
  AiConsentRevisionConflictError,
  AiConsentRevisionRequiredError,
  DEFAULT_AI_CONSENT_REVISION,
  type SyncRepository,
  SyncMembershipRequiredError,
  SyncScopeInvalidError,
} from '../sync/repository.js';
import { ensureCsrf, ensureSameOrigin, requireVerifiedSession } from './auth.js';

export interface AiRecipeRouteDependencies {
  provider: RecipeGenerationProvider;
  dinnerReconstructionProvider: DinnerReconstructionProvider;
  limiter: GenerationRateLimiter;
  repository: SyncRepository;
  authService: AuthService;
  appOrigin: string;
  recipeProvider: AiRecipeProvider;
}

const consentRequestSchema = z.object({
  enabled: z.boolean().optional(),
  homeProvider: z.enum(['openai', 'gemini']).nullable().optional(),
  dinnerProvider: z.enum(['openai', 'gemini']).nullable().optional(),
  chatProvider: z.enum(['openai', 'gemini']).nullable().optional(),
  chatPolicyVersion: z.literal('chef-chat-v1').optional(),
  imagePolicyVersion: z.literal('recipe-images-v2').optional(),
  imageProvider: z.enum(['openai', 'gemini']).optional(),
  expectedRevision: z.string().datetime({ offset: true }).optional(),
}).strict().refine((value) => (
  value.enabled !== undefined || value.homeProvider !== undefined || value.dinnerProvider !== undefined || value.chatProvider !== undefined
)).refine((value) => value.chatProvider != null ? value.chatPolicyVersion === 'chef-chat-v1' : value.chatPolicyVersion === undefined);

const dinnerReconstructionRequestSchema = z.object({
  dinnerText: z.string().max(DIARY_TEXT_MAX_LENGTH).refine((value) => value.trim().length > 0),
  servings: z.number().int().min(DIARY_SERVINGS_MIN).max(DIARY_SERVINGS_MAX).nullable(),
}).strict();

const saveRequestSchema = z.object({
  recipe: generatedRecipeSchema,
  syncScope: z.custom<SyncMutationScope>((value) => typeof value === 'string' && /^(account|house):[^\s:]{1,128}$/.test(value)).optional(),
}).strict();

const generationRequestSchema = z.object({
  dishTitle: z.string().trim().min(1).max(240).optional(),
  dishDescription: z.string().trim().min(1).max(240).optional(),
  ingredients: z.array(z.string().trim().min(1).max(120)).max(AI_RECIPE_MAX_GENERATION_INGREDIENTS),
  constraints: z.array(z.string().trim().min(1).max(240)).max(20),
  dietProfile: dietProfilePayloadSchema,
  existingRecipes: z.array(z.object({
    title: z.string().trim().min(1).max(240),
    ingredients: z.array(z.object({
      name: z.string().trim().min(1).max(120),
      amount: z.string().trim().min(1).max(80),
    })).max(30),
  })).max(50).optional(),
}).strict().refine((value) => value.ingredients.length > 0 || value.dishTitle !== undefined || value.dishDescription !== undefined);

const invalidPayload = (): AuthServiceError => new AuthServiceError('invalid_payload', 400, 'Request payload is invalid');

const defaultConsent = (): AiConsent => ({ enabled: false, updatedAt: DEFAULT_AI_CONSENT_REVISION });

const readConsent = async (repository: SyncRepository, userId: string): Promise<AiConsent> => {
  const stored = await repository.readEntity(userId, 'ai_consent', 'profile');
  if (stored === null) return defaultConsent();
  if (!stored.deleted && isAiConsent(stored.payload)) return stored.payload;
  return { enabled: false, updatedAt: stored.serverUpdatedAt.toISOString() };
};

const readRecipes = async (repository: SyncRepository, userId: string): Promise<GeneratedRecipe[]> => {
  const changes = await repository.readAll(userId);
  return changes
    .filter((change): change is SyncChange & { payload: GeneratedRecipe } => (
      change.entityType === 'generated_recipe'
      && change.operation === 'upsert'
      && isGeneratedRecipe(change.payload)
    ))
    .map((change) => change.payload)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
};

const isValidDinnerDrafts = (value: unknown, requestedServings: number | null): value is DiaryRecipeDraft[] => {
  if (!Array.isArray(value) || value.length > DIARY_MAX_RECIPES || !value.every(isDiaryRecipeDraft)) return false;
  const ids = new Set<string>();
  for (const draft of value) {
    if (ids.has(draft.draftId)) return false;
    ids.add(draft.draftId);
    if ((draft.diets !== null && draft.diets.length === 0) || (draft.allergens !== null && draft.allergens.length === 0)) return false;
    if (requestedServings !== null && (draft.servings !== requestedServings || draft.suggestedFields.includes('servings'))) return false;
    if (requestedServings === null && draft.servings !== null && !draft.suggestedFields.includes('servings')) return false;
  }
  return true;
};

const uniqueRecipeReferences = (recipes: RecipeReference[]): RecipeReference[] => {
  const seen = new Set<string>();
  return recipes.filter((recipe) => {
    const key = recipeReferenceKey(recipe);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const readRecipe = async (repository: SyncRepository, userId: string, recipeId: string): Promise<GeneratedRecipe | null> => {
  const stored = await repository.readEntity(userId, 'generated_recipe', recipeId);
  return stored !== null && !stored.deleted && isGeneratedRecipe(stored.payload) ? stored.payload : null;
};

const createMutation = (
  entityType: Extract<SyncMutation['entityType'], 'ai_consent' | 'generated_recipe'>,
  entityId: string,
  operation: SyncMutation['operation'],
  payload: AiConsent | GeneratedRecipe | null,
  clientUpdatedAt: string,
): SyncMutation => ({
  mutationId: randomUUID(),
  deviceId: 'api-ai-recipes',
  entityType,
  entityId,
  operation,
  payload: operation === 'delete' ? null : payload,
  clientUpdatedAt,
});

const parseConsentUpdate = (body: unknown): z.infer<typeof consentRequestSchema> => {
  const result = consentRequestSchema.safeParse(body);
  if (!result.success) throw invalidPayload();
  return result.data;
};

const parseSavableRecipe = (body: unknown): z.infer<typeof saveRequestSchema> => {
  const result = saveRequestSchema.safeParse(body);
  if (!result.success) throw invalidPayload();
  return result.data;
};

const reserveGeneration = async (limiter: GenerationRateLimiter, userId: string): Promise<GenerationRateReservation> => {
  if (limiter.reserve !== undefined) return limiter.reserve(userId);
  const quota = await limiter.consume(userId);
  return {
    quota,
    commit: async () => undefined,
    release: async () => undefined,
  };
};

const releaseGeneration = async (reservation: GenerationRateReservation): Promise<void> => {
  await reservation.release().catch(() => undefined);
};

// Issue #93 quota errors: stable codes, reset at UTC midnight, no provider
// call is made once either error is thrown.
const generationsDisabledError = (): AuthServiceError => (
  new AuthServiceError('ai_generations_disabled', 503, 'AI generations are temporarily disabled')
);

const dailyLimitExceededError = (): AuthServiceError => (
  new AuthServiceError('ai_daily_limit_reached', 429, 'Daily AI generation limit reached; quota resets at midnight UTC')
);

const assertGenerationQuotaAllowed = (quota: GenerationRateReservation['quota']): void => {
  if (quota.disabled === true) throw generationsDisabledError();
  if (!quota.allowed) throw dailyLimitExceededError();
};

/** Commits a consumed attempt (provider reached); commit failures never mask the attempt outcome. */
const commitGeneration = async (reservation: GenerationRateReservation): Promise<void> => {
  await reservation.commit().catch(() => undefined);
};

const createReplyAbortSignal = (reply: FastifyReply): { signal: AbortSignal; dispose: () => void } => {
  const controller = new AbortController();
  const abortOnClose = () => {
    if (!reply.raw.writableFinished) controller.abort();
  };
  reply.raw.once('close', abortOnClose);
  return {
    signal: controller.signal,
    dispose: () => reply.raw.off('close', abortOnClose),
  };
};

export const registerAiRecipeRoutes = ({
  provider,
  dinnerReconstructionProvider,
  limiter,
  repository,
  authService,
  appOrigin,
  recipeProvider,
}: AiRecipeRouteDependencies): FastifyPluginAsync => async (app) => {
  app.get('/v1/ai-recipes/consent', async (request) => {
    const { session } = await requireVerifiedSession(request, authService);
    return { consent: await readConsent(repository, session.userId), selectedProvider: recipeProvider, ...(imageConfig().enabled ? { selectedImageProvider: imageConfig().provider } : {}) };
  });

  app.put('/v1/ai-recipes/consent', async (request) => {
    ensureSameOrigin(request, appOrigin);
    const { session } = await requireVerifiedSession(request, authService);
    ensureCsrf(request, session.csrfTokenHash);
    const update = parseConsentUpdate(request.body);
    if ((update.homeProvider !== undefined && update.homeProvider !== null && update.homeProvider !== recipeProvider)
      || (update.dinnerProvider !== undefined && update.dinnerProvider !== null && update.dinnerProvider !== recipeProvider)
      || (update.chatProvider !== undefined && update.chatProvider !== null && update.chatProvider !== recipeProvider)) {
      throw new AuthServiceError('ai_provider_mismatch', 409, 'AI consent provider does not match the selected provider');
    }
    let selectedImageProvider: AiRecipeProvider | undefined;
    if ((update.imagePolicyVersion !== undefined || update.imageProvider !== undefined) && update.enabled !== false) {
      let imageService: ReturnType<typeof imageConfig>;
      try {
        imageService = imageConfig();
      } catch {
        throw new AuthServiceError('provider_unavailable', 503, 'Recipe image service is unavailable');
      }
      if (!imageService.enabled) {
        throw new AuthServiceError('provider_unavailable', 503, 'Recipe image service is unavailable');
      }
      selectedImageProvider = imageService.provider;
      if (update.imagePolicyVersion !== 'recipe-images-v2' || update.imageProvider !== selectedImageProvider) {
        throw new AuthServiceError('ai_provider_mismatch', 409, 'Image consent provider does not match the selected provider');
      }
    }
    try {
      const consent = await repository.updateAiConsent(session.userId, {
        ...update,
        ...(update.imagePolicyVersion && selectedImageProvider ? { imageProvider: selectedImageProvider } : {}),
      });
      return { consent, selectedProvider: recipeProvider, ...(imageConfig().enabled ? { selectedImageProvider: imageConfig().provider } : {}) };
    } catch (error) {
      if (error instanceof AiConsentRevisionRequiredError) {
        throw new AuthServiceError('ai_consent_revision_required', error.status, error.message);
      }
      if (error instanceof AiConsentRevisionConflictError) {
        throw new AuthServiceError('ai_consent_revision_conflict', error.status, error.message);
      }
      if (error instanceof AiConsentRequiredError) {
        throw new AuthServiceError('ai_consent_required', 403, 'Global AI recipe consent is required before Dinner consent');
      }
      throw error;
    }
  });

  app.get('/v1/ai-recipes', async (request) => {
    const { session } = await requireVerifiedSession(request, authService);
    return { recipes: await readRecipes(repository, session.userId) };
  });

  app.post('/v1/ai-recipes', async (request, reply) => {
    ensureSameOrigin(request, appOrigin);
    const { session } = await requireVerifiedSession(request, authService);
    ensureCsrf(request, session.csrfTokenHash);
    const parsed = generationRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidPayload();

    const consent = await readConsent(repository, session.userId);
    if (!consent.enabled) throw new AuthServiceError('ai_consent_required', 403, 'AI recipe consent is required');

    const savedRecipes = await readRecipes(repository, session.userId);
    const proposedReferences = parsed.data.existingRecipes ?? [];
    const savedReferences: RecipeReference[] = savedRecipes.map(({ title, ingredients }) => ({ title, ingredients }));
    const knownReferences = uniqueRecipeReferences([...proposedReferences, ...savedReferences]);
    const basePromptReferences = uniqueRecipeReferences([
      ...proposedReferences.slice(-20),
      ...savedReferences.slice(0, 30),
      ...proposedReferences.slice(-50, -20),
      ...savedReferences.slice(30, 50),
    ]).slice(0, MAX_NOVELTY_REFERENCES_IN_PROMPT);

    // Issue #93: one quota unit is reserved before EACH provider attempt and
    // committed as soon as the provider is reached (returned draft, provider
    // error, or rejected draft all consumed a provider call). Only failures
    // before dispatch (consent/capacity aborts) release the reservation.
    let draft: GeneratedRecipeDraft | null = null;
    let noveltyConflict: ReturnType<typeof findRecipeNoveltyConflict> = null;
    const rejectedRecipes: RecipeReference[] = [];
    const requestAbort = createReplyAbortSignal(reply);
    let quota: GenerationRateReservation['quota'] | null = null;
    try {
      for (let attempt = 0; attempt < MAX_NOVELTY_GENERATION_ATTEMPTS; attempt += 1) {
        let reservation: GenerationRateReservation;
        try {
          reservation = await reserveGeneration(limiter, session.userId);
        } catch {
          throw new AuthServiceError('provider_unavailable', 503, 'AI recipe provider is unavailable');
        }
        assertGenerationQuotaAllowed(reservation.quota);
        quota = reservation.quota;
        const existingRecipes = uniqueRecipeReferences([
          ...rejectedRecipes.slice(-10),
          ...basePromptReferences,
        ]).slice(0, MAX_NOVELTY_REFERENCES_IN_PROMPT);
        let providerReached = false;
        try {
          draft = await repository.withAiConsentDispatch(session.userId, { kind: 'home', provider: recipeProvider }, async () => {
            providerReached = true;
            try {
              return parseGeneratedRecipeDraft(await provider.generate({
                ...(parsed.data.dishTitle === undefined ? {} : { dishTitle: parsed.data.dishTitle }),
                ...(parsed.data.dishDescription === undefined ? {} : { dishDescription: parsed.data.dishDescription }),
                ingredients: parsed.data.ingredients,
                constraints: parsed.data.constraints,
                dietProfile: parsed.data.dietProfile as DietProfilePayload,
                existingRecipes,
                signal: requestAbort.signal,
              }));
            } catch {
              throw new AuthServiceError('provider_unavailable', 503, 'AI recipe provider is unavailable');
            }
          }, requestAbort.signal);
        } catch (error) {
          if (providerReached) await commitGeneration(reservation);
          else await releaseGeneration(reservation);
          throw error;
        }
        if (providerReached) await commitGeneration(reservation);
        else await releaseGeneration(reservation);
        if (draft === null) {
          throw new AuthServiceError('provider_unavailable', 503, 'AI recipe provider is unavailable');
        }
        noveltyConflict = findRecipeNoveltyConflict(draft, knownReferences);
        if (noveltyConflict === null) break;
        rejectedRecipes.push({ title: draft.title, ingredients: draft.ingredients });
      }
      if (draft === null) {
        throw new AuthServiceError('provider_unavailable', 503, 'AI recipe provider is unavailable');
      }
    } catch (error) {
      if (error instanceof AiConsentRequiredError) {
        throw new AuthServiceError('ai_consent_required', 403, 'AI recipe consent is required');
      }
      const code = typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: unknown }).code
        : undefined;
      if (code === 'ai_dispatch_capacity' || code === 'ai_dispatch_aborted') {
        throw new AuthServiceError('provider_unavailable', 503, 'AI recipe provider is unavailable');
      }
      throw error;
    } finally {
      requestAbort.dispose();
    }
    if (!isGeneratedRecipeCompatible(draft, parsed.data.dietProfile)) {
      throw new AuthServiceError('ai_recipe_incompatible', 422, 'Generated recipe does not match the active dietary profile');
    }
    if (noveltyConflict !== null) {
      throw new AuthServiceError('ai_recipe_not_novel', 422, 'Generated recipe is not sufficiently different from saved or previously proposed recipes');
    }
    const now = new Date().toISOString();
    const recipe: GeneratedRecipe = {
      ...draft,
      id: randomUUID(),
      source: 'ai',
      createdAt: now,
      updatedAt: now,
    };
    return reply.code(201).send({ recipe, quota });
  });

  app.post('/v1/ai-dinner-reconstruction', async (request, reply) => {
    ensureSameOrigin(request, appOrigin);
    const { session } = await requireVerifiedSession(request, authService);
    ensureCsrf(request, session.csrfTokenHash);
    const parsed = dinnerReconstructionRequestSchema.safeParse(request.body);
    if (!parsed.success) throw invalidPayload();

    const consent = await readConsent(repository, session.userId);
    if (!consent.enabled || consent.dinnerProvider !== recipeProvider) {
      throw new AuthServiceError('ai_consent_required', 403, 'AI dinner reconstruction consent is required');
    }

    // Issue #93: same per-attempt counting as recipe generation — a reached
    // provider consumes the unit even when its output is invalid; only
    // pre-dispatch failures (consent/capacity) release it.
    let reservation: GenerationRateReservation;
    try {
      reservation = await reserveGeneration(limiter, session.userId);
    } catch {
      throw new AuthServiceError('provider_unavailable', 503, 'AI dinner reconstruction provider is unavailable');
    }
    assertGenerationQuotaAllowed(reservation.quota);
    const { quota } = reservation;

    let drafts: DiaryRecipeDraft[];
    const requestAbort = createReplyAbortSignal(reply);
    let providerReached = false;
    try {
      drafts = await repository.withAiConsentDispatch(session.userId, { kind: 'dinner', provider: recipeProvider }, async () => {
        providerReached = true;
        const result = await dinnerReconstructionProvider.reconstruct({
          dinnerText: parsed.data.dinnerText,
          servings: parsed.data.servings,
          signal: requestAbort.signal,
        });
        if (!isValidDinnerDrafts(result, parsed.data.servings)) throw new Error('Dinner reconstruction output is invalid');
        return result;
      }, requestAbort.signal);
    } catch (error) {
      if (providerReached) await commitGeneration(reservation);
      else await releaseGeneration(reservation);
      if (error instanceof AiConsentRequiredError) {
        throw new AuthServiceError('ai_consent_required', 403, 'AI dinner reconstruction consent is required');
      }
      throw new AuthServiceError('provider_unavailable', 503, 'AI dinner reconstruction provider is unavailable');
    } finally {
      requestAbort.dispose();
    }

    await commitGeneration(reservation);
    return reply.code(200).send({ drafts, quota });
  });

  app.post('/v1/ai-recipes/save', async (request) => {
    ensureSameOrigin(request, appOrigin);
    const { session } = await requireVerifiedSession(request, authService);
    ensureCsrf(request, session.csrfTokenHash);
    const { recipe, syncScope } = parseSavableRecipe(request.body);
    const now = new Date().toISOString();
    try {
      await repository.applyMutation(session.userId, { ...createMutation('generated_recipe', recipe.id, 'upsert', recipe, now), syncScope });
    } catch (error) {
      if (error instanceof SyncMembershipRequiredError || error instanceof SyncScopeInvalidError) {
        throw new AuthServiceError('sync_scope_changed', 409, 'The active recipe scope changed');
      }
      throw error;
    }
    return { recipe };
  });

  app.delete('/v1/ai-recipes/:recipeId', async (request, reply) => {
    ensureSameOrigin(request, appOrigin);
    const { session } = await requireVerifiedSession(request, authService);
    ensureCsrf(request, session.csrfTokenHash);
    const recipeId = (request.params as { recipeId: string }).recipeId;
    const existing = await readRecipe(repository, session.userId, recipeId);
    if (existing !== null) {
      const now = new Date().toISOString();
      await repository.applyMutation(session.userId, createMutation('generated_recipe', recipeId, 'delete', null, now));
    }
    return reply.code(204).send();
  });
};
