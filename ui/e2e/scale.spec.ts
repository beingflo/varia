import { expect, test, type Page } from '@playwright/test';

// The startup bug only showed with a couple thousand notes: the palette opened before the wasm
// database had started, and stayed empty. These seed a real database and exercise startup, search,
// reload and the multi-tab takeover at that size.

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const press = (page: Page, key: string) => page.keyboard.press(`${MOD}+${key}`);
const editor = (page: Page) => page.getByLabel('note body');
const overlay = (page: Page) => page.locator('section.overlay');
const COUNT = 3000;

async function ready(page: Page) {
  await page.waitForFunction(() => document.documentElement.dataset.db === 'ready', null, { timeout: 30_000 });
}

/** The one-off notes import: one file, one click, no op log. Reload after to refresh every view. */
async function seed(page: Page, count = COUNT) {
  const notes = Array.from({ length: count }, (_, i) => ({
    createdAt: new Date(Date.UTC(2020, 0, 1) + i * 1000).toISOString(),
    modifiedAt: new Date(Date.UTC(2020, 0, 1) + i * 1000).toISOString(),
    body: i === 1234 ? '# a needle\n\nzebra crossing' : `# note ${i}\n\nbody number ${i}`,
  }));
  await page.goto('/');
  await ready(page);
  await page.keyboard.press(`${MOD}+/`);
  await page.getByRole('tab', { name: 'import' }).click();
  await page.getByLabel('import file').setInputFiles({
    name: 'notes.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ count, notes })),
  });
  await page.getByRole('button', { name: `import ${count} notes` }).click();
  await expect(page.getByText(`${count} notes imported`)).toBeVisible({ timeout: 60_000 });
}

test('[SRCH-014] thousands of notes: the palette opens immediately, searches, and survives a reload', async ({ page }) => {
  await seed(page);
  await page.reload();

  // Do not wait for the database: the palette must open and fill in, not come up empty.
  await editor(page).waitFor({ state: 'visible' });
  await press(page, 'k');
  await expect(page.getByLabel('search notes')).toBeVisible();
  await expect(overlay(page).getByText(`note ${COUNT - 1}`)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(`${COUNT - 50} more`)).toBeVisible();

  // The needle is still found among thousands.
  await page.getByLabel('search notes').fill('zebra');
  await expect(overlay(page).getByText('a needle')).toBeVisible({ timeout: 30_000 });
  await expect(overlay(page).getByText(`note ${COUNT - 1}`)).toHaveCount(0);

  // And the whole database is durable: a reload keeps it.
  await page.reload();
  await ready(page);
  await press(page, 'k');
  await expect(overlay(page).getByText(`note ${COUNT - 1}`)).toBeVisible({ timeout: 30_000 });
});

test('[CLNT-001] thousands of notes: a second tab reads, writes, and takes over when the leader closes', async ({ page, context }) => {
  await seed(page);
  await page.reload();
  await ready(page);

  // The second tab is a follower: its reads go through the first tab's connection.
  const second = await context.newPage();
  await second.goto('/');
  await ready(second);
  await press(second, 'k');
  await expect(overlay(second).getByText(`note ${COUNT - 1}`)).toBeVisible({ timeout: 30_000 });
  await second.keyboard.press('Escape');

  // A follower write reaches the leader's database.
  await editor(second).fill('# written by the follower');
  await press(second, 's');
  await expect.poll(() => new URL(second.url()).pathname).toMatch(/^\/note\//);

  // Close the leader; the follower must reclaim the handles, open the database and serve itself.
  await page.close();
  await press(second, 'k');
  await expect(overlay(second).getByText(`note ${COUNT - 1}`)).toBeVisible({ timeout: 30_000 });
  await second.keyboard.press('Escape');

  await editor(second).fill('# written after takeover');
  await press(second, 's');
  await press(second, 'k');
  await expect(overlay(second).getByText('written after takeover')).toBeVisible({ timeout: 30_000 });
});
