import { readFile } from 'node:fs/promises';
import { unzipSync } from 'fflate';
import { expect, test, type Page } from '@playwright/test';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const press = (page: Page, key: string) => page.keyboard.press(`${MOD}+${key}`);

/** Waits until the worker has opened the database, whatever view is mounted. */
async function ready(page: Page) {
  await page.waitForFunction(() => document.documentElement.dataset.db === 'ready', null, { timeout: 20_000 });
}

async function openList(page: Page) {
  await press(page, 'k');
  await expect(page.getByLabel('search notes')).toBeVisible();
}

async function openDebug(page: Page) {
  await page.keyboard.press(`${MOD}+Shift+D`);
  await expect(page.getByText('varia · database')).toBeVisible();
}

const editor = (page: Page) => page.getByLabel('note body');

/** CodeMirror renders lines as blocks: innerText is the document, minus an empty one's placeholder. */
const bodyText = (page: Page) =>
  editor(page).evaluate((el) => {
    if (el.querySelector('.cm-placeholder')) return ''; // a decoration, not text
    return (el as HTMLElement).innerText.replace(/\n+$/, '');
  });

/** The editor is a contenteditable, so "value" assertions poll its text instead. */
const expectBody = (page: Page, value: string) =>
  expect.poll(() => bodyText(page), { timeout: 5000 }).toBe(value);

test('is cross-origin isolated, as the sqlite opfs VFS requires', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await ready(page);
});

test('keeps the open note in the url across a reload', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  expect(new URL(page.url()).pathname).toBe('/');

  await page.keyboard.press(`${MOD}+Shift+E`);
  await page.getByLabel('list title').fill('linked list');
  await press(page, 's');
  const add = page.getByLabel('new item');
  await add.fill('survives a reload');
  await add.press('Enter');

  // The id exists once the first write landed, so the url follows a moment later.
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\/[\w-]+$/);

  // The opfs VFS lands writes asynchronously: a reload too soon after the last write can lose it.
  await page.waitForTimeout(1000);
  await page.reload();
  await ready(page);
  await expect(page.getByLabel('list title')).toHaveValue('linked list');
  await expect(page.getByLabel('survives a reload', { exact: true })).toBeVisible();
});

test('a ?q= bookmark opens the palette prefilled, focused and filtered', async ({ page }) => {
  await page.goto('/');
  await ready(page);

  // One note to match, written and left on disk before the reload.
  await editor(page).fill('coalesce the retries');
  await press(page, 's');
  await page.waitForTimeout(1000); // the opfs VFS lands writes asynchronously

  await page.goto('/?q=coalesce');
  await ready(page);

  const search = page.getByLabel('search notes');
  await expect(search).toBeVisible();
  await expect(search).toHaveValue('coalesce');
  // The note view underneath takes the caret as it loads; the palette must win it back.
  await expect(search).toBeFocused();
  // The caret sits after the prefilled term, so typing refines the search.
  expect(await search.evaluate((el) => (el as HTMLInputElement).selectionStart)).toBe('coalesce'.length);
  await expect(page.locator('section.overlay').getByText('coalesce the retries')).toBeVisible();
  // The query is read once: the url is clean, so a reload does not reopen the palette.
  await expect.poll(() => new URL(page.url()).search).toBe('');
});

test('cmd+/ opens help and settings, and cmd+shift+s syncs without opening anything', async ({ page }) => {
  await page.goto('/');
  await ready(page);

  // Sync is off (no account), so ⌘⇧S must do nothing visible — in particular not open a screen.
  await page.keyboard.press(`${MOD}+Shift+S`);
  await expect(page.getByLabel('note body')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'help' })).toHaveCount(0);

  await page.keyboard.press(`${MOD}+/`);
  await expect(page.getByRole('tab', { name: 'help' })).toBeVisible();
  // The editor's own ⌘/ comment toggle must not fire: the note stays empty (e2e runs on a draft).
  await expectBody(page, '');
  await expect(page.getByText('sync now')).toBeVisible(); // the shortcut list, from BINDINGS

  await page.getByRole('tab', { name: 'sync' }).click();
  await expect(page.getByLabel('account token')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByRole('tab', { name: 'help' })).toHaveCount(0);
});

