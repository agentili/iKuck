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
  const previewOrigin = new URL(baseURL).origin;

  // Navigate to Chef page (root) - wait for client-side rendering
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Cucina viva' })).toBeVisible({ timeout: 15000 });

  // Scroll down to simulate user scrolling
  await page.evaluate(() => {
    window.scrollTo(0, 500);
  });
  await expect(page.evaluate(() => window.scrollY)).resolves.toBeGreaterThan(100);

  // Take "before" screenshot - scrolled position on Chef
  await page.screenshot({ path: testInfo.outputPath('before-chef-scrolled.png'), fullPage: false });

  // Click on Dispensa tab
  await page.getByRole('link', { name: 'Dispensa' }).click();
  await expect(page.getByRole('heading', { name: 'La tua dispensa' })).toBeVisible({ timeout: 15000 });

  // Verify scroll is reset to top
  await expect(page.evaluate(() => window.scrollY)).resolves.toBe(0);

  // Take "after" screenshot - should be at top on Dispensa
  await page.screenshot({ path: testInfo.outputPath('after-dispensa-top.png'), fullPage: false });

  // Test another tab - Spesa
  await page.evaluate(() => {
    window.scrollTo(0, 500);
  });
  await expect(page.evaluate(() => window.scrollY)).resolves.toBeGreaterThan(100);

  await page.screenshot({ path: testInfo.outputPath('before-spesa-scrolled.png'), fullPage: false });

  await page.getByRole('link', { name: 'Spesa' }).click();
  await expect(page.getByRole('heading', { name: 'Lista della spesa' })).toBeVisible({ timeout: 15000 });
  await expect(page.evaluate(() => window.scrollY)).resolves.toBe(0);

  await page.screenshot({ path: testInfo.outputPath('after-spesa-top.png'), fullPage: false });

  // Test back navigation behavior
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'La tua dispensa' })).toBeVisible({ timeout: 15000 });
  // Back navigation should also reset scroll (or restore - we document the choice)
  const scrollYAfterBack = await page.evaluate(() => window.scrollY);
  console.log('Scroll Y after back navigation:', scrollYAfterBack);

  await page.screenshot({ path: testInfo.outputPath('after-back-navigation.png'), fullPage: false });
});

test.afterEach(async ({ page }) => {
  // Clean up
});
