import { expect, test, type Page } from '@playwright/test';
import { assertOfflineBackendClean, installOfflineBackend } from './helpers/backendMode';
import {
  goToKitchen,
  kitchenHeading,
  landingHeading,
  openPantryInventory,
} from './helpers/appMode';

const waitForDietProfilePersistence = async (
  page: Page,
  expected: { diet?: string; fishExcluded?: boolean } = { fishExcluded: true },
): Promise<void> => {
  await page.waitForFunction((expectedProfile) => new Promise<boolean>((resolve) => {
    const request = indexedDB.open('ikuck-local-v2');
    request.onerror = () => resolve(false);
    request.onsuccess = () => {
      const database = request.result;
      try {
        const read = database.transaction('keyValue', 'readonly').objectStore('keyValue').get('diet-profile');
        read.onerror = () => {
          database.close();
          resolve(false);
        };
        read.onsuccess = () => {
          const value = read.result;
          database.close();
          if (typeof value !== 'string') {
            resolve(false);
            return;
          }
          try {
            const profile = JSON.parse(value) as { profile?: { diet?: unknown; excludedAllergens?: unknown } };
            const allergens = profile.profile?.excludedAllergens;
            const dietMatches = expectedProfile.diet === undefined || profile.profile?.diet === expectedProfile.diet;
            const fishMatches = expectedProfile.fishExcluded === undefined
              || (Array.isArray(allergens) && allergens.includes('fish') === expectedProfile.fishExcluded);
            resolve(dietMatches && fishMatches);
          } catch {
            resolve(false);
          }
        };
      } catch {
        database.close();
        resolve(false);
      }
    };
  }), expected);
};

const waitForActivityPersistence = async (page: Page): Promise<void> => {
  await page.waitForFunction(() => new Promise<boolean>((resolve) => {
    const request = indexedDB.open('ikuck-local-v2');
    request.onerror = () => resolve(false);
    request.onsuccess = () => {
      const database = request.result;
      try {
        const store = database.transaction('keyValue', 'readonly').objectStore('keyValue');
        const events = store.get('activity');
        const preferences = store.get('recipe-preferences');
        events.onerror = () => { database.close(); resolve(false); };
        preferences.onerror = () => { database.close(); resolve(false); };
        preferences.onsuccess = () => {
          const eventValue = events.result;
          const preferenceValue = preferences.result;
          database.close();
          if (typeof eventValue !== 'string' || typeof preferenceValue !== 'string') {
            resolve(false);
            return;
          }
          try {
            const eventItems = JSON.parse(eventValue) as { items?: Array<{ recipeId?: string }> };
            const preferenceItems = JSON.parse(preferenceValue) as { items?: Array<{ recipeId?: string; note?: string }> };
            resolve(eventItems.items?.some((item) => item.recipeId === 'pasta-tonno-pomodoro') === true
              && preferenceItems.items?.some((item) => item.recipeId === 'pasta-tonno-pomodoro' && item.note === 'Da rifare presto') === true);
          } catch {
            resolve(false);
          }
        };
      } catch {
        database.close();
        resolve(false);
      }
    };
  }));
};

test.beforeEach(async ({ context, page }, testInfo) => {
  await context.clearCookies();
  const serviceWorkerScenarios = new Set([
    'verified local recipe imagery is labelled and remains available offline with an honest fallback',
    'manifest is available and the application works offline after first load',
  ]);
  await installOfflineBackend(page, {
    serviceWorkers: serviceWorkerScenarios.has(testInfo.titlePath.at(-1) ?? '') ? 'allow' : 'block',
  });
  await page.route('**/v1/house', (route) => route.fulfill({ status: 200, json: null }));
});

test.afterEach(async ({ page }) => {
  assertOfflineBackendClean(page);
});

const resetPantry = async (page: Page): Promise<void> => {
  await page.goto('/pantry');
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await expect(page.getByRole('heading', { name: 'La tua dispensa' })).toBeVisible();
};

const openHomeRecipes = async (page: Page): Promise<void> => {
  await openPantryInventory(page);
  const recipesLink = page.getByRole('link', { name: 'Trova ricette' });
  await recipesLink.scrollIntoViewIfNeeded();
  await recipesLink.click();
  await expect(page.getByRole('heading', { name: kitchenHeading })).toBeVisible();
};

const openPantry = async (page: Page): Promise<void> => {
  await page.getByRole('navigation', { name: 'Navigazione principale' })
    .getByRole('link', { name: 'Dispensa', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'La tua dispensa' })).toBeVisible();
  await openPantryInventory(page);
};

