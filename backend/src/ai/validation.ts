import type { AiConsent, DietProfilePayload, GeneratedRecipe, GeneratedRecipeDraft } from '@ikuck/shared/contracts';
import {
  GENERATED_RECIPE_DESCRIPTION_MAX_LENGTH,
  GENERATED_RECIPE_STEP_MAX_LENGTH,
  GENERATED_RECIPE_TITLE_MAX_LENGTH,
  RECIPE_MAX_INGREDIENTS,
} from '@ikuck/shared/limits';
import { z } from 'zod';

const dietTypes = ['omnivore', 'vegetarian', 'pescatarian', 'vegan'] as const;
const euAllergens = [
  'gluten',
  'crustaceans',
  'eggs',
  'fish',
  'peanuts',
  'soybeans',
  'milk',
  'nuts',
  'celery',
  'mustard',
  'sesame',
  'sulphites',
  'lupin',
  'molluscs',
] as const;

const unique = <T>(items: T[]): boolean => new Set(items).size === items.length;

export const generatedRecipeDraftSchema = z.object({
  title: z.string().trim().min(1).max(GENERATED_RECIPE_TITLE_MAX_LENGTH),
  description: z.string().trim().min(1).max(GENERATED_RECIPE_DESCRIPTION_MAX_LENGTH),
  ingredients: z.array(z.object({
    name: z.string().trim().min(1).max(120),
    amount: z.string().trim().min(1).max(80),
  }).strict()).min(1).max(RECIPE_MAX_INGREDIENTS),
  steps: z.array(z.string().trim().min(1).max(GENERATED_RECIPE_STEP_MAX_LENGTH)).min(1).max(20),
  diets: z.array(z.enum(dietTypes)).min(1).max(dietTypes.length).refine(unique, 'Diets must be unique'),
  allergens: z.array(z.enum(euAllergens)).max(euAllergens.length).refine(unique, 'Allergens must be unique'),
}).strict();

export const generatedRecipeSchema = generatedRecipeDraftSchema.extend({
  id: z.string().min(1).max(128),
  source: z.literal('ai'),
  createdAt: z.string().datetime({ offset: true }),
  updatedAt: z.string().datetime({ offset: true }),
}).strict();

const aiConsentObjectSchema = z.object({
  enabled: z.boolean(),
  updatedAt: z.string().datetime({ offset: true }),
  homeProvider: z.enum(['openai', 'gemini']).optional(),
  dinnerProvider: z.enum(['openai', 'gemini']).optional(),
  imagePolicyVersion: z.enum(['recipe-images-v1', 'recipe-images-v2']).optional(),
  imageProvider: z.enum(['openai', 'gemini']).optional(),
}).strict();


export const aiConsentSyncSchema = aiConsentObjectSchema.omit({ homeProvider: true, dinnerProvider: true, imagePolicyVersion: true, imageProvider: true });

// Stored consents written before the chef-chat removal may still carry the
// legacy chat grant fields. Accept and strip them so the remaining AI
// consent (home/dinner/images) is preserved instead of being discarded.
export const aiConsentSchema = aiConsentObjectSchema.extend({
  chatProvider: z.enum(['openai', 'gemini']).optional(),
  chatPolicyVersion: z.literal('chef-chat-v1').optional(),
}).strict().transform((value): AiConsent => ({
  enabled: value.enabled,
  updatedAt: value.updatedAt,
  ...(value.homeProvider === undefined ? {} : { homeProvider: value.homeProvider }),
  ...(value.dinnerProvider === undefined ? {} : { dinnerProvider: value.dinnerProvider }),
  ...(value.imagePolicyVersion === undefined ? {} : { imagePolicyVersion: value.imagePolicyVersion }),
  ...(value.imageProvider === undefined ? {} : { imageProvider: value.imageProvider }),
}));

export const parseAiConsent = (value: unknown): AiConsent | null => {
  const result = aiConsentSchema.safeParse(value);
  return result.success ? result.data : null;
};

export const parseGeneratedRecipeDraft = (value: unknown): GeneratedRecipeDraft | null => {
  const result = generatedRecipeDraftSchema.safeParse(value);
  return result.success ? result.data : null;
};

export const isGeneratedRecipe = (value: unknown): value is GeneratedRecipe => generatedRecipeSchema.safeParse(value).success;

export const isAiConsent = (value: unknown): value is AiConsent => parseAiConsent(value) !== null;

export const isGeneratedRecipeCompatible = (
  recipe: Pick<GeneratedRecipeDraft, 'diets' | 'allergens'>,
  profile: DietProfilePayload,
): boolean => recipe.diets.includes(profile.diet)
  && !recipe.allergens.some((allergen) => profile.excludedAllergens.includes(allergen));
