import { expect, test } from '@playwright/test';
import { installOfflineBackend } from './helpers/backendMode';

const viewport = { width: 390, height: 844 };

test('scroll resets to top when switching tabs via bottom nav', async ({ context, page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Regression test for mobile scroll reset, excluded from desktop gate.');

  await context.clearCookies();
  await page.setViewportSize(viewport);
  await installOfflineBackend(page);

  const baseURL = testInfo.project.use.baseURL;
  if (typeof baseURL !== 'string') throw new Error('Preview locale obbligatoria per questo test offline');

  // Navigate to Chef page (root) - wait for client-side rendering
  await page.goto('/');
  await expect(page.getByRole('heading', { name: "Oggi lo chef propone" })).toBeVisible({ timeout: 15000 });

  // Click on Dispensa tab - verify scroll resets to top
  await page.getByRole('link', { name: 'Dispensa' }).click();
  await expect(page.getByRole('heading', { name: 'La tua dispensa' })).toBeVisible({ timeout: 15000 });
  await expect(page.evaluate(() => window.scrollY)).resolves.toBe(0);

  // Take "after" screenshot - should be at top on Dispensa
  await page.screenshot({ path: testInfo.outputPath('after-dispensa-top.png'), fullPage: false });

  // Test another tab - Spesa
  await page.getByRole('link', { name: 'Spesa' }).click();
  await expect(page.getByRole('heading', { name: 'Lista della spesa' })).toBeVisible({ timeout: 15000 });
  await expect(page.evaluate(() => window.scrollY)).resolves.toBe(0);

  await page.screenshot({ path: testInfo.outputPath('after-spesa-top.png'), fullPage: false });

  // Test back navigation behavior - should reset to top (consistent with forward nav)
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'La tua dispensa' })).toBeVisible({ timeout: 15000 });
  await expect(page.evaluate(() => window.scrollY)).resolves.toBe(0);

  await page.screenshot({ path: testInfo.outputPath('after-back-navigation.png'), fullPage: false });
});

test.afterEach(async () => {
  // Clean up
});