test('exports a markdown zip and a restorable account file from the settings tabs', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('# Exported note\n\nthe body');
  await press(page, 's');
  await page.waitForTimeout(1000); // the opfs VFS lands writes asynchronously

  await page.keyboard.press(`${MOD}+/`);
  await page.getByRole('tab', { name: 'export' }).click();

  const [zip] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'download markdown zip' }).click(),
  ]);
  expect(zip.suggestedFilename()).toMatch(/^varia-notes-\d{4}-\d{2}-\d{2}\.zip$/);
  const entries = unzipSync(new Uint8Array(await readFile((await zip.path())!)));
  expect(Object.keys(entries)).toContain('exported-note.md');

  const [account] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'download account file' }).click(),
  ]);
  expect(account.suggestedFilename()).toMatch(/^varia-account-\d{4}-\d{2}-\d{2}\.json$/);
  const envelope = JSON.parse(await readFile((await account.path())!, 'utf8'));
  expect(envelope.format).toBe('varia-account');
  expect(envelope.ops.length).toBeGreaterThan(0);

  await page.getByRole('tab', { name: 'import' }).click();
  await expect(page.getByLabel('account export file')).toBeVisible();
  await expect(page.getByLabel('import file')).toBeVisible();
});

test('lands on an empty note and saves it only on command', async ({ page }) => {
  await page.goto('/');
  await ready(page);

  await expectBody(page, '');
  await expect(page).toHaveTitle('varia');

  await editor(page).fill('# Lab notes\nthe retry loop coalesces');
  await press(page, 's');
  // Saving a draft must not clear or deselect what was just written.
  await expectBody(page, '# Lab notes\nthe retry loop coalesces');

  await openList(page);
  await expect(page.locator('.notes li', { hasText: 'Lab notes' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expectBody(page, '# Lab notes\nthe retry loop coalesces');
  await expect(editor(page)).toBeFocused();
});

test('does not save while typing', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('saved once');
  await press(page, 's');

  // Type more, wait past every debounce that used to exist, and read the row count off the
  // overlay's own table list (clicking a table would blur the editor and legitimately save).
  await editor(page).fill('saved once, then typed more');
  await page.waitForTimeout(1500);
  await openDebug(page);
  await expect(page.locator('nav button[aria-label="table version"]')).toContainText('version1');
  await page.keyboard.press('Escape');

  // An explicit save is what writes the newer text.
  await press(page, 's');
  await openDebug(page);
  await expect(page.locator('nav button[aria-label="table version"]')).toContainText('version2');
  await page.keyboard.press('Escape');
  await expectBody(page, 'saved once, then typed more');
});

test('saves on blur', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('saved by blur');
  await page.locator('.cm-content').last().click({ position: { x: 5, y: 5 } }); // blur the editor
  await openList(page);
  await expect(page.locator('.notes li', { hasText: 'saved by blur' })).toBeVisible();
});

test('opens a note above its tag line, so typing cannot eat the tags', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('# Lab notes\n\nthe retry loop\n\n#work');
  await press(page, 's');
  await press(page, 'e');
  await expectBody(page, '');

  await openList(page);
  await page.locator('.notes li').first().click();
  await expect(page.locator('section.overlay')).toHaveCount(0);

  // The typed text joins the last line of text, and the tags are still the last line of all.
  await page.keyboard.type(' and more');
  await expect
    .poll(() =>
      page.evaluate(() =>
        [...document.querySelectorAll('.cm-line')].map((line) => line.textContent ?? '').filter((text) => text.trim()),
      ),
    )
    .toEqual(['# Lab notes', 'the retry loop and more', '#work']);
});

