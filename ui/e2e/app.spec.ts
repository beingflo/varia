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

/** A second tab reads the committed row (immediately or after the write broadcast), never the optimistic one. */
async function expectCommittedItem(page: Page, text: string) {
  const other = await page.context().newPage();
  await other.goto(page.url());
  await ready(other);
  await expect(other.getByLabel(text, { exact: true })).toBeVisible();
  await other.close();
}

test('[CLNT-006] keeps the open note in the url across a reload', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  expect(new URL(page.url()).pathname).toBe('/');

  await editor(page).fill('linked note');
  await press(page, 's');
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.fill('survives a reload');
  await add.press('Enter');

  // The id exists once the first write landed, so the url follows a moment later.
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\/[\w-]+$/);

  await expectCommittedItem(page, 'survives a reload');
  await page.reload();
  await ready(page);
  await expectBody(page, 'linked note');
  await expect(page.getByLabel('survives a reload', { exact: true })).toBeVisible();
});
test('[CLNT-015] cmd+option+r opens a random live note', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('# a memory\n\nthe only note');
  await press(page, 's');
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\//);

  // Away from it, on an empty draft: the command must bring the only note back.
  await press(page, 'e');
  await expectBody(page, '');
  await page.keyboard.press(`${MOD}+Alt+r`);
  await expect.poll(() => bodyText(page), { timeout: 5000 }).toContain('the only note');
});

