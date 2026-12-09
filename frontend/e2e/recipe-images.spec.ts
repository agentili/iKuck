import { expect, test } from '@playwright/test';
import { installOfflineBackend } from './helpers/backendMode';
test('catalog recipes use bundled AI artwork offline without asking the image API', async ({ page, context }) => {
  await installOfflineBackend(page);
  let imageApiRequests = 0;
  await context.route('**/v1/recipe-images/**', async route => {
    imageApiRequests += 1;
    await route.fulfill({ json: { state: 'missing' } });
  });
  await page.goto('/recipes/pollo-al-limone');
  const image = page.getByRole('img', { name: /immagine generata con AI, illustrativa/i });
  await expect(image).toBeVisible();
  await expect(image).toHaveAttribute('src', '/recipe-images/pollo-al-limone.webp');
  expect(await image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(960);
  await expect(page.getByText('Immagine generata con AI · illustrativa, non una foto della ricetta')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Genera immagine', exact: true })).toHaveCount(0);
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Chef', exact: true }).first().click();
  await page.goBack();
  await expect(image).toBeVisible();
  expect(imageApiRequests).toBe(0);
});

test('Profile grants image consent to its selected provider without granting Home recipe consent', async ({ page }) => {
  await installOfflineBackend(page, { responses: {
    'GET /v1/auth/session': { json: { authenticated: true, user: { id: 'image-user', email: 'images@example.com', emailVerifiedAt: '2026-11-01T00:00:00Z' }, csrfToken: 'image-csrf', expiresAt: '2099-01-01T00:00:00Z' } },
    'GET /v1/profile': { json: { profile: { displayName: 'Images' } } },
    'GET /v1/house': { json: null },
    'GET /v1/sync': { json: { changes: [], nextCursor: 0 } },
    'POST /v1/sync': { json: { accepted: [], changes: [], nextCursor: 0 } },
    'GET /v1/ai-recipes/consent': { json: {
      consent: { enabled: false, updatedAt: '2026-11-01T00:00:00Z' },
      selectedProvider: 'gemini', selectedImageProvider: 'openai',
    } },
    'PUT /v1/ai-recipes/consent': { json: {
      consent: { enabled: true, imageProvider: 'openai', imagePolicyVersion: 'recipe-images-v2', updatedAt: '2026-11-01T00:01:00Z' },
      selectedProvider: 'gemini', selectedImageProvider: 'openai',
    } },
  } });
  const imageGrantRequests: import('@playwright/test').Request[] = [];
  let recipeCollectionReads = 0;
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'PUT' && url.pathname === '/v1/ai-recipes/consent') imageGrantRequests.push(request);
    if (request.method() === 'GET' && url.pathname === '/v1/ai-recipes') recipeCollectionReads += 1;
  });

  await page.goto('/profile');
  const homeConsent = page.getByRole('checkbox', { name: 'Acconsento all’invio a Gemini di Google dei dati necessari per creare ricette AI' });
  const imageConsent = page.getByRole('checkbox', { name: 'Acconsento all’invio a OpenAI per le immagini delle ricette' });
  await expect(imageConsent).toBeVisible();
  await expect(homeConsent).not.toBeChecked();
  await imageConsent.check();
  await page.getByRole('button', { name: 'Salva consenso immagini AI' }).click();

  await expect(page.getByText('Consenso immagini attivo per OpenAI.')).toBeVisible();
  await expect(homeConsent).not.toBeChecked();
  expect(imageGrantRequests).toHaveLength(1);
  expect(imageGrantRequests[0]?.headers()['x-csrf-token']).toBe('image-csrf');
  expect(imageGrantRequests[0]?.postDataJSON()).toEqual({
    enabled: true,
    imagePolicyVersion: 'recipe-images-v2',
    imageProvider: 'openai',
    expectedRevision: '2026-11-01T00:00:00Z',
  });
  expect(recipeCollectionReads).toBe(0);
});