test('draws an arrow for a typed ->, but leaves code alone', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.keyboard.type('the retry loop -> the fix');
  await expectBody(page, 'the retry loop → the fix');

  // Inside a fence the characters are the point, so the arrow stays a dash and a bracket.
  await editor(page).fill('```\ncode\n```');
  await page.locator('.cm-line', { hasText: 'code' }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' -> x');
  await expect
    .poll(() => page.locator('.cm-line', { hasText: 'code' }).textContent())
    .toBe('code -> x');
});

test('a click under the text lands the caret at the end', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('short');
  await page.locator('.cm-content').last().click({ position: { x: 5, y: 5 } }); // blur first
  const box = await page.locator('.editor').boundingBox();
  await page.mouse.click(box!.x + 40, box!.y + box!.height - 30); // empty space under the line
  await page.keyboard.type(' and more');
  await expectBody(page, 'short and more');
});

test('starts a new note from anywhere and searches the list', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('first note');
  await press(page, 's');

  await press(page, 'e');
  await expectBody(page, '');

  await editor(page).fill('second note');
  await press(page, 's');

  await openList(page);
  await page.getByLabel('search notes').fill('second');
  await expect(page.getByText('first note')).toBeHidden();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('search notes')).toHaveCount(0);
  await expectBody(page, 'second note');
});

test('deletes the open note', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('doomed');
  await press(page, 's');
  await press(page, 'd');

  await expectBody(page, '');
  await openList(page);
  await expect(page.getByText('nothing yet')).toBeVisible();
});

test('reads an old version in the pane without writing one', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('first draft');
  await press(page, 's');
  await editor(page).fill('second draft');
  await press(page, 's');

  await page.keyboard.press(`${MOD}+Shift+H`);
  const rows = page.locator('.vrow');
  await expect(rows).toHaveCount(2);
  await rows.last().click();
  await expect(page.locator('.version-body')).toHaveText('first draft');

  // Reading is not a write: the editor still holds the head, and history is still two versions.
  await page.keyboard.press('Escape');
  await expectBody(page, 'second draft');
  await page.keyboard.press(`${MOD}+Shift+H`);
  await expect(page.locator('.vrow')).toHaveCount(2);
  await page.keyboard.press('Escape');
});

test('runs a todo list: add, edit in place, check off with cmd, delete', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.keyboard.press(`${MOD}+Shift+E`);

  const add = page.getByLabel('new item');

  const title = page.getByLabel('list title');
  await expect(title).toBeFocused(); // a new list starts at its title
  await expect(title).toHaveValue('');
  await expect(title).toHaveAttribute('placeholder', 'Untitled list');
  await title.fill('work');
  await press(page, 's');
  await add.focus();

  for (const text of ['buy milk', 'book dentist']) {
    await add.fill(text);
    await add.press('Enter');
    await expect(page.getByLabel(text, { exact: true })).toBeVisible();
  }
  await expect(page.locator('.items li .bullet')).toHaveCount(2);

  // Always editable: click the text, keep typing.
  const milk = page.getByLabel('buy milk', { exact: true });
  await milk.click();
  await milk.evaluate((el) => (el as HTMLInputElement).setSelectionRange(el.value.length, el.value.length));
  await page.keyboard.type(' and eggs');
  await title.click(); // blur saves
  await expect(page.getByLabel('buy milk and eggs', { exact: true })).toBeVisible();

  // A plain click only moves the caret, it does not check the item off.
  await page.getByLabel('buy milk and eggs', { exact: true }).click();
  await expect(page.getByLabel('buy milk and eggs', { exact: true })).toBeVisible();

  // Cmd+click checks it off.
  await page.getByLabel('buy milk and eggs', { exact: true }).click({ modifiers: ['Meta'] });
  await expect(page.getByLabel('buy milk and eggs', { exact: true })).toHaveCount(0);
  await page.keyboard.press(`${MOD}+Shift+A`);
  await expect(page.getByLabel('buy milk and eggs', { exact: true })).toBeVisible();

  // Emptying an item deletes it.
  const dentist = page.getByLabel('book dentist', { exact: true });
  await dentist.fill('');
  await title.click();
  await expect(page.getByLabel('book dentist', { exact: true })).toHaveCount(0);
});