test('[CLNT-009] a ?q= bookmark opens the palette prefilled, focused and filtered', async ({ page }) => {
  await page.goto('/');
  await ready(page);

  // One note to match, written and left on disk before the reload.
  await editor(page).fill('coalesce the retries');
  await press(page, 's');
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\//);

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

test('[CLNT-013] cmd+/ opens help and settings, and cmd+shift+s syncs without opening anything', async ({ page }) => {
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

test('[EXP-001] exports a markdown zip and a restorable account file from the settings tabs', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('# Exported note\n\nthe body');
  await press(page, 's');
  await expect.poll(() => new URL(page.url()).pathname).toMatch(/^\/note\//); // saved before export reads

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

test('[EDIT-007] lands on an empty note and saves it only on command', async ({ page }) => {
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

test('[EDIT-017] does not save while typing', async ({ page }) => {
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

test('[EDIT-016] saves on blur', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('saved by blur');
  await page.locator('.cm-content').last().click({ position: { x: 5, y: 5 } }); // blur the editor
  await openList(page);
  await expect(page.locator('.notes li', { hasText: 'saved by blur' })).toBeVisible();
});

test('[EDIT-013] opens a note above its tag line, so typing cannot eat the tags', async ({ page }) => {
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

test('[EDIT-010] renders a markdown link as its label, reveals source on edit, and opens on modifier-click', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('go to [test](www.test.com) now');
  await press(page, 's');

  await expect(page.locator('.cm-link')).toHaveText('test');
  await expect(page.locator('.cm-line')).toHaveText(['go to test now']);

  await page.evaluate(() => {
    const opened: string[] = [];
    (window as unknown as { __openedLinks: string[] }).__openedLinks = opened;
    window.open = ((url: string) => {
      opened.push(String(url));
      return null;
    }) as typeof window.open;
  });
  await page.locator('.cm-link').click({ modifiers: [MOD] });
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __openedLinks: string[] }).__openedLinks))
    .toEqual(['https://www.test.com']);
  // The modifier click opens without putting the caret in the link, so it stays rendered.
  await expect(page.locator('.cm-line')).toHaveText(['go to test now']);

  // A plain click edits: the caret enters the link and its source reappears.
  await page.locator('.cm-link').click();
  await expect(page.locator('.cm-line')).toHaveText(['go to [test](www.test.com) now']);
  await page.keyboard.press('Home');
  await expect(page.locator('.cm-line')).toHaveText(['go to test now']);

  // The stored body is still the raw Markdown.
  await page.reload();
  await ready(page);
  await expect(page.locator('.cm-line')).toHaveText(['go to test now']);
});

test('[EDIT-019] draws an arrow for a typed ->, but leaves code alone', async ({ page }) => {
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

test('[ITEM-013] a click under the text lands the caret at the end', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('short');
  await page.locator('.cm-content').last().click({ position: { x: 5, y: 5 } }); // blur first
  const box = await page.locator('.editor').boundingBox();
  await page.mouse.click(box!.x + 40, box!.y + box!.height - 30); // empty space under the line
  await page.keyboard.type(' and more');
  await expectBody(page, 'short and more');
});

test('[CLNT-015] starts a new note from anywhere and searches the list', async ({ page }) => {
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

test('[TOUCH-004] deletes the open note', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('doomed');
  await press(page, 's');
  await press(page, 'd');

  await expectBody(page, '');
  await openList(page);
  await expect(page.getByText('nothing yet')).toBeVisible();
});

test('[HIST-001] reads an old version in the pane without writing one', async ({ page }) => {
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

/** Write a note with text, then open its item section. */
async function listWith(page: Page, title: string, items: string[]) {
  await editor(page).fill(title);
  await press(page, 's');
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  for (const text of items) {
    await add.fill(text);
    await add.press('Enter');
    await expect(page.getByLabel(text, { exact: true })).toBeVisible();
  }
  return add;
}

test('[ITEM-009] adds items in creation order, each a note of its own', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const add = await listWith(page, 'work', ['buy milk', 'book dentist']);
  await expect(page.locator('.items li')).toHaveCount(2);
  await expect(add).toHaveValue('');
  // The container is an ordinary note whose first line is its title.
  await expectBody(page, 'work');
});

test('[ITEM-001] fills the page on an empty note and shrinks to content once it has items', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('work');
  await press(page, 's');

  const editorHeight = () =>
    page.evaluate(() => document.querySelector('.editor')!.getBoundingClientRect().height);
  const tall = await editorHeight();
  expect(tall).toBeGreaterThan(300); // an empty note keeps a large click area

  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.fill('milk');
  await add.press('Enter');
  await expect(page.getByLabel('milk', { exact: true })).toBeVisible();

  // With items the editor is content-high, and the first row sits directly under it.
  await expect.poll(editorHeight).toBeLessThan(tall);
  const gap = await page.evaluate(() => {
    const box = document.querySelector('.editor')!.getBoundingClientRect();
    const row = document.querySelector('.items li')!.getBoundingClientRect();
    return row.top - box.bottom;
  });
  expect(gap).toBeLessThan(30);
});

test('[ITEM-019] creates the row in the same frame the add field clears', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('work');
  await press(page, 's');
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.fill('instant');

  // Watch every frame from before Enter: a cleared field with no row yet is the flicker.
  await page.evaluate(() => {
    (window as unknown as { __gap: number }).__gap = 0;
    let frame = 0;
    const tick = () => {
      const input = document.querySelector('.add') as HTMLInputElement;
      const present = [...document.querySelectorAll('.item-text')].some(
        (el) => (el as HTMLInputElement).value === 'instant',
      );
      if (input.value === '' && !present) (window as unknown as { __gap: number }).__gap += 1;
      if (++frame < 40) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  await add.press('Enter');
  await expect(page.getByLabel('instant', { exact: true })).toBeVisible();
  await page.waitForTimeout(700);
  expect(await page.evaluate(() => (window as unknown as { __gap: number }).__gap)).toBe(0);
});

test('[ITEM-020] keeps the add row clear of the bottom edge as the list grows', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('work');
  await press(page, 's');
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');

  // Enough rows to overflow the viewport, each add scrolled into view.
  for (let i = 0; i < 25; i += 1) {
    await add.fill(`item ${i}`);
    await add.press('Enter');
  }
  await expect(add).toBeVisible();

  // The placeholder ends up in view with the 4rem scroll gutter under it, not flush against the edge.
  await expect
    .poll(() =>
      page.evaluate(
        () => window.innerHeight - (document.querySelector('.add') as HTMLElement).getBoundingClientRect().bottom,
      ),
    )
    .toBeGreaterThan(48);
});

test('[ITEM-004] walks the item rows with the arrow keys, editor to items and back', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'work', ['one', 'two', 'three']);

  const one = page.getByLabel('one', { exact: true });
  const two = page.getByLabel('two', { exact: true });
  const three = page.getByLabel('three', { exact: true });
  const add = page.getByLabel('new item');

  // From the editor's last line, down enters the first item.
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('ArrowDown');
  await expect(one).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expect(two).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(three).toBeFocused();
  // Past the last row the caret lands in the add field.
  await page.keyboard.press('ArrowDown');
  await expect(add).toBeFocused();

  // Up from the first row returns to the editor.
  await one.focus();
  await page.keyboard.press('ArrowUp');
  await expect(editor(page)).toBeFocused();
});

test('[ITEM-011] opening a note with items from the list lands in the add row', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'Groceries', ['buy cacao']);

  // Leave for a fresh note, then come back through the list.
  await press(page, 'e');
  await openList(page);
  await page.locator('.notes li').filter({ hasText: 'Groceries', hasNotText: '›' }).click();
  await expect(page.getByLabel('buy cacao', { exact: true })).toBeVisible();
  await expect(page.getByLabel('new item')).toBeFocused();
});

test('[ITEM-010] an empty add row writes nothing', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('work');
  await press(page, 's');
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.fill('   ');
  await add.press('Enter');
  await page.waitForTimeout(300);
  await expect(page.locator('.items li')).toHaveCount(0);
  await expect(add).toBeFocused();
});

test('[ITEM-003] checks an item off and back, with a show-done toggle', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'work', ['buy milk']);

  await page.getByLabel('check item').click();
  await expect(page.getByLabel('buy milk', { exact: true })).toHaveCount(0);

  await page.keyboard.press(`${MOD}+Shift+A`);
  await page.getByLabel('uncheck item').click();
  await expect(page.getByLabel('buy milk', { exact: true })).toBeVisible();
});

test('[ITEM-004] cmd+s in an item row is its Enter: commit and carry on', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'work', ['buy milk']);

  const row = page.getByLabel('buy milk', { exact: true });
  await row.click();
  await row.fill('buy oat milk');
  await page.keyboard.press(`${MOD}+s`);
  await expect(page.getByLabel('new item')).toBeFocused();
  await expect(page.getByLabel('buy oat milk', { exact: true })).toBeVisible();

  // The add row's ⌘S creates the next item too, like its Enter.
  await page.keyboard.type('eggs');
  await page.keyboard.press(`${MOD}+s`);
  await expect(page.getByLabel('eggs', { exact: true })).toBeVisible();
  await expect(page.getByLabel('new item')).toHaveValue('');

  // The optimistic row is not a save acknowledgment: observe the committed row in another tab.
  await expectCommittedItem(page, 'eggs');
  await page.reload();
  await ready(page);
  await expect(page.getByLabel('buy oat milk', { exact: true })).toBeVisible();
  await expect(page.getByLabel('eggs', { exact: true })).toBeVisible();
});