test('Profile fails closed when image provider is null and availability is omitted', async ({ page }) => {
  await installOfflineBackend(page, { responses: {
    'GET /v1/auth/session': { json: { authenticated: true, user: { id: 'image-user', email: 'images@example.com', emailVerifiedAt: '2026-11-01T00:00:00Z' }, csrfToken: 'image-csrf', expiresAt: '2099-01-01T00:00:00Z' } },
    'GET /v1/profile': { json: { profile: { displayName: 'Images' } } },
    'GET /v1/house': { json: null },
    'GET /v1/sync': { json: { changes: [], nextCursor: 0 } },
    'POST /v1/sync': { json: { accepted: [], changes: [], nextCursor: 0 } },
    'GET /v1/ai-recipes/consent': { json: {
      consent: { enabled: false, updatedAt: '2026-11-01T00:00:00Z' },
      selectedProvider: 'gemini', selectedImageProvider: null,
    } },
  } });
  let consentWrites = 0;
  let recipeCollectionReads = 0;
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'PUT' && url.pathname === '/v1/ai-recipes/consent') consentWrites += 1;
    if (request.method() === 'GET' && url.pathname === '/v1/ai-recipes') recipeCollectionReads += 1;
  });

  await page.goto('/profile');
  await expect(page.getByText(/Il servizio per la creazione di immagini non è disponibile sul server/i)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /per le immagini/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Salva consenso immagini AI' })).toHaveCount(0);
  await expect(page.getByText(/foto candidate vengono inviati a/i)).toHaveCount(0);
  expect(consentWrites).toBe(0);
  expect(recipeCollectionReads).toBe(0);
});

test('bulk generation is only in profile and bundled catalog recipes offer no single generation', async ({ page, context }) => {
  const consent = { enabled: true, updatedAt: '2026-11-01T00:00:00Z', imageProvider: 'openai', imagePolicyVersion: 'recipe-images-v2' };
  await installOfflineBackend(page, { responses: {
    'GET /v1/auth/session': { json: { authenticated: true, user: { id: 'image-user', email: 'images@example.com', emailVerifiedAt: '2026-11-01T00:00:00Z' }, csrfToken: 'image-csrf', expiresAt: '2099-01-01T00:00:00Z' } },
    'GET /v1/profile': { json: { profile: { displayName: 'Images' } } },
    'GET /v1/house': { json: null },
    'GET /v1/sync': { json: { changes: [], nextCursor: 0 } },
    'POST /v1/sync': { json: { accepted: [], changes: [], nextCursor: 0 } },
    'GET /v1/ai-recipes': { json: { recipes: [] } },
    'GET /v1/ai-recipes/consent': { json: { consent, selectedProvider: 'openai', selectedImageProvider: 'openai' } },
  } });
  let collectionRequests = 0; let singleRequests = 0;
  await context.route('**/v1/recipe-images/**', async route => {
    const request = route.request(); const url = new URL(request.url());
    if (request.method() === 'POST') {
      expect(request.headers()['x-csrf-token']).toBe('image-csrf');
      if (url.pathname === '/v1/recipe-images/generate') collectionRequests += 1;
      else singleRequests += 1;
      await route.fulfill({ status: 202, json: { queued: url.pathname === '/v1/recipe-images/generate' ? 20 : 1 } });
    } else await route.fulfill({ json: { state: 'missing' } });
  });
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Genera tutte le immagini', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: '20 immagini aggiunte alla coda' })).toBeVisible();
  await page.goto('/recipes');
  await expect(page.getByRole('heading', { name: 'Ricette', exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Genera tutte le immagini', exact: true })).toHaveCount(0);
  expect(collectionRequests).toBe(1);
  // Catalog recipes ship bundled artwork, so recipe detail never offers paid single generation for them.
  await page.goto('/recipes/pollo-al-limone');
  await expect(page.getByRole('img', { name: /immagine generata con AI, illustrativa/i })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Genera immagine', exact: true })).toHaveCount(0);
  expect(singleRequests).toBe(0);
});
