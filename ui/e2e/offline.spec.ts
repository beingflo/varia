import { expect, test, type Page } from '@playwright/test';

// Offline is the point of the app: the shell, the database and search must all work with no
// network at all. `context.setOffline(true)` cuts the network the way airplane mode does; the
// service worker is the only thing that can still answer, so these tests install it first.

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const press = (page: Page, key: string) => page.keyboard.press(`${MOD}+${key}`);

const editor = (page: Page) => page.getByLabel('note body');
/** The search overlay, so a match in the editor behind it is not mistaken for a list row. */
const notes = (page: Page) => page.getByLabel('notes');

async function ready(page: Page) {
  await page.waitForFunction(() => document.documentElement.dataset.db === 'ready', null, { timeout: 20_000 });
}

/** The SW registers on `window.load`; offline needs it registered *and* controlling the page. */
async function swReady(page: Page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 20_000 });
}

/** CodeMirror renders lines as blocks: innerText is the document. */
const bodyText = (page: Page) =>
  editor(page).evaluate((el) => (el as HTMLElement).innerText.replace(/\n+$/, ''));

async function writeNote(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.type(text);
  await press(page, 's');
  await expect.poll(() => bodyText(page), { timeout: 5000 }).toContain(text);
  // A draft's URL changes only after saveBody (and its durability barrier) has returned.
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\//);
}

async function openSearch(page: Page) {
  await press(page, 'k');
  await expect(page.getByLabel('search notes')).toBeVisible();
}

test('existing notes are searchable offline after a reload', async ({ page, context }) => {
  await page.goto('/');
  await ready(page);
  await writeNote(page, 'offline alpha');
  await swReady(page);

  await context.setOffline(true);
  await page.reload();
  await ready(page);
  // The opfs VFS needs SharedArrayBuffer, which needs cross-origin isolation: offline must keep it.
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await openSearch(page);
  await expect(notes(page).getByText('offline alpha')).toBeVisible();
});

test('a note opens from its url offline', async ({ page, context }) => {
  await page.goto('/');
  await ready(page);
  await writeNote(page, 'offline url body');
  await expect.poll(() => new URL(page.url()).pathname, { timeout: 5000 }).toMatch(/^\/note\//);
  const url = page.url();
  await swReady(page);

  await context.setOffline(true);
  await page.goto(url);
  await ready(page);
  await expect.poll(() => bodyText(page), { timeout: 5000 }).toContain('offline url body');
});

test('a note written offline survives a reload', async ({ page, context }) => {
  await page.goto('/');
  await ready(page);
  await swReady(page);
  await context.setOffline(true);

  await writeNote(page, 'written offline');
  // No settle delay: the acknowledged save must already be durable.
  await page.reload();
  await ready(page);
  await openSearch(page);
  await expect(notes(page).getByText('written offline')).toBeVisible();
});

test('a cold start offline serves the shell and the notes', async ({ page, context }) => {
  await page.goto('/');
  await ready(page);
  await writeNote(page, 'cold start note');
  await swReady(page);

  await context.setOffline(true);
  const cold = await context.newPage();
  await cold.goto('/');
  await ready(cold);
  await openSearch(cold);
  await expect(notes(cold).getByText('cold start note')).toBeVisible();
  await cold.close();
});

test('the sqlite OPFS proxy worker is cached under its ?vfs query offline', async ({ page, context }) => {
  await page.goto('/');
  await ready(page);
  await swReady(page);
  // The VFS spawns this worker as `<url>?vfs=opfs`; Workbox must ignore that param to match it.
  const proxy = await page.evaluate(async () => {
    for (const name of await caches.keys()) {
      for (const request of await (await caches.open(name)).keys()) {
        const path = new URL(request.url).pathname;
        if (path.includes('sqlite3-opfs-async-proxy')) return path;
      }
    }
    return null;
  });
  expect(proxy).not.toBeNull();

  await context.setOffline(true);
  const status = await page.evaluate(
    async (path) => {
      try {
        return (await fetch(`${path}?vfs=opfs`)).status;
      } catch {
        return 0;
      }
    },
    proxy,
  );
  expect(status).toBe(200);
});

test('the boot mark is gone once the app renders', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await expect(page.locator('#boot')).toBeHidden();
});

test('a database that cannot start says so instead of a blank page', async ({ page }) => {
  await page.route(/\/assets\/worker-.*\.js$/, (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('.boot-error')).toContainText('database unavailable');
});
