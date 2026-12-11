// An item's warning and comments, a list's comments, and the item's own
// dialog on a list: making a new item straight onto the list, and changing
// one without going to the Library.

import { test, expect, uid, openList, row, toast, saved } from './helpers.js';

const refSaved = (page, method = 'PATCH') => page.waitForResponse((r) => /\/api\/ref\//.test(r.url()) && r.request().method() === method);
const listSaved = (page) => page.waitForResponse((r) => /\/api\/lists\/\d+$/.test(r.url()) && r.request().method() === 'PATCH');

/** A library item of its own for a test, put on a list by the API. */
async function itemOn(page, pack, list, data, entry = {}) {
  const item = await pack.createRef('items', { item_category_id: pack.ref.item_categories.find((c) => c.name === 'Electronics').id, ...data });
  const res = await page.request.post(`/api/lists/${list.id}/contents`, { data: { item_id: item.id, container_id: null, quantity: 1, ...entry } });
  expect(res.status(), await res.text()).toBe(201);
  return item;
}

test('a new item made from a list takes the entry’s fields and goes straight onto the list', async ({ page, pack }) => {
  const list = await pack.list('New', [['Car', null]]);
  const name = `Lighter ${uid()}`;
  await openList(page, list);
  // Inside the car, with a quantity already typed in the add row.
  await row(page, 'Car').locator('button.add-inside').click();
  const draft = page.locator('.pack .row.entry.new');
  await draft.locator('.qty-input').fill('2');
  await draft.locator('.combo input').click();
  await page.keyboard.type(name);
  await page.locator('.combo-opt.create').click();
  const dialog = page.locator('.modal.new-item');
  await expect(dialog.locator('#new-item-name')).toHaveValue(name);
  // Nothing is guessed: no category, stored nowhere.
  await expect(dialog.locator('select').first().locator('option:checked')).toHaveText('Category…');
  await expect(dialog.locator('.places-btn')).toHaveText('Nowhere');
  // The entry's fields start as the add row had them, and say where the entry goes.
  await expect(dialog.locator('.new-item-entry-head')).toContainText('in Car');
  await expect(dialog.locator('#new-item-qty')).toHaveValue('2');
  await expect(dialog.locator('#new-item-status option:checked')).toHaveText('In Storage Location');
  await expect(dialog.locator('button.primary')).toHaveText('Create and add to the list');
  // A quantity that is not one is refused before anything is made.
  await dialog.locator('select').first().selectOption({ label: 'Camp' });
  await dialog.locator('#new-item-qty').fill('none');
  await dialog.locator('button.primary').click();
  await expect(toast(page)).toContainText('Quantity must be a whole number');
  expect((await (await page.request.get('/api/ref/items')).json()).some((i) => i.name === name)).toBe(false);
  await dialog.locator('#new-item-qty').fill('3');
  await dialog.locator('#new-item-unit').fill('boxes');
  await dialog.locator('#new-item-status').selectOption({ label: 'Packed' });
  await dialog.locator('#new-item-notes').fill('Windproof');
  await dialog.locator('#new-item-warnings').fill('Prohibited in checked baggage');
  await dialog.locator('#new-item-comments').fill('The blue one.\nRefill before a trip.');
  const done = saved(page, 'POST');
  await dialog.locator('button.primary').click();
  await done;
  await expect(dialog).toHaveCount(0);
  const item = await pack.track('items', name);
  expect(item).toMatchObject({ warnings: 'Prohibited in checked baggage', comments: 'The blue one.\nRefill before a trip.', stored_in: [] });
  // On the list at once, where the add row was, with what the dialog asked for.
  await expect(row(page, name)).toBeVisible();
  expect((await pack.fetch(list.id)).entry(name)).toMatchObject({ container: 'Car', quantity: 3, unit: 'boxes', notes: 'Windproof', status: 'Packed' });
  await expect(row(page, name)).toHaveClass(/has-warning/);
  // The add row is still open for the next item, empty (the quantity it had went with this one), with the cursor in it.
  await expect(draft).toHaveCount(1);
  await expect(draft.locator('.combo input')).toHaveValue('');
  await expect(draft.locator('.qty-input')).toHaveValue('1');
  await expect(draft.locator('.combo input')).toBeFocused();
  // The next new item starts with no category either.
  await page.keyboard.type(`Flint ${uid()}`);
  await page.locator('.combo-opt.create').click();
  await expect(dialog.locator('select').first().locator('option:checked')).toHaveText('Category…');
  await expect(dialog.locator('.places-btn')).toHaveText('Nowhere');
  await dialog.locator('button', { hasText: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
});

test('an item with a warning is red on a list, and its signs show the warning and the comments', async ({ page, pack }) => {
  const list = await pack.list('Warn', [['Socks', null]]);
  const item = await itemOn(page, pack, list, { name: `Gas Canister ${uid()}`, warnings: 'Prohibited in carry-on baggage', comments: 'Half full.\nThe spare is in the garage.' });
  await openList(page, list);
  const r = row(page, item.name);
  await expect(r).toHaveClass(/has-warning/);
  const [red, plain] = await Promise.all([r, row(page, 'Socks')].map((x) => x.locator('.item-name').evaluate((e) => getComputedStyle(e).color)));
  const rgb = (c) => c.match(/\d+/g).map(Number);
  expect(rgb(red)[0]).toBeGreaterThan(200);
  expect(rgb(red)[1]).toBeLessThan(100);
  expect(red).not.toBe(plain);
  // Pointing at the sign says the warning; so does clicking it (for a phone).
  const sign = r.locator('.item-mark.warning');
  await expect(sign).toHaveAttribute('title', 'Warning: Prohibited in carry-on baggage');
  await sign.click();
  await expect(page.locator('.popover .item-mark-text.warning')).toContainText('Prohibited in carry-on baggage');
  await page.keyboard.press('Escape');
  await expect(page.locator('.popover')).toHaveCount(0);
  await r.locator('.item-mark.comments').click();
  await expect(page.locator('.popover .item-mark-text.comments p')).toHaveText('Half full.\nThe spare is in the garage.');
  await page.keyboard.press('Escape');
  // An item with neither has no sign and is not red.
  await expect(row(page, 'Socks')).not.toHaveClass(/has-warning/);
  await expect(row(page, 'Socks').locator('.item-mark')).toHaveCount(0);
});

test('an item is changed from its row on a list, without the Library', async ({ page, pack }) => {
  const list = await pack.list('Edit', [['Car', null]]);
  const item = await itemOn(page, pack, list, { name: `Torch ${uid()}` });
  const renamed = `Head Torch ${uid()}`;
  await openList(page, list);
  await row(page, item.name).click();
  await row(page, item.name).locator('button.edit-item').click();
  const dialog = page.locator('.modal.edit-item');
  await expect(dialog.locator('#edit-item-name')).toHaveValue(item.name);
  await expect(dialog.locator('select').first().locator('option:checked')).toHaveText('Electronics');
  await expect(dialog.locator('.places-btn')).toHaveText('Nowhere');
  // A name another item has is refused, and the dialog stays.
  await dialog.locator('#edit-item-name').fill('Socks');
  await dialog.locator('button.primary').click();
  await expect(toast(page)).toContainText('already');
  await expect(dialog).toBeVisible();
  await dialog.locator('#edit-item-name').fill(renamed);
  await dialog.locator('select').first().selectOption({ label: 'Camp' });
  await dialog.locator('.places-btn').click();
  await page.locator('.popover .multi-opt', { has: page.locator('span:text-is("Hall Closet")') }).locator('input').click();
  await page.keyboard.press('Escape');
  await dialog.locator('#edit-item-warnings').fill('Take the batteries out');
  await dialog.locator('#edit-item-comments').fill('Three AAA.');
  const done = refSaved(page);
  await dialog.locator('button.primary').click();
  await done;
  await expect(dialog).toHaveCount(0);
  // The row shows the item as it is now.
  const r = row(page, renamed);
  await expect(r).toBeVisible();
  await expect(r).toHaveClass(/has-warning/);
  await expect(r.locator('.category')).toHaveText('Camp');
  await expect(r.locator('.location')).toHaveText('Hall Closet');
  await expect(r.locator('.item-mark.comments')).toHaveAttribute('title', 'Comments: Three AAA.');
  const fresh = (await (await page.request.get('/api/ref/items')).json()).find((i) => i.id === item.id);
  expect(fresh).toMatchObject({ name: renamed, warnings: 'Take the batteries out', comments: 'Three AAA.', stored_in: [pack.itemId('Hall Closet')] });
  // Cleared again: the warning goes, and the red with it. Nothing else is sent.
  await r.locator('button.edit-item').click();
  await dialog.locator('#edit-item-warnings').fill('');
  const cleared = refSaved(page);
  await dialog.locator('#edit-item-warnings').press('Enter');
  expect((await cleared).request().postDataJSON()).toEqual({ warnings: null });
  await expect(dialog).toHaveCount(0);
  await expect(row(page, renamed)).not.toHaveClass(/has-warning/);
});

test('a list’s comments are written in a panel beside it and saved as they are typed', async ({ page, pack }) => {
  const list = await pack.list('Notes', [['Car', null], ['Socks', 'Car']]);
  await openList(page, list);
  const side = page.locator('.list-side');
  const toggle = page.locator('#btn-list-comments');
  const box = page.locator('#list-comments');
  // A list without comments: the panel is closed, a strip beside the list.
  await expect(side).not.toHaveClass(/open/);
  await expect(box).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveText('Comments');
  await expect(page.locator('.print-title')).not.toContainText('null');
  await expect(page.locator('.print-comments')).toHaveCount(0);
  const closed = (await side.boundingBox()).width;
  expect(closed).toBeLessThan(50);
  await toggle.click();
  await expect(side).toHaveClass(/open/);
  await expect(box).toBeFocused();
  expect((await side.boundingBox()).width).toBeGreaterThan(200);
  // The list is still beside it, and nothing runs off the side.
  const [l, s] = [await page.locator('.list-view').boundingBox(), await side.boundingBox()];
  expect(l.x + l.width).toBeLessThanOrEqual(s.x);
  const done = listSaved(page);
  await page.keyboard.type('Ferry at 9.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Tickets are in the glovebox.');
  expect((await done).request().postDataJSON()).toEqual({ comments: 'Ferry at 9.\nTickets are in the glovebox.' });
  await expect(page.locator('.list-side-state')).toHaveText('Saved');
  expect((await pack.fetch(list.id)).comments).toBe('Ferry at 9.\nTickets are in the glovebox.');
  // The keys still belong to the box while it is typed in (S is a status shortcut on the list).
  expect((await pack.fetch(list.id)).entry('Socks').status).toBe('In Storage Location');
  // Closed, the button says there is something to read; the choice is kept over a reload.
  await toggle.click();
  await expect(box).toBeHidden();
  await expect(toggle.locator('.list-side-dot')).toBeVisible();
  await page.reload();
  await expect(row(page, 'Car')).toBeVisible();
  await expect(page.locator('.list-side')).not.toHaveClass(/open/);
  await expect(page.locator('#btn-list-comments .list-side-dot')).toBeVisible();
  await page.locator('#btn-list-comments').click();
  await expect(page.locator('#list-comments')).toHaveValue('Ferry at 9.\nTickets are in the glovebox.');
  // Emptied, the comments are gone from the list.
  const gone = listSaved(page);
  await page.locator('#list-comments').fill('');
  expect((await gone).request().postDataJSON()).toEqual({ comments: null });
  expect((await pack.fetch(list.id)).comments).toBeNull();
  // On paper the comments are under the list's name, not in a panel.
  await page.locator('#list-comments').fill('Leave by 8.');
  await listSaved(page);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.list-side')).toBeHidden();
  await expect(page.locator('.print-comments')).toHaveText('Leave by 8.');
});

test('a list that has comments opens with them showing; one on a phone keeps them behind its button', async ({ page, pack }) => {
  const list = await pack.list('Has', [['Car', null]]);
  await page.request.patch(`/api/lists/${list.id}`, { data: { comments: 'Gate code 4411.' } });
  await openList(page, list);
  await expect(page.locator('.list-side')).toHaveClass(/open/);
  await expect(page.locator('#list-comments')).toHaveValue('Gate code 4411.');
  await page.setViewportSize({ width: 400, height: 800 });
  await page.reload();
  await expect(row(page, 'Car')).toBeVisible();
  await expect(page.locator('.list-side')).not.toHaveClass(/open/);
  await expect(page.locator('#btn-list-comments .list-side-dot')).toBeVisible();
  // There the panel is across the top of the list, not beside it.
  await page.locator('#btn-list-comments').click();
  const [l, s] = [await page.locator('.list-view').boundingBox(), await page.locator('.list-side').boundingBox()];
  expect(s.y + s.height).toBeLessThanOrEqual(l.y);
  expect(await page.evaluate(() => { const m = document.querySelector('main'); return m.scrollWidth - m.clientWidth; })).toBeLessThanOrEqual(0);
});

test('a container and its compartments have the same button to add an item', async ({ page, pack }) => {
  const list = await pack.list('Plus', [['Daypack', null]]);
  await openList(page, list);
  const onBox = row(page, 'Daypack').locator('button.add-here');
  const onComp = page.locator('.pk-comp[data-name="Main"] > .pk-comp-head button.add-here');
  await expect(onBox).toBeVisible();
  await expect(onComp).toBeVisible();
  const look = (b) => b.evaluate((e) => {
    const s = getComputedStyle(e), r = e.getBoundingClientRect(), i = e.querySelector('svg').getBoundingClientRect();
    return { w: r.width, h: r.height, icon: e.querySelector('svg').innerHTML, iw: i.width, opacity: s.opacity, color: s.color, visibility: s.visibility };
  });
  // Neither is pointed at: the same size, the same sign, as faint as each other.
  await page.mouse.move(0, 0);
  await page.locator('.topbar').click({ position: { x: 5, y: 5 } });
  expect(await look(onBox)).toEqual(await look(onComp));
  // Each is the last thing on its heading.
  const [b, c] = [await onBox.boundingBox(), await onComp.boundingBox()];
  const head = await row(page, 'Daypack').boundingBox();
  expect(head.x + head.width - (b.x + b.width)).toBeLessThan(12);
  const compHead = await page.locator('.pk-comp[data-name="Main"] > .pk-comp-head').boundingBox();
  expect(compHead.x + compHead.width - (c.x + c.width)).toBeLessThan(12);
  // And each adds to its own place.
  await onBox.click();
  await expect(page.locator('.pack .row.entry.new')).toHaveCount(1);
  await expect(page.locator('.pk-comp .row.entry.new')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await onComp.click();
  await expect(page.locator('.pk-comp[data-name="Main"] .row.entry.new')).toHaveCount(1);
});