test('nests items with tab, enters at the same level, and steps out when empty', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  for (const text of ['parent', 'child']) {
    await add.fill(text);
    await add.press('Enter');
  }

  const indentOf = (index: number) =>
    page.locator('.items li').nth(index).evaluate((el) => getComputedStyle(el).paddingLeft);

  await page.getByLabel('child', { exact: true }).click();
  await page.keyboard.press('Tab');
  await expect.poll(() => indentOf(1)).toBe('22.4px'); // one level = 1.4rem

  // Enter on the last item hands the caret to the placeholder below it, at the same level: one
  // empty row on screen, not a blank item plus the placeholder.
  await page.keyboard.press('Enter');
  await expect(page.locator('.items li')).toHaveCount(2);
  await expect(add).toBeFocused();
  await expect(page.locator('.item-add')).toHaveCSS('padding-left', '22.4px');

  await add.fill('sibling');
  await add.press('Enter');
  await expect(page.locator('.items li')).toHaveCount(3);
  await expect.poll(() => indentOf(2)).toBe('22.4px');

  // Enter on the empty placeholder steps the pending item out one level.
  await add.press('Enter');
  await expect(page.locator('.item-add')).toHaveCSS('padding-left', '0px');
  await expect(page.locator('.items li')).toHaveCount(3);
});

test('indents the pending item with tab in the add field', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.keyboard.press(`${MOD}+Shift+E`);

  const add = page.getByLabel('new item');
  await add.fill('parent');
  await add.press('Enter');

  await add.fill('child');
  await page.keyboard.press('Shift+Tab'); // out of the field is not possible: tab indents instead
  await page.keyboard.press('Tab');
  await expect(page.locator('.item-add')).toHaveCSS('padding-left', '22.4px');
  await add.press('Enter');

  await expect(page.locator('.items li')).toHaveCount(2);
  await expect(page.locator('.items li').nth(1)).toHaveCSS('padding-left', '22.4px');

  // The level is remembered while the list is open.
  await expect(page.locator('.item-add')).toHaveCSS('padding-left', '22.4px');
  await add.fill('sibling');
  await add.press('Enter');
  await expect(page.locator('.items li').nth(2)).toHaveCSS('padding-left', '22.4px');

  // Enter on the empty placeholder steps the pending item out one level.
  await add.press('Enter');
  await expect(page.locator('.item-add')).toHaveCSS('padding-left', '0px');
  await expect(page.locator('.items li')).toHaveCount(3);
});

test('an abandoned new list is not saved, and cmd+s commits the item being typed', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  // ⌘⇧E then ⌘E: the empty list leaves nothing in the note list.
  await page.keyboard.press(`${MOD}+Shift+E`);
  await expect(page.getByLabel('list title')).toBeFocused(); // a new list starts at its title
  await page.keyboard.press(`${MOD}+E`);
  await press(page, 'k');
  await expect(page.locator('.notes li.muted')).toHaveText('nothing yet'); // no note was written
  await page.keyboard.press('Escape');

  // ⌘S in the add field saves the half-typed item, exactly as Enter would.
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.fill('saved with the keyboard');
  await press(page, 's');
  await expect(page.getByLabel('saved with the keyboard', { exact: true })).toBeVisible();
  await expect(add).toHaveValue('');
  await expect(add).toBeFocused();

  // Enter on the last item leaves the caret in the placeholder: no blank item row appears next to
  // it, so there is never a pair of empty rows.
  const item = page.getByLabel('saved with the keyboard', { exact: true });
  await item.press('Enter');
  await expect(page.locator('.items li')).toHaveCount(1);
  await expect(add).toBeFocused();
  await add.fill('and this one too');
  await add.press('Enter');
  await expect(page.locator('.items li')).toHaveCount(2);
  await expect(page.getByLabel('and this one too', { exact: true })).toBeVisible();
});