test('Home quick add uses the shared pantry, dismisses suggestions before the dialog, and survives reload', async ({ page }) => {
  await resetPantry(page);
  await goToKitchen(page);
  await expect(page.getByRole('heading', { name: kitchenHeading })).toBeVisible();

  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  const dialog = page.getByRole('dialog', { name: 'Aggiungi ingredienti' });
  const input = dialog.getByRole('combobox', { name: 'Ingredienti presenti' });
  await input.fill('pom');
  await expect(dialog.getByRole('listbox', { name: 'Ingredienti suggeriti' })).toBeVisible();
  await input.press('Escape');
  await expect(dialog.getByRole('listbox', { name: 'Ingredienti suggeriti' })).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  const reopenedDialog = page.getByRole('dialog', { name: 'Aggiungi ingredienti' });
  await reopenedDialog.getByRole('combobox', { name: 'Ingredienti presenti' }).fill('pomodoro, ingrediente libero');
  await reopenedDialog.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await expect(page.getByText('Pomodoro', { exact: true })).toBeVisible();
  await expect(page.getByText('ingrediente libero', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText('Pomodoro', { exact: true })).toBeVisible();
  await expect(page.getByText('ingrediente libero', { exact: true })).toBeVisible();
});

test('user adds pantry items, requests recipes and opens one', async ({ page }) => {
  await resetPantry(page);

  await page.getByLabel('Cerca e aggiungi').fill('pasta, tonno, passata');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await openPantryInventory(page);
  await expect(page.getByText('Pasta', { exact: true })).toBeVisible();
  const searchBtn = page.getByRole('button', { name: 'Trova ricette' });
  // Navigate to kitchen page to find 'Trova ricette' button
  await goToKitchen(page)
  await expect(searchBtn).toBeEnabled({ timeout: 10000 });
  await searchBtn.click();
  // Chef flow: first proposal shown
  await expect(page.getByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();
  await expect(page.getByText('Hai tutto')).toBeVisible();
  // Tieni -> conferma
  await page.getByRole('button', { name: 'Tieni' }).click();
  await expect(page.getByRole('heading', { name: 'Conferma cena leggera' })).toBeVisible();
  await page.getByRole('button', { name: 'Conferma' }).click();
  // Back to kitchen, recipe should be in diary
  await page.reload();
  await expect(page.getByRole('heading', { name: kitchenHeading })).toBeVisible();
});

test('verified local recipe imagery is labelled and remains available offline with an honest fallback', async ({ page, context }) => {
  await resetPantry(page);
  await page.getByLabel('Cerca e aggiungi').fill('uova, passata, aglio');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await openPantryInventory(page);
  await goToKitchen(page);
  const searchBtn = page.getByRole('button', { name: 'Trova ricette' });
  await expect(searchBtn).toBeEnabled({ timeout: 10000 });
  await searchBtn.click();
  // Chef flow: first proposal shown
  await expect(page.getByRole('heading', { name: 'Uova al pomodoro' })).toBeVisible();
  const photoAlt = /immagine generata con AI, illustrativa/i;
  const localPhoto = page.getByRole('img', { name: photoAlt });
  await expect(localPhoto).toBeVisible();
  expect(await localPhoto.getAttribute('src')).toBe('/recipe-images/uova-al-pomodoro.webp');
  // Tieni -> conferma to save to diary
  await page.getByRole('button', { name: 'Tieni' }).click();
  await expect(page.getByRole('heading', { name: 'Conferma cena leggera' })).toBeVisible();
  await page.getByRole('button', { name: 'Conferma' }).click();
  // Now open the recipe from diary (navigate to recipes page)
  await page.getByRole('link', { name: 'Apri ricetta' }).click();
  await expect(page.getByRole('heading', { name: 'Uova al pomodoro' })).toBeVisible();
  await expect(page.getByRole('img', { name: photoAlt })).toBeVisible();
  await page.waitForFunction(() => 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('img', { name: photoAlt })).toBeVisible();
  await context.setOffline(false);
});

test('pantry survives reload and extended mode names one missing ingredient', async ({ page }) => {
  await resetPantry(page);

  await page.getByLabel('Cerca e aggiungi').fill('pasta, uova, pancetta');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await page.reload();
  await openPantryInventory(page);
  await expect(page.getByText('Pancetta', { exact: true })).toBeVisible();
  await goToKitchen(page);
  // Wait for hydration before checking the checkbox
  await page.getByLabel('Anche con 1 ingrediente in più').waitFor({ state: 'visible' });
  await page.getByLabel('Anche con 1 ingrediente in più').check();
  const searchBtn = page.getByRole('button', { name: 'Trova ricette' });
  await expect(searchBtn).toBeEnabled();
  await searchBtn.click();
  // Chef flow: first proposal with one missing
  await expect(page.getByText('Ti manca solo…')).toBeVisible();
  await expect(page.getByText('Ti manca: Parmigiano')).toBeVisible();
});

test('the core flow works at 320px using only the keyboard', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await resetPantry(page);
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });

  await expect(page.getByLabel('Cerca e aggiungi')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Profilo', exact: true })).toBeVisible();
  for (let step = 0; step < 12; step += 1) {
    if (await page.getByLabel('Cerca e aggiungi').evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(page.getByLabel('Cerca e aggiungi')).toBeFocused();
  await page.keyboard.type('pasta, tonno, passata');
  await page.keyboard.press('Enter');

  // Inventory is open by default; verify it's open and content is visible
  const inventorySummary = page.locator('details').filter({ hasText: 'Inventario' }).locator('summary');
  await expect(inventorySummary.locator('..')).toHaveAttribute('open');
  const passata = page.getByText('Passata di pomodoro', { exact: true });
  await expect(passata).toBeVisible({ timeout: 10000 });

  const recipesLink = page.getByRole('link', { name: 'Trova ricette' });
  // Ensure the link is in the viewport before tabbing to it
  await recipesLink.scrollIntoViewIfNeeded();
  for (let step = 0; step < 60; step += 1) {
    if (await recipesLink.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(recipesLink).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByRole('heading', { name: kitchenHeading })).toBeVisible();
  const searchButton = page.getByRole('button', { name: 'Trova ricette' });
  for (let step = 0; step < 60; step += 1) {
    if (await searchButton.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(searchButton).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByText('Pasta tonno e pomodoro')).toBeVisible();
  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);
});

test('keeps recipe search above the mobile navigation before optional content', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await goToKitchen(page);
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();

  const searchButton = page.getByRole('button', { name: 'Trova ricette' });
  const navigation = page.getByRole('navigation', { name: 'Navigazione principale' });
  await expect(searchButton).toBeVisible();

  const [searchBox, navigationBox] = await Promise.all([searchButton.boundingBox(), navigation.boundingBox()]);
  expect(searchBox).not.toBeNull();
  expect(navigationBox).not.toBeNull();
  expect(searchBox!.y + searchBox!.height).toBeLessThanOrEqual(navigationBox!.y - 16);

  await expect(page.getByRole('link', { name: 'Apri tutta la dispensa' })).toBeVisible();
});

test('keeps recipe search unobscured after adding pantry ingredients on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await resetPantry(page);

  await page.getByLabel('Cerca e aggiungi').fill('pasta, tonno, pomodoro');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await openHomeRecipes(page);

  const searchButton = page.getByRole('button', { name: 'Trova ricette' });
  const navigation = page.getByRole('navigation', { name: 'Navigazione principale' });
  const [searchBox, navigationBox] = await Promise.all([searchButton.boundingBox(), navigation.boundingBox()]);
  expect(searchBox).not.toBeNull();
  expect(navigationBox).not.toBeNull();
  expect(searchBox!.y + searchBox!.height).toBeLessThanOrEqual(navigationBox!.y - 16);
});

test('suggested ingredients can be added without typing', async ({ page }) => {
  await resetPantry(page);

  await page.getByText('Idee da aggiungere', { exact: true }).click();
  const suggestions = page.getByRole('region', { name: 'Potresti aggiungere' });
  await expect(suggestions.getByRole('button', { name: 'Aggiungi Cipolla' })).toBeVisible();
  await suggestions.getByRole('button', { name: 'Aggiungi Cipolla' }).click();
  await openPantryInventory(page);
  // Use locator to target the ingredient name span specifically, not the remove button
  await expect(page.getByRole('list', { name: 'La tua dispensa' }).locator('li').filter({ hasText: 'Cipolla' }).getByText('Cipolla', { exact: true })).toBeVisible();
  await expect(suggestions.getByRole('button', { name: 'Aggiungi Cipolla' })).toHaveCount(0);
});

test('local suggestions refresh after pantry and diet changes', async ({ page }) => {
  await resetPantry(page);

  await page.getByLabel('Cerca e aggiungi').fill('pasta');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await goToKitchen(page);
  let searchBtn = page.getByRole('button', { name: 'Trova ricette' });
  await expect(searchBtn).toBeEnabled({ timeout: 10000 });
  await searchBtn.click();
  // Chef flow: first proposal (likely none with just pasta, or one-missing)
  // Add more ingredients in Dispensa and search again in Cucina
  await openPantry(page);
  await page.getByLabel('Cerca e aggiungi').fill('tonno, passata, ceci, aglio, melanzane, basilico, uova');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await goToKitchen(page);
  searchBtn = page.getByRole('button', { name: 'Trova ricette' });
  await expect(searchBtn).toBeEnabled({ timeout: 10000 });
  await searchBtn.click();
  // Should have proposals now (first proposal depends on variety ordering)
  await expect(page.getByRole('article').getByRole('heading', { level: 2 })).toBeVisible();
  // Scarta to see next proposal (simulates "Altre idee")
  await page.getByRole('button', { name: 'Scarta' }).click();
  // Change diet to vegan in Dispensa preferences and search again
  await openPantry(page);
  await page.getByText('Preferenze e scadenze', { exact: true }).click();
  await page.getByText('Filtri alimentari', { exact: true }).click();
  await page.getByLabel('Dieta').selectOption('vegan');
  await goToKitchen(page);
  searchBtn = page.getByRole('button', { name: 'Trova ricette' });
  await expect(searchBtn).toBeEnabled({ timeout: 10000 });
  await searchBtn.click();
  // Pasta tonno e pomodoro should not appear (not vegan)
  await expect(page.getByText('Pasta tonno e pomodoro')).toHaveCount(0);

  await openPantry(page);
  await page.reload();
  await openPantryInventory(page);
  await expect(page.getByRole('list', { name: 'La tua dispensa' }).getByText('Pasta', { exact: true })).toBeVisible();
  await expect(page.getByText('Tonno', { exact: true })).toBeVisible();
});

test('diet and allergen filters block recipes and explain nutrition estimates', async ({ page }) => {
  test.setTimeout(90_000);
  await resetPantry(page);

  await page.getByLabel('Cerca e aggiungi').fill('pasta, tonno, passata');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  const searchInKitchen = async () => {
    await goToKitchen(page);
    const searchBtn = page.getByRole('button', { name: 'Trova ricette' });
    await expect(searchBtn).toBeEnabled({ timeout: 30000 });
    await searchBtn.click();
  };
  const setDiet = async (value: string) => {
    await openPantry(page);
    await page.getByText('Preferenze e scadenze', { exact: true }).click();
    await page.getByText('Filtri alimentari', { exact: true }).click();
    await page.getByLabel('Dieta').selectOption(value);
    // searchInKitchen() navigates with a full page.goto: wait until the diet
    // profile is committed to IndexedDB, otherwise hydration after reload may
    // read the stale profile (CI flake, PR #115).
    await waitForDietProfilePersistence(page, { diet: value });
  };
  await searchInKitchen();
  await expect(page.getByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();
  // Nutrition summary in proposal, allergens explained in recipe detail
  await expect(page.getByText('Stima indicativa')).toBeVisible();
  await page.getByRole('link', { name: 'Apri ricetta' }).click();
  await expect(page.getByRole('heading', { name: 'Nutrizione stimata per porzione' })).toBeVisible();
  await expect(page.getByText(/Allergeni dichiarati: glutine, pesce/)).toBeVisible();

  // Change to vegetarian - should not show Pasta tonno e pomodoro (has fish)
  await setDiet('vegetarian');
  await searchInKitchen();
  await expect(page.getByText('Pasta tonno e pomodoro')).toHaveCount(0);

  // Back to omnivore - should show again
  await setDiet('omnivore');
  await searchInKitchen();
  await expect(page.getByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();

  // Exclude fish - should not show
  await openPantry(page);
  await page.getByText('Preferenze e scadenze', { exact: true }).click();
  await page.getByText('Filtri alimentari', { exact: true }).click();
  await page.getByLabel('Escludi pesce').check();
  await waitForDietProfilePersistence(page);
  await searchInKitchen();
  await expect(page.getByText('Pasta tonno e pomodoro')).toHaveCount(0);

  // Uncheck fish exclusion - should show again
  await openPantry(page);
  await page.getByText('Preferenze e scadenze', { exact: true }).click();
  await page.getByText('Filtri alimentari', { exact: true }).click();
  await page.getByLabel('Escludi pesce').uncheck();
  await waitForDietProfilePersistence(page, { fishExcluded: false });
  await searchInKitchen();
  await expect(page.getByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();
});

test('nutrition filters persist and keep the narrow layout without overflow', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await resetPantry(page);

  await page.getByLabel('Cerca e aggiungi').fill('pasta, tonno, passata');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await page.getByText('Preferenze e scadenze', { exact: true }).click();
  await page.getByText('Filtri alimentari', { exact: true }).click();
  await page.getByLabel('Calorie massime per porzione').fill('400');
  await page.getByLabel('Escludi pesce').check();
  await expect(page.getByLabel('Escludi pesce')).toBeChecked();
  await waitForDietProfilePersistence(page);

  await openHomeRecipes(page);
  await page.getByRole('button', { name: 'Trova ricette' }).click();
  await expect(page.getByText('Pasta tonno e pomodoro')).toHaveCount(0);

  await openPantry(page);
  await page.reload();
  await page.getByText('Preferenze e scadenze', { exact: true }).click();
  await page.getByText('Filtri alimentari', { exact: true }).click();
  await expect(page.getByLabel('Calorie massime per porzione')).toHaveValue('400');
  await expect(page.getByLabel('Escludi pesce')).toBeChecked();

  const hasHorizontalOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(hasHorizontalOverflow).toBe(false);
});

test('shopping list accepts manual and recipe-derived items offline', async ({ page }) => {
  await page.goto('/shopping-list');
  await expect(page.getByRole('heading', { name: 'Lista della spesa' })).toBeVisible();
  await page.getByLabel('Cosa ti serve?').fill('latte');
  await page.getByText('Quantità e note').click();
  await page.getByLabel('Quantità da acquistare').fill('1');
  await page.getByLabel('Unità di misura della spesa').selectOption('l');
  await page.getByRole('button', { name: 'Aggiungi alla lista' }).click();
  await expect(page.getByText('Latte', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Segna Latte come acquistato' }).click();
  await expect(page.getByRole('heading', { name: /Acquistati/ })).toBeVisible();

  await page.goto('/recipes/pasta-tonno-pomodoro');
  await page.getByRole('button', { name: 'Aggiungi mancanti alla spesa' }).click();
  await expect(page.getByRole('link', { name: 'Apri la lista della spesa' })).toBeVisible();
  await page.getByRole('link', { name: 'Apri la lista della spesa' }).click();

  // Wait for the route transition, then scope to the intended shopping row: every
  // recipe-derived row carries the recipe title, so a bare text filter also matches
  // the recipe detail page and its sibling rows.
  const shoppingListHeading = page.getByRole('heading', { name: 'Lista della spesa' });
  await expect(shoppingListHeading).toBeVisible();
  const pastaRow = page
    .getByRole('region', { name: /Da acquistare/ })
    .getByRole('listitem')
    .filter({ has: page.getByRole('button', { name: 'Segna Pasta come acquistato', exact: true }) });
  await expect(pastaRow).toHaveCount(1);
  await expect(pastaRow.getByText('Pasta', { exact: true })).toBeVisible();

  await page.reload();
  await expect(shoppingListHeading).toBeVisible();
  await expect(pastaRow).toHaveCount(1);
  await expect(pastaRow.getByText('Pasta', { exact: true })).toBeVisible();
});

test('activity records cooking, preferences and private notes offline', async ({ page }) => {
  await resetPantry(page);
  await page.getByLabel('Cerca e aggiungi').fill('pasta, tonno, passata');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await openPantryInventory(page);
  await expect(page.getByText('Pasta', { exact: true })).toBeVisible();
  await goToKitchen(page);
  await expect(page.getByRole('heading', { name: kitchenHeading })).toBeVisible();
  await page.getByRole('button', { name: 'Trova ricette' }).click();
  // Chef flow: first proposal
  await expect(page.getByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();
  // Tieni -> conferma
  await page.getByRole('button', { name: 'Tieni' }).click();
  await expect(page.getByRole('heading', { name: 'Conferma cena leggera' })).toBeVisible();
  // Set servings to 1 using the stepper buttons
  const decreaseBtn = page.getByRole('button', { name: /Diminuisci porzioni/ });
  await expect(decreaseBtn).toBeEnabled();
  await decreaseBtn.click();
  await page.getByRole('button', { name: 'Conferma' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Cena registrata. Nessun ingrediente della dispensa è stato scalato.' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Ricetta aggiunta alla cronologia.' })).toBeVisible();
  // Open recipe detail from proposal footer (Apri ricetta)
  await page.getByRole('link', { name: 'Apri ricetta' }).click();
  await expect(page.getByRole('heading', { name: 'Ingredienti', level: 2, exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Aggiungi ai preferiti' }).click();
  await page.getByRole('button', { name: 'Valuta Pasta tonno e pomodoro: 5 stelle' }).click();
  await page.getByLabel('Nota privata sulla ricetta').fill('Da rifare presto');
  await page.getByRole('button', { name: 'Salva preferenza' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Preferenza salvata.' })).toHaveText('Preferenza salvata.');
  // The success message reflects in-memory state; a full navigation must wait for both IndexedDB writes.
  await waitForActivityPersistence(page);

  await page.goto('/activity');
  await expect(page.getByRole('heading', { name: 'La tua attività' })).toBeVisible();
  const cookHistory = page.getByRole('region', { name: 'Ricette cucinate' });
  const recipePreferences = page.getByRole('region', { name: 'Preferiti e valutazioni' });
  await expect(cookHistory.getByText('Pasta tonno e pomodoro', { exact: true })).toHaveCount(1);
  await expect(recipePreferences.getByText('Pasta tonno e pomodoro', { exact: true })).toHaveCount(1);
  await expect(recipePreferences.getByText('Preferita')).toBeVisible();
  await expect(recipePreferences.getByText('5/5')).toBeVisible();
  await expect(recipePreferences.getByText('Nota privata: Da rifare presto')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'La tua attività' })).toBeVisible();
  await expect(cookHistory.getByText('Pasta tonno e pomodoro', { exact: true })).toHaveCount(1);
  await expect(recipePreferences.getByText('5/5')).toBeVisible();
  await expect(recipePreferences.getByText('Nota privata: Da rifare presto')).toBeVisible();
});

test('manifest is available and the application works offline after first load', async ({ page, context }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/iKuck/);

  const manifestResponse = await page.request.get('/manifest.webmanifest');
  expect(manifestResponse.ok()).toBe(true);
  const manifest = await manifestResponse.json();
  expect(manifest.name).toBe('iKuck');
  expect(manifest.id).toBe('/');
  expect(manifest.start_url).toBe('/');
  expect(manifest.shortcuts.map((shortcut: { url: string }) => shortcut.url)).toEqual(
    ['/cucina', '/plan', '/recipes', '/pantry', '/shopping-list'],
  );
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ sizes: '192x192', purpose: 'any' }),
    expect.objectContaining({ sizes: '512x512', purpose: 'maskable' }),
  ]));
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', '/icons/icon-192x192.png');
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute('content', 'iKuck');

  await page.waitForFunction(() => 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('main').getByRole('heading', { name: landingHeading, exact: true })).toBeVisible();
  await context.setOffline(false);
});

test('Profile consent authorizes and revokes private recipes without leaking them across accounts', async ({ page }) => {
  test.setTimeout(90_000);
  let currentSession = {
    user: { id: 'browser-user', email: 'browser@example.com', emailVerifiedAt: '2026-09-13T12:00:00.000Z' },
    csrfToken: 'csrf-token',
  };
  const consentByUser = new Map<string, { enabled: boolean; homeProvider: 'openai' | 'gemini' | null }>([
    ['browser-user', { enabled: false, homeProvider: null }],
    ['second-browser-user', { enabled: false, homeProvider: null }],
  ]);
  const recipesByUser = new Map<string, Array<Record<string, unknown>>>([
    ['browser-user', []],
    ['second-browser-user', []],
  ]);
  const consentUpdates: Array<{ userId: string; enabled: boolean; csrfToken: string | undefined }> = [];
  const generationBodies: unknown[] = [];
  const saveBodies: unknown[] = [];

  await page.route('**/v1/auth/session', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        authenticated: true,
        user: currentSession.user,
        csrfToken: currentSession.csrfToken,
        expiresAt: '2026-10-13T12:00:00.000Z',
      }),
    });
  });

  await page.route('**/v1/profile', async (route) => {
    await route.fulfill({ json: { profile: { displayName: null } } });
  });

  await page.route('**/v1/sync', async (route) => {
    await route.fulfill({ status: 200, json: { changes: [], nextCursor: 0 } });
  });

  await page.route('**/v1/ai-recipes**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/v1/ai-recipes/consent' && request.method() === 'GET') {
      const currentConsent = consentByUser.get(currentSession.user.id) ?? { enabled: false, homeProvider: null };
      await route.fulfill({ json: { consent: { enabled: currentConsent.enabled, updatedAt: '2026-09-13T12:00:00.000Z', ...(currentConsent.homeProvider === null ? {} : { homeProvider: currentConsent.homeProvider }) }, selectedProvider: 'openai' } });
      return;
    }
    if (url.pathname === '/v1/ai-recipes/consent' && request.method() === 'PUT') {
      const body = request.postDataJSON() as { enabled: boolean; homeProvider?: 'openai' | 'gemini' };
      expect(request.headers()['x-csrf-token']).toBe(currentSession.csrfToken);
      const currentConsent = { enabled: body.enabled, homeProvider: body.enabled ? body.homeProvider ?? null : null };
      consentByUser.set(currentSession.user.id, currentConsent);
      consentUpdates.push({ userId: currentSession.user.id, enabled: body.enabled, csrfToken: request.headers()['x-csrf-token'] });
      await route.fulfill({ json: { consent: { enabled: currentConsent.enabled, updatedAt: '2026-09-13T12:01:00.000Z', ...(currentConsent.homeProvider === null ? {} : { homeProvider: currentConsent.homeProvider }) }, selectedProvider: 'openai' } });
      return;
    }
    if (url.pathname === '/v1/ai-recipes' && request.method() === 'GET') {
      await route.fulfill({ json: { recipes: recipesByUser.get(currentSession.user.id) ?? [] } });
      return;
    }
    if (url.pathname === '/v1/ai-recipes' && request.method() === 'POST') {
      generationBodies.push(request.postDataJSON());
      const generationNumber = generationBodies.length;
      const recipe = generationNumber === 1 ? {
        id: 'browser-ai-recipe',
        source: 'ai',
        title: 'Ceci croccanti al pomodoro',
        description: 'Una ricetta privata di prova.',
        ingredients: [{ name: 'Ceci', amount: '240 g' }, { name: 'Pomodoro', amount: '200 g' }],
        steps: ['Scola i ceci.', 'Cuoci tutto in padella.'],
        diets: ['vegan'],
        allergens: [],
        createdAt: '2026-09-13T12:02:00.000Z',
        updatedAt: '2026-09-13T12:02:00.000Z',
      } : {
        id: 'browser-ai-recipe-2',
        source: 'ai',
        title: 'Ceci e melanzane speziati',
        description: 'Una seconda idea privata.',
        ingredients: [{ name: 'Ceci', amount: '200 g' }, { name: 'Melanzane', amount: '1' }, { name: 'Cumino', amount: 'q.b.' }],
        steps: ['Taglia le melanzane.', 'Cuoci con ceci e spezie.'],
        diets: ['vegan'],
        allergens: [],
        createdAt: '2026-09-13T12:03:00.000Z',
        updatedAt: '2026-09-13T12:03:00.000Z',
      };
      await route.fulfill({ status: 201, json: { recipe, quota: { allowed: true, used: generationNumber, remaining: 5 - generationNumber } } });
      return;
    }
    if (url.pathname === '/v1/ai-recipes/save' && request.method() === 'POST') {
      const body = request.postDataJSON() as { recipe: Record<string, unknown> };
      saveBodies.push(body);
      (recipesByUser.get(currentSession.user.id) ?? []).unshift(body.recipe);
      await route.fulfill({ json: { recipe: body.recipe } });
      return;
    }
    if (url.pathname === '/v1/ai-recipes/browser-ai-recipe' && request.method() === 'DELETE') {
      const currentRecipes = recipesByUser.get(currentSession.user.id) ?? [];
      recipesByUser.set(currentSession.user.id, currentRecipes.filter((recipe) => recipe.id !== 'browser-ai-recipe'));
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    await route.continue();
  });

  await resetPantry(page);
  await page.getByLabel('Cerca e aggiungi').fill('ceci, pomodoro');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await page.getByText('Preferenze e scadenze', { exact: true }).click();
  await page.getByText('Dettagli lotti', { exact: true }).click();
  await page.getByRole('button', { name: 'Aggiungi lotto' }).first().click();
  await page.getByLabel('Quantità del lotto').fill('500');
  await page.getByLabel('Unità di misura').selectOption('g');
  await page.getByRole('button', { name: 'Salva dettagli' }).click();
  await openPantryInventory(page);

  const pantry = page.getByRole('list', { name: 'La tua dispensa' });
  const lots = page.getByRole('list', { name: 'Lotti di Ceci' });
  const pantryBefore = await pantry.innerText();
  const lotsBefore = await lots.innerText();

  await goToKitchen(page);
  await expect(page.getByRole('heading', { name: kitchenHeading })).toBeVisible();
  const aiPanel = page.getByRole('region', { name: 'Ricette AI private' });
  const manageConsent = aiPanel.getByRole('link', { name: 'Gestisci il consenso AI nel Profilo' });
  await expect(manageConsent).toHaveAttribute('href', '/profile#ai-consent-settings');
  await expect(aiPanel.getByRole('button', { name: 'Genera ricetta AI' })).toHaveCount(0);
  await manageConsent.click();
  await expect(page.getByRole('heading', { name: 'Il tuo profilo' })).toBeVisible();
  const consent = page.getByRole('checkbox', { name: /Acconsento all’invio a OpenAI dei dati necessari per creare ricette AI/i });
  await expect(consent).not.toBeChecked();
  expect(consentUpdates).toHaveLength(0);
  await consent.check();
  await page.getByRole('button', { name: 'Salva consenso AI' }).click();
  await expect(page.getByText('Consenso attivo per OpenAI.')).toBeVisible();
  expect(consentUpdates).toEqual([{ userId: 'browser-user', enabled: true, csrfToken: 'csrf-token' }]);
  await page.getByRole('link', { name: 'Torna a Chef' }).click();
  await goToKitchen(page);
  await expect(page.getByRole('heading', { name: kitchenHeading })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ricette AI private' }).getByRole('button', { name: 'Genera ricetta AI' })).toBeVisible();
  const authorizedAiPanel = page.getByRole('region', { name: 'Ricette AI private' });
  await authorizedAiPanel.getByRole('button', { name: 'Genera ricetta AI' }).click();
  await expect(authorizedAiPanel.getByRole('heading', { name: 'Ceci croccanti al pomodoro' })).toBeVisible();
  expect(generationBodies).toHaveLength(1);
  expect(generationBodies[0]).toMatchObject({ ingredients: ['Ceci', 'Pomodoro'], existingRecipes: [] });

  await expect(authorizedAiPanel.getByText(/non ancora salvata/i)).toBeVisible();
  await authorizedAiPanel.getByRole('button', { name: 'Salva ricetta' }).click();
  await expect(authorizedAiPanel.getByRole('button', { name: 'Salva ricetta' })).toHaveCount(0);
  await expect.poll(() => saveBodies.length).toBe(1);
  expect(saveBodies[0]).toMatchObject({ recipe: { id: 'browser-ai-recipe' } });

  await authorizedAiPanel.getByRole('button', { name: 'Genera ricetta AI' }).click();
  await expect(authorizedAiPanel.getByRole('heading', { name: 'Ceci e melanzane speziati' })).toBeVisible();
  expect(generationBodies).toHaveLength(2);
  expect(generationBodies[1]).toMatchObject({
    existingRecipes: [{ title: 'Ceci croccanti al pomodoro', ingredients: [{ name: 'Ceci', amount: '240 g' }, { name: 'Pomodoro', amount: '200 g' }] }],
  });

  await openPantry(page);
  await page.getByText('Preferenze e scadenze', { exact: true }).click();
  await page.getByText('Dettagli lotti', { exact: true }).click();
  expect(await page.getByRole('list', { name: 'La tua dispensa' }).innerText()).toBe(pantryBefore);
  expect(await page.getByRole('list', { name: 'Lotti di Ceci' }).innerText()).toBe(lotsBefore);

  await goToKitchen(page);
  await page.reload();
  const reloadedAiPanel = page.getByRole('region', { name: 'Ricette AI private' });
  await expect(reloadedAiPanel.getByRole('heading', { name: 'Ceci croccanti al pomodoro' })).toBeVisible();
  await reloadedAiPanel.getByRole('link', { name: 'Gestisci il consenso AI nel Profilo' }).click();
  await expect(page.getByRole('heading', { name: 'Il tuo profilo' })).toBeVisible();
  const revoke = page.getByRole('button', { name: 'Revoca consenso AI globale' });
  await expect(revoke).toBeVisible();
  await revoke.click();
  await expect(page.getByText('Consenso AI revocato. Non invieremo nuovi dati al provider delle ricette.')).toBeVisible();
  expect(consentUpdates).toEqual([
    { userId: 'browser-user', enabled: true, csrfToken: 'csrf-token' },
    { userId: 'browser-user', enabled: false, csrfToken: 'csrf-token' },
  ]);

  currentSession = {
    user: { id: 'second-browser-user', email: 'second@example.com', emailVerifiedAt: '2026-09-13T12:00:00.000Z' },
    csrfToken: 'second-csrf-token',
  };
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Il tuo profilo' })).toBeVisible();
  const secondUserConsent = page.getByRole('checkbox', { name: /Acconsento all’invio a OpenAI dei dati necessari per creare ricette AI/i });
  await expect(secondUserConsent).toBeVisible();
  await expect(secondUserConsent).not.toBeChecked();
  await expect(page.getByRole('button', { name: 'Revoca consenso AI globale' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Torna a Chef' }).click();
  await goToKitchen(page);
  const secondUserPanel = page.getByRole('region', { name: 'Ricette AI private' });
  await expect(secondUserPanel.getByText('Da autorizzare per OpenAI')).toBeVisible();
  await expect(secondUserPanel.getByRole('button', { name: 'Genera ricetta AI' })).toHaveCount(0);
  await expect(secondUserPanel.getByRole('heading', { name: 'Ceci croccanti al pomodoro' })).toHaveCount(0);
  expect(consentUpdates).toHaveLength(2);
});

test('diary saves dinner with portions from confirmation stepper', async ({ page }) => {
  await resetPantry(page);

  await page.getByLabel('Cerca e aggiungi').fill('pasta, tonno, passata');
  await page.getByRole('button', { name: 'Aggiungi ingredienti' }).click();
  await openPantryInventory(page);
  await expect(page.getByText('Pasta', { exact: true })).toBeVisible();
  await goToKitchen(page);
  const searchBtn = page.getByRole('button', { name: 'Trova ricette' });
  await expect(searchBtn).toBeEnabled({ timeout: 10000 });
  await searchBtn.click();
  // Chef flow: first proposal
  await expect(page.getByRole('heading', { name: 'Pasta tonno e pomodoro' })).toBeVisible();
  // Tieni -> conferma
  await page.getByRole('button', { name: 'Tieni' }).click();
  await expect(page.getByRole('heading', { name: 'Conferma cena leggera' })).toBeVisible();
  // Set servings to 3 using the stepper buttons
  const increaseBtn = page.getByRole('button', { name: /Aumenta porzioni/ });
  await expect(increaseBtn).toBeEnabled();
  await increaseBtn.click(); // 2 -> 3
  await page.getByRole('button', { name: 'Conferma' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Cena registrata' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Ricetta aggiunta alla cronologia.' })).toBeVisible();
  // Verify diary entry persisted with correct portions (no /diary route exists)
  await expect.poll(async () => page.evaluate(() => new Promise<boolean>((resolve) => {
    const request = indexedDB.open('ikuck-local-v2');
    request.onerror = () => resolve(false);
    request.onsuccess = () => {
      const database = request.result;
      const cursorRequest = database.transaction('keyValue', 'readonly').objectStore('keyValue').openCursor();
      let found = false;
      cursorRequest.onerror = () => { database.close(); resolve(false); };
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (cursor === null) { database.close(); resolve(found); return; }
        const value = typeof cursor.value === 'string' ? cursor.value : '';
        if (value.includes('Pasta tonno e pomodoro') && value.includes('"servings":3')) found = true;
        cursor.continue();
      };
    };
  }))).toBe(true);
});
