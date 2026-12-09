// Lives outside src/ so it can use Node APIs without adding Node types to the app build.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { RECIPES } from '@ikuck/shared/recipeCatalog';
import { RECIPE_IMAGES } from './src/domain/recipeImages';

const publicDir = resolve(__dirname, 'public');
const maxBytes = 100_000;

// Reads the canvas size from a lossy (VP8) or extended (VP8X) WebP header.
const webpSize = (bytes: Buffer) => {
  expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
  expect(bytes.toString('ascii', 8, 12)).toBe('WEBP');
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X') return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  if (chunk === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  throw new Error(`Unsupported WebP chunk ${chunk}`);
};

describe('bundled recipe images', () => {
  it('cover every catalog recipe and nothing else', () => {
    expect(Object.keys(RECIPE_IMAGES).sort()).toEqual(RECIPES.map(recipe => recipe.id).sort());
  });

  it.each(Object.entries(RECIPE_IMAGES))('%s ships a small WebP matching its declared size', (id, asset) => {
    expect(asset.src).toBe(`/recipe-images/${id}.webp`);
    expect(asset.alt).toMatch(/immagine generata con AI/);
    const bytes = readFileSync(`${publicDir}${asset.src}`);
    expect(bytes.length).toBeLessThanOrEqual(maxBytes);
    expect(webpSize(bytes)).toEqual({ width: asset.width, height: asset.height });
  });

  it('keeps no orphaned files in the public image folder', () => {
    const files = readdirSync(`${publicDir}/recipe-images`).sort();
    expect(files).toEqual(Object.keys(RECIPE_IMAGES).map(id => `${id}.webp`).sort());
  });
});
