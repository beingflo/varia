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

test('[CLNT-009 SRCH-017] ?q= an exact alias opens the place directly without the palette', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await newNote(page, 'quick target\n@as[quick]');

  await page.goto('/?q=quick');
  await ready(page);
  await expect(page.locator('section.overlay')).toHaveCount(0);
  await expectLines(page, ['quick target', '@as[quick]']);
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\//);
  expect(new URL(page.url()).search).toBe('');
});

test('[CLNT-009] a cold ?q= non-match reveals the palette already prefilled, never empty first', async ({ page }) => {
  await page.addInitScript(() => {
    const seen: (string | null)[] = [];
    let done = false;
    const tick = () => {
      const boot = document.getElementById('boot');
      const hidden = !boot || getComputedStyle(boot).display === 'none';
      const input = document.querySelector('input[aria-label="search notes"]') as HTMLInputElement | null;
      if (hidden) seen.push(input?.value ?? null);
      if (!done) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    (window as unknown as { __stopBootWatch: () => void }).__stopBootWatch = () => {
      done = true;
      return undefined as never;
    };
    (window as unknown as { __seenBoot: (string | null)[] }).__seenBoot = seen;
  });

  await page.goto('/?q=coalesce');
  await ready(page);
  await expect(page.getByLabel('search notes')).toHaveValue('coalesce');
  await page.waitForTimeout(80);
  const seen = await page.evaluate(() => {
    (window as unknown as { __stopBootWatch: () => void }).__stopBootWatch();
    return (window as unknown as { __seenBoot: (string | null)[] }).__seenBoot;
  });
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((value) => value === 'coalesce')).toBe(true);
});

test('[CLNT-009] a cold ?q= shared alias keeps boot up until the dashboard is loaded', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await newNote(page, 'first note\n@as[team]');
  await newNote(page, 'second note\n@as[team]');

  await page.addInitScript(() => {
    const seen: { columns: number; plain: number }[] = [];
    let done = false;
    const tick = () => {
      const boot = document.getElementById('boot');
      const hidden = !boot || getComputedStyle(boot).display === 'none';
      if (hidden) {
        seen.push({
          columns: document.querySelectorAll('.dashboard .page.column').length,
          plain: document.querySelectorAll('.page:not(.column)').length,
        });
      }
      if (!done) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    (window as unknown as { __stopBootWatch: () => void }).__stopBootWatch = () => {
      done = true;
    };
    (window as unknown as { __seenBoot: { columns: number; plain: number }[] }).__seenBoot = seen;
  });

  await page.goto('/?q=team');
  await ready(page);
  await expect(page.locator('.dashboard .page.column')).toHaveCount(2);
  await page.waitForTimeout(80);
  const seen = await page.evaluate(() => {
    (window as unknown as { __stopBootWatch: () => void }).__stopBootWatch();
    return (window as unknown as { __seenBoot: { columns: number; plain: number }[] }).__seenBoot;
  });
  expect(seen.length).toBeGreaterThan(0);
  expect(seen.every((frame) => frame.columns === 2 && frame.plain === 0)).toBe(true);
});