test('[TAG-008] cmd+click on a tag-stream entry opens the parent note in a new tab', async ({ page, context }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('shopping\n\n#work');
  await press(page, 's');
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.fill('fruit');
  await add.press('Enter');
  const noteId = new URL(page.url()).pathname.replace('/note/', '');

  // Open the #work stream from the palette.
  await openList(page);
  await page.getByLabel('search notes').fill('#work');
  await page.getByRole('link', { name: '#work' }).click();
  await expect(page.getByText('fruit')).toBeVisible();

  // Clicking the read-only child still opens its parent, not the item.
  const [popup] = await Promise.all([
    context.waitForEvent('page'),
    page.getByText('fruit').click({ modifiers: ['Control'] }),
  ]);
  await popup.waitForURL(`**/note/${noteId}`);
  expect(new URL(popup.url()).pathname).toBe(`/note/${noteId}`);
  await popup.close();
});

test('[ITEM-016] opens an item as a full note and walks back to its container', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'work', ['buy milk']);

  await page.getByLabel('open item as a note').click();
  await expectBody(page, 'buy milk');
  await expect(page.locator('.container-path')).toContainText('work');

  // A path back to the container, and the container still holds the item.
  await page.locator('.container-path button').click();
  await expectBody(page, 'work');
  await expect(page.getByLabel('buy milk', { exact: true })).toBeVisible();
});

test('[ITEM-016] cmd+click on an item opens it in a new tab', async ({ page, context }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'work', ['buy milk']);
  const row = page.getByLabel('buy milk', { exact: true });
  const itemId = await row.getAttribute('data-item');

  const [popup] = await Promise.all([
    context.waitForEvent('page'),
    row.click({ modifiers: ['Control'] }),
  ]);
  await popup.waitForURL(`**/note/${itemId}`);
  expect(new URL(popup.url()).pathname).toBe(`/note/${itemId}`);
  // The app itself stayed put: the row is still on this page.
  await expect(row).toBeVisible();
  await popup.close();
});

test('[ITEM-005] shows a multi-line item as its first line with a marker', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'work', ['first line']);

  await page.getByLabel('open item as a note').click();
  await editor(page).fill('first line\nsecond line');
  await press(page, 's');
  await page.locator('.container-path button').click();

  await expect(page.getByLabel('first line', { exact: true })).toBeVisible();
  await expect(page.getByText('…')).toBeVisible();
});