// Every keystroke path: the row is written from state, so typing and then doing anything at once
// works. Type-then-Tab used to lose the text, and a fast Enter used to lose the row.
test('keeps text typed at full speed through enter, tab and blur', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.fill('parent');
  await add.press('Enter');
  await add.fill('child');
  await page.keyboard.press('Tab');
  await add.press('Enter');

  // Enter in the middle, then type with no pause at all.
  await page.getByLabel('parent', { exact: true }).click();
  await page.keyboard.press('Enter');
  await page.keyboard.type('typed fast');
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('typed fast', { exact: true })).toBeVisible();
  await expect(page.locator('.items li').nth(2)).toHaveCSS('padding-left', '22.4px');

  // And Enter straight after typing continues the list at that level.
  await page.getByLabel('typed fast', { exact: true }).press('Enter');
  await page.keyboard.type('second fast');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('second fast', { exact: true })).toBeVisible();

  await page.waitForTimeout(400);
  await page.reload();
  await ready(page);
  await expect(page.locator('.items li')).toHaveCount(4);
});

// Backspacing through a list used to leave the caret on the body once the row above was gone.
test('keeps the caret on a row while backspacing a list away', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  for (const text of ['one', 'two', 'three']) {
    await add.fill(text);
    await add.press('Enter');
  }
  const focused = () =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLInputElement | null;
      return `${el?.className ?? 'none'}:${el?.getAttribute('aria-label') ?? ''}`;
    });

  await page.getByLabel('three', { exact: true }).click();
  await page.keyboard.press('End');
  for (let i = 0; i < 9; i += 1) await page.keyboard.press('Backspace'); // empties and drops each row

  // Whatever remains, the caret is on a row or in the field, never on the body.
  await expect.poll(focused).toMatch(/^(item-text|add):/);
  await page.keyboard.type('still typing');
  await expect.poll(focused).toContain('still typing');
});

test('refuses to check off a parent with open nested items', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  for (const text of ['parent', 'child']) {
    await add.fill(text);
    await add.press('Enter');
  }
  await page.getByLabel('child', { exact: true }).click();
  await page.keyboard.press('Tab');

  await page.getByLabel('parent', { exact: true }).click({ modifiers: ['Meta'] });
  await expect(page.locator('.item-warn')).toBeVisible(); // a tilde, briefly
  await expect(page.getByLabel('parent', { exact: true })).toBeVisible();
});

test('ctrl+j and ctrl+k move the selection without closing the list', async ({ page }) => {
  await page.goto('/');
  await ready(page);

  await editor(page).fill('alpha');
  await press(page, 's');
  await press(page, 'e');
  await expectBody(page, ''); // the fresh draft is ready before typing
  await editor(page).fill('beta');
  await press(page, 's');

  await openList(page); // newest first: beta, alpha
  await expect(page.locator('.notes li')).toHaveCount(2);
  await page.keyboard.press('Control+j');
  await expect(page.getByLabel('search notes')).toBeVisible(); // the list stayed open
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('search notes')).toHaveCount(0); // the list closes once loaded
  await expectBody(page, 'alpha');

  await openList(page);
  await expect(page.locator('.notes li')).toHaveCount(2);
  await page.keyboard.press('Control+k');
  await expect(page.getByLabel('search notes')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('search notes')).toHaveCount(0);
  await expectBody(page, 'beta');
});

