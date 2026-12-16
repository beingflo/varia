import { expect, test, type Page } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const press = (page: Page, key: string) => page.keyboard.press(`${MOD}+${key}`);

async function ready(page: Page) {
  await page.waitForFunction(() => document.documentElement.dataset.db === 'ready', null, { timeout: 20_000 });
}

const editor = (page: Page) => page.getByLabel('note body');

async function expectLines(page: Page, lines: string[]) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...document.querySelectorAll('.page:not(.column) .cm-line')]
          .map((line) => line.textContent ?? '')
          .filter((text) => text.length > 0),
      ),
    )
    .toEqual(lines);
}

async function newNote(page: Page, body: string) {
  await press(page, 'e');
  await editor(page).fill(body);
  await press(page, 's');
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\//);
}

test('[CLNT-019] a single-note alias redirects /~wk to /note/<id> and opens that note', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('alias target\n@as[wk]');
  await press(page, 's');
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\//);

  await page.goto('/~wk');
  await ready(page);
  await expectLines(page, ['alias target', '@as[wk]']);
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\//);
});

test('[CLNT-020] several notes sharing an alias open the headerless dashboard', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await newNote(page, 'first note\n@as[team]');
  await newNote(page, 'second note\n@as[team]');

  await page.goto('/~team');
  await ready(page);
  await expect(page.locator('.dashboard .page.column')).toHaveCount(2);
  await expect(page.locator('.dashboard-page header')).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).pathname).toBe('/~team');
  await expect(page.locator('.dashboard .page.column').first()).toContainText('first note');
  await expect(page.locator('.dashboard .page.column').last()).toContainText('second note');
});

test('[CLNT-020] the alias dashboard stacks its columns on a phone', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await newNote(page, 'first note\n@as[team]');
  await newNote(page, 'second note\n@as[team]');

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/~team');
  await ready(page);
  await expect(page.locator('.dashboard .page.column')).toHaveCount(2);
  const boxes = await page.locator('.dashboard .page.column').evaluateAll((els) =>
    els.map((el) => {
      const rect = el.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width };
    }),
  );
  expect(boxes[1].y).toBeGreaterThan(boxes[0].y);
  expect(Math.abs(boxes[1].x - boxes[0].x)).toBeLessThan(2);
  expect(boxes[1].width).toBeGreaterThan(300);
});

test('[SRCH-017] matching named places sit above notes and Enter opens them', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('working notes\n@as[alpha]');
  await press(page, 's');
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\//);

  await press(page, 'k');
  const search = page.getByLabel('search notes');
  await expect(search).toBeVisible();
  await search.fill('al');

  await expect(page.locator('ul.notes li').first()).toContainText('~alpha');
  await expect(page.locator('.row-head').filter({ hasText: 'places' })).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.locator('section.overlay')).toHaveCount(0);
  await expectLines(page, ['working notes', '@as[alpha]']);
});
