import type { SyncMutation } from '@ikuck/shared/contracts';
import type { StoredSyncItem } from './types.js';
import { DIARY_MAX_RECIPES } from '@ikuck/shared/limits';
import { isDinnerEntry, type DinnerEntry } from '@ikuck/shared/dinnerDiary';
import { isDietProfile } from '../diet/validation.js';
import { SyncDiaryRecipeLimitError } from './errors.js';

const isDiaryEntityType = (entityType: SyncMutation['entityType']): boolean =>
  entityType === 'dinner_entry' || entityType === 'saved_recipe';

export const diaryAuthorId = (payload: unknown): string | null => {
  if (typeof payload !== 'object' || payload === null || !('authorId' in payload)) return null;
  const authorId = (payload as { authorId?: unknown }).authorId;
  return typeof authorId === 'string' ? authorId : null;
};

export const normalizeDiaryMutation = (
  userId: string,
  mutation: SyncMutation,
  existing: StoredSyncItem | null,
): SyncMutation => {
  if (!isDiaryEntityType(mutation.entityType)) return mutation;
  if (existing === null) {
    return {
      ...mutation,
      payload: mutation.operation === 'delete'
        ? { authorId: userId }
        : { ...(mutation.payload as Record<string, unknown>), authorId: userId },
    };
  }
  const authorId = diaryAuthorId(existing.payload);
  const payload = mutation.operation === 'delete'
    ? existing.payload ?? { authorId }
    : { ...(mutation.payload as Record<string, unknown>), authorId };
  if (mutation.entityType === 'dinner_entry' && mutation.operation === 'upsert' && !existing.deleted) {
    const existingEntry = existing.payload as DinnerEntry | undefined;
    const incomingEntry = mutation.payload as DinnerEntry | undefined;
    if (existingEntry !== undefined && incomingEntry !== undefined && isDinnerEntry(existingEntry) && isDinnerEntry(incomingEntry)) {
      const recipes = [...existingEntry.recipes];
      const linkedIds = new Set(recipes.map((recipe) => recipe.recipeId));
      for (const recipe of incomingEntry.recipes) {
        if (linkedIds.has(recipe.recipeId)) continue;
        if (recipes.length >= DIARY_MAX_RECIPES) throw new SyncDiaryRecipeLimitError();
        recipes.push(recipe);
        linkedIds.add(recipe.recipeId);
      }
      return { ...mutation, payload: { ...incomingEntry, authorId: existingEntry.authorId, recipes } };
    }
  }
  return { ...mutation, payload };
};

export const mergeStaleDinnerRecipeLinks = (mutation: SyncMutation, existing: StoredSyncItem): SyncMutation | null => {
  if (existing.deleted || mutation.entityType !== 'dinner_entry' || mutation.operation !== 'upsert') return null;
  const existingEntry = existing.payload as DinnerEntry | undefined;
  const incomingEntry = mutation.payload as DinnerEntry | undefined;
  if (existingEntry === undefined || incomingEntry === undefined || !isDinnerEntry(existingEntry) || !isDinnerEntry(incomingEntry)) return null;
  const existingIds = new Set(existingEntry.recipes.map((recipe) => recipe.recipeId));
  const newLinks = incomingEntry.recipes.filter((recipe) => !existingIds.has(recipe.recipeId));
  if (newLinks.length === 0) return null;
  if (existingEntry.recipes.length + newLinks.length > DIARY_MAX_RECIPES) throw new SyncDiaryRecipeLimitError();
  return {
    ...mutation,
    payload: { ...existingEntry, recipes: [...existingEntry.recipes, ...newLinks] },
    clientUpdatedAt: existing.clientUpdatedAt.toISOString(),
  };
};

const DIET_RESTRICTION_RANK: Readonly<Record<import('@ikuck/shared/contracts').DietType, number>> = {
  omnivore: 0,
  pescatarian: 1,
  vegetarian: 2,
  vegan: 3,
};

export const lowerNonNull = (left: number | null, right: number | null): number | null => {
  if (left === null) return right;
  if (right === null) return left;
  return Math.min(left, right);
};

export const higherNonNull = (left: number | null, right: number | null): number | null => {
  if (left === null) return right;
  if (right === null) return left;
  return Math.max(left, right);
};

export const mergeDietProfiles = (left: unknown, right: unknown): import('@ikuck/shared/contracts').DietProfile | null => {
  if (!isDietProfile(left) || !isDietProfile(right)) return null;
  const diet = DIET_RESTRICTION_RANK[left.diet] >= DIET_RESTRICTION_RANK[right.diet]
    ? left.diet
    : right.diet;
  return {
    diet,
    excludedAllergens: [...new Set([...left.excludedAllergens, ...right.excludedAllergens])].sort(),
    nutrition: {
      maxCaloriesPerServing: lowerNonNull(
        left.nutrition.maxCaloriesPerServing,
        right.nutrition.maxCaloriesPerServing,
      ),
      minProteinGramsPerServing: higherNonNull(
        left.nutrition.minProteinGramsPerServing,
        right.nutrition.minProteinGramsPerServing,
      ),
    },
    updatedAt: Date.parse(left.updatedAt) >= Date.parse(right.updatedAt) ? left.updatedAt : right.updatedAt,
  };
};

export const shouldPreserveLiveHouseDietProfile = (
  entityType: string,
  incomingDeleted: boolean,
  existing: import('./types.js').StoredSyncItem | null,
): boolean => entityType === 'diet_profile' && incomingDeleted && existing !== null && !existing.deleted;