test('keeps both notes when a new one is started right after saving', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('alpha');
  await press(page, 's');
  await press(page, 'e'); // immediately, without waiting for the save
  await expectBody(page, '');
  await editor(page).fill('beta');
  await press(page, 's');

  await openList(page);
  await expect(page.locator('.notes li', { hasText: 'alpha' })).toBeVisible();
  await expect(page.locator('.notes li', { hasText: 'beta' })).toBeVisible();
});

test('fits an empty note in the viewport without scrolling', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(editor(page)).toBeInViewport();
});

test('reveals the opened note already loaded, never the previous one', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('alpha body');
  await press(page, 's');
  await press(page, 'e');
  await expectBody(page, '');
  await editor(page).fill('beta body');
  await press(page, 's');

  await openList(page);
  await expect(page.locator('.notes li')).toHaveCount(2);

  // Record what is on screen at the first paint after the overlay disappears.
  await page.evaluate(() => {
    const seen: (string | null)[] = [];
    (window as unknown as { __revealed: (string | null)[] }).__revealed = seen;
    const record = () => {
      const field = document.querySelector('.cm-content') as HTMLElement | null;
      seen.push(field?.innerText ?? null);
    };
    const tick = () => {
      if (document.querySelector('section.overlay')) return requestAnimationFrame(tick);
      requestAnimationFrame(record);
    };
    requestAnimationFrame(tick);
  });

  await page.locator('.notes li').nth(1).click(); // the older note: alpha
  await expectBody(page, 'alpha body');
  await expect(page.locator('section.overlay')).toHaveCount(0);

  // The recording happens on the first paint after the overlay is gone.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __revealed: unknown[] }).__revealed.length))
    .toBeGreaterThan(0);
  const [revealed] = await page.evaluate(() => (window as unknown as { __revealed: unknown[] }).__revealed);
  expect(revealed).toBe('alpha body');
});

test('adds an item without the placeholder flashing back first', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.fill('flicker item');

  // Watch every frame from Enter onwards: an empty field with no row is one flicker, a filled
  // field next to an already added row is the other.
  await page.evaluate(() => {
    (window as unknown as { __emptyFrames: number[] }).__emptyFrames = [];
    let frame = 0;
    const tick = () => {
      const input = document.querySelector('.add') as HTMLInputElement;
      const present = [...document.querySelectorAll('.item-text')].some(
        (el) => (el as HTMLInputElement).value === 'flicker item',
      );
      if (frame > 0 && ((input.value === '' && !present) || (input.value !== '' && present))) {
        (window as unknown as { __emptyFrames: number[] }).__emptyFrames.push(frame);
      }
      if (++frame < 60) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  await add.press('Enter');
  await expect(page.getByLabel('flicker item', { exact: true })).toBeVisible();
  await expect(add).toHaveValue('');
  expect(await page.evaluate(() => (window as unknown as { __emptyFrames: number[] }).__emptyFrames)).toEqual([]);
});

test('continues markdown lists, nests with tab, and steps out one level at a time', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('- one');
  await editor(page).press('Enter');
  await page.keyboard.type('two');
  await expectBody(page, '- one\n- two');

  await page.keyboard.press('Tab');
  await expectBody(page, '- one\n  - two');

  // Enter on an empty item steps one level out, keeping it an item.
  await editor(page).press('Enter');
  await expectBody(page, '- one\n  - two\n  - ');
  await editor(page).press('Enter');
  await expectBody(page, '- one\n  - two\n- ');
  await page.keyboard.type('three');
  await expectBody(page, '- one\n  - two\n- three');

  // At the outermost level it leaves the list.
  await editor(page).press('Enter');
  await editor(page).press('Enter');
  await page.keyboard.type('plain');
  await expectBody(page, '- one\n  - two\n- three\nplain');
});

test('checks a markdown task item by clicking its box, wherever the note is scrolled', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  // Long enough that the item is only reachable by scrolling.
  const lines = Array.from({ length: 200 }, (_, i) => (i === 100 ? '- [ ] buy milk' : `line ${i}`));
  await editor(page).fill(lines.join('\n'));

  // Scroll until CodeMirror has rendered the item, then centre it so the click lands inside the
  // window; the box is text, so its rectangle has to be measured from a Range.
  const box = await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 200) {
      window.scrollTo(0, y);
      await new Promise((r) => requestAnimationFrame(r));
      if ([...document.querySelectorAll('.cm-line')].some((l) => l.textContent?.includes('buy milk'))) break;
    }
    const line = [...document.querySelectorAll('.cm-line')].find((l) => l.textContent?.includes('buy milk'))!;
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = (node.textContent ?? '').indexOf('[');
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, Math.min(at + 3, (node.textContent ?? '').length));
      const rect = range.getBoundingClientRect();
      window.scrollBy(0, rect.top - 300);
      return { x: rect.left + rect.width / 2, y: rect.top - (rect.top - 300) };
    }
    return null;
  });
  expect(box).not.toBeNull();

  // A click on the box is a draft's first write: the note gets its id here, and the page must not
  // jump to the top when it does.
  const before = await page.evaluate(() => Math.round(window.scrollY));
  await page.mouse.click(box!.x, box!.y);
  await expect.poll(() => page.evaluate(() => Math.round(window.scrollY))).toBe(before);
  const text = () => page.evaluate(() => [...document.querySelectorAll('.cm-line')].find((l) => l.textContent?.includes('buy milk'))?.textContent);
  await expect.poll(text).toBe('- [x] buy milk');

  // And back: the same click unchecks, still without moving the page.
  await page.mouse.click(box!.x, box!.y);
  await expect.poll(text).toBe('- [ ] buy milk');
  expect(await page.evaluate(() => Math.round(window.scrollY))).toBe(before);
});