test("[ITEM-006] shows a child note's items inline, two levels deep", async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'Groceries', ['fruit']);

  // Open the child as its own note, give it an item, then walk back to the parent.
  await page.getByLabel('open item as a note').click();
  await expectBody(page, 'fruit');
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.fill('apple');
  await add.press('Enter');
  await expect(page.getByLabel('apple', { exact: true })).toBeVisible();

  // The `in Groceries` footer sits at the page bottom, not right under the item list.
  const footer = page.locator('.container-path');
  await expect(footer).toContainText('Groceries');
  const fromBottom = await page.evaluate(() => {
    const rect = document.querySelector('.container-path')!.getBoundingClientRect();
    return window.innerHeight - rect.bottom;
  });
  expect(fromBottom).toBeLessThan(80);

  await page.locator('.container-path button').click();
  await expectBody(page, 'Groceries');

  // The grandchild is rendered inline under its parent, not behind the marker.
  await expect(page.getByLabel('apple', { exact: true })).toBeVisible();
  await expect(page.locator('.items.nested .item-row')).toHaveCount(1);

  // Hover scopes to the row: the grandchild lights its own buttons, not the parent's.
  const grandRow = page.locator('.items.nested .item-row');
  await page.getByLabel('apple', { exact: true }).hover();
  await expect(grandRow.locator('.item-open')).toHaveCSS('opacity', '1');
  await expect(page.locator('.items:not(.nested) > li > .item-row').first().locator('.item-open')).toHaveCSS('opacity', '0');

  // It is an ordinary row: checking it off writes and leaves the default view.
  await grandRow.getByLabel('check item').click();
  await expect(page.getByLabel('apple', { exact: true })).toHaveCount(0);
});

test('[ITEM-003] archives a list, its items inherit done, and the done stream lists them', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'work', ['buy milk']);

  // Typing #done on the container's tag line archives it.
  await editor(page).fill('work\n\n#done');
  await press(page, 's');

  // It and its inherited item leave the default list entirely.
  await openList(page);
  await expect(page.locator('.notes li', { hasText: 'work' })).toHaveCount(0);

  await page.getByLabel('search notes').fill('#done');
  await page.getByRole('link', { name: '#done' }).click();
  await expect(page.getByText('work').first()).toBeVisible();
  await expect(page.getByText('done with container')).toBeVisible();
});

test('[SRCH-005] searches an item and opens its container with the item focused', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await listWith(page, 'Groceries', ['buy cacao']);

  await openList(page);
  await page.getByLabel('search notes').fill('cacao');
  const hit = page.getByText('Groceries › buy cacao');
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page.getByLabel('search notes')).toHaveCount(0);
  await expectBody(page, 'Groceries');
  await expect(page.getByLabel('buy cacao', { exact: true })).toBeFocused();
});

test('[ITEM-007] /todo + Enter removes the line and opens the item section', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('Groceries\n/todo');
  await page.keyboard.press('Control+End');
  await editor(page).press('Enter');

  const add = page.getByLabel('new item');
  await expect(add).toBeVisible();
  await expectBody(page, 'Groceries');
  await add.fill('buy milk');
  await add.press('Enter');
  await expect(page.getByLabel('buy milk', { exact: true })).toBeVisible();
});

