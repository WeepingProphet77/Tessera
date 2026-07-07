import { test, expect } from '@playwright/test';

/**
 * General-member flows (spec §8): add a load of each kind, move a support,
 * add an interior support, create a custom combination, and open the diagram
 * inspector and scrub its position slider. All closed-form TS paths — no WASM.
 */
test.beforeEach(async ({ page }) => {
  await page.goto('/Tessera/');
});

test('adds a load of each kind to the loads table', async ({ page }) => {
  // Two seeded rows (SDL + Live) with case selects.
  await expect(page.getByLabel('Load case')).toHaveCount(2);
  await page.getByRole('button', { name: 'Uniform', exact: false }).click();
  await page.getByRole('button', { name: 'Tapered' }).click();
  await page.getByRole('button', { name: 'Point' }).click();
  await page.getByRole('button', { name: 'Moment', exact: true }).click();
  await expect(page.getByLabel('Load case')).toHaveCount(6);
  // Kind-specific magnitude fields appear.
  await expect(page.getByLabel('w₁')).toBeVisible();
  await expect(page.getByLabel('P', { exact: true })).toBeVisible();
  await expect(page.getByLabel('M', { exact: true })).toBeVisible();
  // Results stay live (no crash on recompute).
  await expect(page.getByText('Flexure — power formula')).toBeVisible();
});

test('moves a support inward (overhang) and adds an interior support', async ({ page }) => {
  // Move the right support from 30 ft to 24 ft → 6 ft overhang.
  const rightPos = page.getByLabel('Support 2 position');
  await rightPos.fill('24');
  await expect(rightPos).toHaveValue('24');
  await expect(page.getByText('Flexure — power formula')).toBeVisible();
  // Add an interior support (continuous beam) via the preset.
  await page.getByRole('button', { name: 'Interior support' }).click();
  await expect(page.getByLabel(/Support \d position/)).toHaveCount(3);
  await expect(page.getByText('Flexure — power formula')).toBeVisible();
});

test('an unstable support set shows the inline stability error', async ({ page }) => {
  // Remove the second (roller) support → rigid-body rotation.
  await page.getByRole('button', { name: 'Remove support 2' }).click();
  await expect(page.getByText(/Unstable member/i)).toBeVisible();
});

test('creates a custom combination with a live factor-string preview', async ({ page }) => {
  await page.getByRole('button', { name: 'Add custom combination' }).click();
  // The new combo expands with editable factors; set the D factor to 1.5.
  const dFactor = page.getByLabel('Factor on D', { exact: true });
  await dFactor.fill('1.5');
  await expect(page.getByText(/= 1\.5D/, { exact: false }).first()).toBeVisible();
  // It appears in the diagram combination selector.
  const selector = page.locator('#diagram-combo');
  await expect(selector.locator('option', { hasText: 'Custom 1' })).toHaveCount(1);
});

test('opens the diagram inspector and scrubs the position slider', async ({ page }) => {
  await page.getByRole('button', { name: 'Inspect Moment M diagram' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Moment M').first()).toBeVisible();
  const slider = dialog.getByLabel('Station along the span');
  // Scrub to the left quarter point and check the station readout follows.
  await slider.fill('0.25');
  await expect(dialog.getByText('7.50 ft')).toBeVisible();
  // Envelope mode: the combination selector inside the modal.
  await dialog.locator('#inspector-combo').selectOption('envelope');
  await expect(dialog.getByText('Governs M here')).toBeVisible();
  // Escape closes (hand-rolled dialog behavior).
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
});