test('continues numbered lists and counts up', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('1. first');
  await editor(page).press('Enter');
  await page.keyboard.type('second');
  await expectBody(page, '1. first\n2. second');
});

test('keeps the caret the same height on empty and filled lines', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('text');
  await page.keyboard.press('Control+End');
  const caretHeight = () =>
    page.evaluate(() => Math.round(document.querySelector('.cm-cursor')!.getBoundingClientRect().height));

  const onText = await caretHeight();
  await editor(page).press('Enter');
  await page.waitForTimeout(100);
  expect(await caretHeight()).toBe(onText);
});

test('keeps markdown markers in the text colour', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('# heading\n\n- item');

  const colours = await page.evaluate(() => {
    const spans = [...document.querySelectorAll('.cm-line span')];
    const marker = spans.find((el) => el.textContent === '#');
    const text = spans.find((el) => el.textContent?.includes('heading'));
    return { marker: marker && getComputedStyle(marker).color, text: text && getComputedStyle(text).color };
  });
  expect(colours.marker).toBe(colours.text);
});

test('renders and highlights fenced code blocks, and marks inline code', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('# Title\n\n```js\nconst answer = 42;\n```\n\n```\nplain fence\n```\n\nand `inline` here');

  // The embedded grammar is loaded on demand, so the tokens gain colours a moment after the paste.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const line = [...document.querySelectorAll('.cm-line')].find((el) =>
          el.textContent?.includes('const answer'),
        );
        return new Set([...(line?.querySelectorAll('span') ?? [])].map((el) => getComputedStyle(el).color)).size;
      }),
    )
    .toBeGreaterThan(1);

  const fenced = await page.evaluate(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent?.includes('const answer'));
    const style = line ? getComputedStyle(line) : undefined;
    return {
      monospace: style?.fontFamily.includes('mono') ?? false,
      tinted: (style?.backgroundColor ?? 'rgba(0, 0, 0, 0)') !== 'rgba(0, 0, 0, 0)',
    };
  });
  expect(fenced.monospace).toBe(true);
  expect(fenced.tinted).toBe(true);

  // A block with a language must not be a different size than one without.
  const sizes = await page.evaluate(() => {
    const lineWith = (text: string) =>
      [...document.querySelectorAll('.cm-line')].find((el) => el.textContent?.includes(text));
    const size = (text: string) => {
      const line = lineWith(text);
      return line ? getComputedStyle(line.querySelector('span') ?? line).fontSize : null;
    };
    return { withLanguage: size('const answer'), without: size('plain fence') };
  });
  expect(sizes.withLanguage).toBe(sizes.without);
});