test('[ITEM-008] cmd+shift+E on a blank note asks for a first line and writes nothing', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await page.keyboard.press(`${MOD}+Shift+E`);
  await expect(page.getByText('write a first line, then add items')).toBeVisible();
  await expect(page.getByLabel('new item')).toHaveCount(0);
  await openList(page);
  await expect(page.getByText('nothing yet')).toBeVisible();
});
test('[SRCH-011] ctrl+j and ctrl+k move the selection without closing the list', async ({ page }) => {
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

test('[EDIT-016] keeps both notes when a new one is started right after saving', async ({ page }) => {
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

test('[ITEM-001] fits an empty note in the viewport without scrolling', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  const overflow = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  expect(overflow).toBeLessThanOrEqual(0);
  await expect(editor(page)).toBeInViewport();
});

test('[EDIT-006] reveals the opened note already loaded, never the previous one', async ({ page }) => {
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

test('[ITEM-010] an empty add row writes nothing and keeps the caret', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('work');
  await press(page, 's');
  await page.keyboard.press(`${MOD}+Shift+E`);
  const add = page.getByLabel('new item');
  await add.press('Enter');
  await page.waitForTimeout(300);
  await expect(page.locator('.items li')).toHaveCount(0);
  await expect(add).toBeFocused();
});
test('[EDIT-009] continues markdown lists, nests with tab, and steps out one level at a time', async ({ page }) => {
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

test('[EDIT-020] completes tags inline on the metadata line with arrows and Ctrl+J/K', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('first\n\n#work');
  await press(page, 's');
  await press(page, 'e');
  await editor(page).fill('second\n\n#workshop #home');
  await press(page, 's');
  await press(page, 'e');
  await editor(page).fill('third\n\n#wo');

  const tooltip = page.locator('.cm-tooltip-autocomplete');
  const options = tooltip.locator('li');
  const selected = tooltip.locator('li[aria-selected]');
  await expect(options).toHaveText(['#work', '#workshop']);
  await expect(selected).toHaveText('#work');
  // The list must actually be on screen, not just present in the DOM.
  await expect
    .poll(() =>
      tooltip.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= window.innerHeight && r.left >= 0 && r.right <= window.innerWidth;
      }),
    )
    .toBe(true);
  // CodeMirror ignores completion keys for 75ms after a list opens, so a quick Enter stays a newline.
  await page.waitForTimeout(100);

  await page.keyboard.press('Control+j');
  await expect(selected).toHaveText('#workshop');
  await page.keyboard.press('Control+k');
  await expect(selected).toHaveText('#work');
  // Ctrl+K belongs to the completion list while it is open, never the search palette.
  await expect(page.getByLabel('search notes')).toHaveCount(0);
  await page.keyboard.press('ArrowDown');
  await expect(selected).toHaveText('#workshop');
  await page.keyboard.press('Enter');

  await expect(page.locator('.cm-line').last()).toHaveText('#workshop');
  await expect(page.locator('.cm-tooltip-autocomplete')).toHaveCount(0);
});

test('[EDIT-011] checks a markdown task item by clicking its box, wherever the note is scrolled', async ({ page }) => {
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

test('[EDIT-009] continues numbered lists and counts up', async ({ page }) => {
  await page.goto('/');
  await ready(page);
  await editor(page).fill('1. first');
  await editor(page).press('Enter');
  await page.keyboard.type('second');
  await expectBody(page, '1. first\n2. second');
});

test('[EDIT-004] keeps the caret the same height on empty and filled lines', async ({ page }) => {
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

test('[EDIT-005] keeps markdown markers in the text colour', async ({ page }) => {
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

test('[EDIT-001] renders and highlights fenced code blocks, and marks inline code', async ({ page }) => {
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

test('[EDIT-013] opens a long note at the top with the caret at the end', async ({ page }) => {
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

test('[EDIT-002] grows the editor instead of scrolling inside it', async ({ page }) => {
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

test('[ITEM-001] shrinks the editor back down when a new note starts', async ({ page }) => {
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

test('[EDIT-003] centres the writing column on wide windows', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto('/');
  await ready(page);

  const { columnCentre, windowCentre } = await page.evaluate(() => {
    const box = document.querySelector('.editor')!.getBoundingClientRect();
    return { columnCentre: box.x + box.width / 2, windowCentre: window.innerWidth / 2 };
  });
  expect(Math.abs(columnCentre - windowCentre)).toBeLessThan(2);
});

test('[CLNT-004] a second tab sees writes without a reload', async ({ page, context }) => {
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

test('[CLNT-001] another tab takes over the database after the leader closes', async ({ page, context }) => {
  // The first tab owns the database lock; the second forwards its calls to it.
  await page.goto('/');
  await ready(page);
  await editor(page).fill('written through the leader');
  await press(page, 's');

  const second = await context.newPage();
  await second.goto('/');
  await ready(second);
  await openList(second);
  await expect(second.locator('section.overlay').getByText('written through the leader')).toBeVisible();
  await second.keyboard.press('Escape');

  await page.close();

  // A fresh read only resolves once the second tab has reclaimed the handles and serves itself.
  await openList(second);
  await expect(second.locator('section.overlay').getByText('written through the leader')).toBeVisible({ timeout: 15_000 });
  await second.keyboard.press('Escape');

  await editor(second).fill('written after takeover');
  await press(second, 's');
  await openList(second);
  await expect(second.locator('section.overlay').getByText('written after takeover')).toBeVisible({ timeout: 15_000 });
});

test('[DBG-001] debug overlay reads the database and leaves the app untouched', async ({ page }) => {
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
