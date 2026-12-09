import { describe, expect, it } from 'vitest';
import { BUNDLED_RECIPE_IMAGE_IDS } from '@ikuck/shared/recipeImages';
import { RECIPE_IMAGES } from './recipeImages';

describe('bundled recipe image contract', () => {
  it('matches the ids the image API refuses to regenerate', () => {
    expect([...BUNDLED_RECIPE_IMAGE_IDS].sort()).toEqual(Object.keys(RECIPE_IMAGES).sort());
  });
});