test('opens a long note at the top with the caret at the end', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const long = Array.from({ length: 80 }, (_, i) => `line ${i + 1} of a long note`).join('\n');
  await editor(page).fill(long);
  await press(page, 's');
  await press(page, 'e');
  await expectBody(page, '');

  await openList(page);
  await page.locator('.notes li').first().click();
  await expect(page.locator('section.overlay')).toHaveCount(0);

  const { scrollY, inLastLine } = await page.evaluate(() => {
    const selection = window.getSelection();
    const lines = [...document.querySelectorAll('.cm-line')];
    const anchor = selection?.anchorNode;
    return {
      scrollY: window.scrollY,
      inLastLine: Boolean(anchor && lines[lines.length - 1]?.contains(anchor)),
    };
  });
  expect(scrollY).toBe(0);
  expect(inLastLine).toBe(true); // caret at the end of the note
});

test('grows the editor instead of scrolling inside it', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const long = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a note long enough to overflow`).join('\n');
  await editor(page).fill(long);

  const info = await page.evaluate(() => {
    const el = document.querySelector('.cm-scroller') as HTMLElement;
    return {
      fieldScrolls: el.scrollHeight > el.clientHeight + 2,
      pageScrolls: document.documentElement.scrollHeight > window.innerHeight,
    };
  });
  expect(info.fieldScrolls).toBe(false);
  expect(info.pageScrolls).toBe(true);
});

test('shrinks the editor back down when a new note starts', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const long = Array.from({ length: 60 }, (_, i) => `line ${i + 1} of a note long enough to overflow`).join('\n');
  await editor(page).fill(long);
  await press(page, 's');

  const grown = await page.evaluate(() => Math.round(document.querySelector('.cm-scroller')!.getBoundingClientRect().height));
  expect(grown).toBeGreaterThan(800);

  await press(page, 'e');
  await expectBody(page, '');
  await expect
    .poll(() => page.evaluate(() => Math.round(document.querySelector('.cm-scroller')!.getBoundingClientRect().height)))
    .toBeLessThan(800);
});

test('centres the writing column on wide windows', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/');
  await ready(page);

  const { columnCentre, windowCentre } = await page.evaluate(() => {
    const box = document.querySelector('.editor')!.getBoundingClientRect();
    return { columnCentre: box.x + box.width / 2, windowCentre: window.innerWidth / 2 };
  });
  expect(Math.abs(columnCentre - windowCentre)).toBeLessThan(2);
});

test('a second tab sees writes without a reload', async ({ page, context }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('from tab one');
  await press(page, 's');

  const second = await context.newPage();
  await second.goto('/');
  await ready(second);
  await openList(second);
  await expect(second.getByText('from tab one')).toBeVisible();

  await editor(page).fill('from tab one, edited');
  await press(page, 's');

  await expect(second.getByText('from tab one, edited')).toBeVisible({ timeout: 10_000 });
});

test('debug overlay reads the database and leaves the app untouched', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('a note for the overlay');
  await press(page, 's');

  await openDebug(page);
  await page.getByLabel('table op', { exact: true }).click();
  await expect(page.getByText('note_snapshot').first()).toBeVisible();
  await page.getByLabel('table version').click();
  await expect(page.getByText('a note for the overlay').first()).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.getByText('varia · database')).toHaveCount(0);
  await expectBody(page, 'a note for the overlay');
});
