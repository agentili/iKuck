/**
 * Generate CSS custom properties from design-tokens.json
 * This makes design-tokens.json the single source of truth.
 */

import fs from 'fs';
import path from 'path';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const TOKENS_FILE = path.join(REPO_ROOT, 'design-tokens.json');
const OUTPUT_FILE = path.join(REPO_ROOT, 'frontend/src/design-tokens.generated.css');

const tokens = JSON.parse(fs.readFileSync(TOKENS_FILE, 'utf8'));

function getValue(token) {
  return token.$value;
}

function getSemantic(category, key) {
  return tokens.semantic.$value[category][key].$value;
}

function getPalette(paletteKey, theme, key) {
  return tokens.palettes.$value[paletteKey][theme][key].$value;
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `${r} ${g} ${b}`;
}

function toKebabCase(str) {
  return str
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .replace(/([a-z])([0-9])/g, '$1-$2')
    .replace(/([0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();
}

function generateRootTokens() {
  const lines = [];
  lines.push(':root {');
  lines.push('  /* Tailwind compatibility names resolve only to the semantic palette. */');
  
  // TK tokens (light)
  const tkKeys = Object.keys(tokens.semantic.$value.tk);
  for (const key of tkKeys) {
    const cssKey = toKebabCase(key);
    lines.push(`  --tk-${cssKey}: ${getSemantic('tk', key)};`);
  }

  // IK tokens (light)
  const ikKeys = Object.keys(tokens.semantic.$value.ik);
  for (const key of ikKeys) {
    const cssKey = toKebabCase(key);
    lines.push(`  --ik-${cssKey}: ${getSemantic('ik', key)};`);
  }

  // Ease out
  lines.push(`  --ease-out: ${tokens.semantic.$value.easeOut.$value};`);

  lines.push('}');
  return lines.join('\n');
}

function generateDarkTheme() {
  const lines = [];
  lines.push("html[data-theme='dark'] {");
  lines.push('  color-scheme: dark;');
  
  // TK tokens (dark)
  const tkDarkKeys = Object.keys(tokens.semantic.$value.tkDark);
  for (const key of tkDarkKeys) {
    const cssKey = toKebabCase(key);
    lines.push(`  --tk-${cssKey}: ${getSemantic('tkDark', key)};`);
  }

  // IK tokens (dark)
  const ikDarkKeys = Object.keys(tokens.semantic.$value.ikDark);
  for (const key of ikDarkKeys) {
    const cssKey = toKebabCase(key);
    lines.push(`  --ik-${cssKey}: ${getSemantic('ikDark', key)};`);
  }

  lines.push('}');
  return lines.join('\n');
}

function generatePalettes() {
  const lines = [];
  const paletteKeys = Object.keys(tokens.palettes.$value);
  
  // Light palettes
  for (const paletteKey of paletteKeys) {
    lines.push(`:root[data-palette='${paletteKey}'], .ik-palette-option[data-palette='${paletteKey}'] {`);
    const lightKeys = Object.keys(tokens.palettes.$value[paletteKey].light);
    for (const key of lightKeys) {
      if (key === 'label' || key === 'description') continue;
      const cssKey = toKebabCase(key);
      lines.push(`  --ik-palette-${cssKey}: ${getPalette(paletteKey, 'light', key)};`);
    }
    // Add RGB variants
    for (const key of ['page', 'surface', 'ink', 'accent', 'accentDark', 'soft']) {
      const hex = getPalette(paletteKey, 'light', key);
      const cssKey = toKebabCase(key);
      lines.push(`  --ik-palette-${cssKey}-rgb: ${hexToRgb(hex)};`);
    }
    lines.push('}');
  }
  
  // Dark palettes
  for (const paletteKey of paletteKeys) {
    lines.push(`html[data-theme='dark'][data-palette='${paletteKey}'] {`);
    const darkKeys = Object.keys(tokens.palettes.$value[paletteKey].dark);
    for (const key of darkKeys) {
      if (key === 'label' || key === 'description') continue;
      const cssKey = toKebabCase(key);
      lines.push(`  --ik-palette-${cssKey}: ${getPalette(paletteKey, 'dark', key)};`);
    }
    // Add RGB variants
    for (const key of ['page', 'surface', 'ink', 'accent', 'accentDark', 'soft']) {
      const hex = getPalette(paletteKey, 'dark', key);
      const cssKey = toKebabCase(key);
      lines.push(`  --ik-palette-${cssKey}-rgb: ${hexToRgb(hex)};`);
    }
    lines.push('}');
  }
  
  // Shared palette routing
  lines.push('');
  lines.push('html[data-palette][data-theme] {');
  lines.push('  --ik-porcelain: var(--ik-palette-page);');
  lines.push('  --ik-surface: var(--ik-palette-surface);');
  lines.push('  --ik-ink: var(--ik-palette-ink);');
  lines.push('  --ik-ink-muted: var(--ik-palette-muted-ink);');
  lines.push('  --ik-basil: var(--ik-palette-accent);');
  lines.push('  --ik-basil-dark: var(--ik-palette-accent-dark);');
  lines.push('  --ik-sage: var(--ik-palette-soft);');
  lines.push('  --ik-mist: var(--ik-palette-mist);');
  lines.push('  --ik-border: var(--ik-palette-border);');
  lines.push('  --ik-border-strong: var(--ik-palette-border-strong);');
  lines.push('  --ik-focus: var(--ik-palette-focus);');
  lines.push('  --tk-white: var(--ik-palette-surface-rgb);');
  lines.push('  --tk-porcelain: var(--ik-palette-page-rgb);');
  lines.push('  --tk-ink: var(--ik-palette-ink-rgb);');
  lines.push('  --tk-basil: var(--ik-palette-accent-rgb);');
  lines.push('  --tk-sage: var(--ik-palette-soft-rgb);');
  lines.push('  --tk-emerald-50: var(--ik-palette-soft-rgb);');
  lines.push('  --tk-emerald-100: var(--ik-palette-soft-rgb);');
  lines.push('  --tk-emerald-200: var(--ik-palette-soft-rgb);');
  lines.push('  --tk-emerald-300: var(--ik-palette-accent-rgb);');
  lines.push('  --tk-emerald-500: var(--ik-palette-accent-rgb);');
  lines.push('  --tk-emerald-600: var(--ik-palette-accent-rgb);');
  lines.push('  --tk-emerald-700: var(--ik-palette-accent-dark-rgb);');
  lines.push('  --tk-emerald-800: var(--ik-palette-accent-dark-rgb);');
  lines.push('  --tk-emerald-900: var(--ik-palette-accent-dark-rgb);');
  lines.push('  --tk-emerald-950: var(--ik-palette-ink-rgb);');
  lines.push('}');
  
  return lines.join('\n');
}

function generate() {
  const parts = [
    '/* ===========================================================================',
    '   iKuck Design Tokens — GENERATED from design-tokens.json',
    '   Do not edit this file directly. Run `npm run tokens:generate` to update.',
    '   =========================================================================== */',
    '',
    generateRootTokens(),
    '',
    generateDarkTheme(),
    '',
    generatePalettes(),
    '',
  ];
  
  const output = parts.join('\n');
  fs.writeFileSync(OUTPUT_FILE, output);
  console.log(`Generated ${OUTPUT_FILE}`);
}

generate();