// Where things are stored (static/js/places.js, pages/library.js; the
// server's internal/store/storage.go): the places are container items, an
// item can be stored in several of them or in none, a place can be stored in
// another, and a list shows each entry's places.
import { test, expect, uid, openList, row, rowNames, listMenu, saved, toast } from './helpers.js';

const refRow = (page, name) => page.locator(`.ref-table .row[data-name="${name}"]`);
const places = (rowLocator) => rowLocator.locator('[data-col="places"] .places-btn');
const refSaved = (page, method = 'PATCH') => page.waitForResponse((r) => r.url().includes('/api/ref/') && r.request().method() === method);
const option = (page, name) => page.locator('.popover .multi-opt', { has: page.locator(`span:text-is("${name}")`) });
/** Tick or untick the places named in an open "Stored in" list, then close it. */
async function pick(page, button, names) {
  await button.click();
  for (const name of names) await option(page, name).locator('input').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.popover')).toHaveCount(0);
}

test('an item is stored in several places, a place in another, and never in a circle', async ({ page, pack }) => {
  const camp = pack.ref.item_categories.find((c) => c.name === 'Camp').id;
  const attic = await pack.createRef('items', { name: `Attic ${uid()}`, item_category_id: camp, is_container: true });
  const trunk = await pack.createRef('items', { name: `Trunk ${uid()}`, item_category_id: camp, is_container: true, stored_in: [attic.id] });
  const kite = await pack.createRef('items', { name: `Kite ${uid()}`, item_category_id: camp });
  await page.goto('/#/library');
  await page.locator('.filter-box').fill(kite.name);
  await expect(places(refRow(page, kite.name))).toHaveText('Nowhere');

  // Two places at once: they are saved when the list closes, and shown by name.
  let done = refSaved(page);
  await pick(page, places(refRow(page, kite.name)), [trunk.name, 'Garage Shelf A']);
  await done;
  await expect(places(refRow(page, kite.name))).toHaveText(`Garage Shelf A, ${trunk.name}`);
  let now = (await (await page.request.get('/api/ref/items')).json()).find((i) => i.id === kite.id);
  expect(now.stored_in.sort()).toEqual([pack.itemId('Garage Shelf A'), trunk.id].sort());
  // Only containers are offered, and each with where it is kept itself.
  await places(refRow(page, kite.name)).click();
  await expect(option(page, 'Hall Closet')).toBeVisible();
  await expect(option(page, 'Socks')).toHaveCount(0);
  await expect(option(page, trunk.name)).toContainText(`in ${attic.name}`);
  await page.keyboard.press('Escape');

  // The attic cannot be put in the trunk (the trunk is in the attic): neither itself nor the trunk is offered for it.
  await page.locator('.filter-box').fill(attic.name);
  await places(refRow(page, attic.name)).click();
  await expect(option(page, 'Hall Closet')).toBeVisible();
  await expect(option(page, trunk.name)).toHaveCount(0);
  await expect(option(page, attic.name)).toHaveCount(0);
  await page.keyboard.press('Escape');
  // (Asked all the same, the server refuses, and says why.)
  const refused = await page.request.patch(`/api/ref/items/${attic.id}`, { data: { stored_in: [trunk.id] } });
  expect(refused.status()).toBe(400);
  expect((await refused.json()).error).toContain('cannot be stored in');

  // A place with things stored in it stays a container, and cannot be deleted; it counts what is stored there.
  await page.locator('.filter-box').fill(trunk.name);
  await expect(refRow(page, trunk.name).locator('[data-col="stored_count"]')).toHaveText('1 item');
  await refRow(page, trunk.name).locator('[data-col="is_container"] input').uncheck();
  await expect(toast(page)).toContainText('store them somewhere else first, before it can stop being a container');
  await expect(refRow(page, trunk.name).locator('[data-col="is_container"] input')).toBeChecked();
  page.once('dialog', (d) => d.accept());
  await refRow(page, trunk.name).locator('button.delete').click();
  await expect(toast(page)).toContainText(`1 item is stored in this item ("${kite.name}"): store them somewhere else first, before it can be deleted`);
  await expect(refRow(page, trunk.name)).toBeVisible();
  // Taken out of it, the trunk can go; an item that goes is taken out of its places.
  done = refSaved(page, 'DELETE');
  page.once('dialog', (d) => d.accept());
  await page.locator('.filter-box').fill(kite.name);
  await refRow(page, kite.name).locator('button.delete').click();
  await done;
  done = refSaved(page, 'DELETE');
  page.once('dialog', (d) => d.accept());
  await page.locator('.filter-box').fill(trunk.name);
  await refRow(page, trunk.name).locator('button.delete').click();
  await done;
  now = (await (await page.request.get('/api/ref/items')).json()).find((i) => i.id === attic.id);
  expect(now.stored_count).toBe(0);
});

test('a list shows every place an entry is stored in, filters and sorts by them', async ({ page, pack }) => {
  const list = await pack.list('Places', [['Car', null], ['Headlamp', 'Car'], ['Sunscreen', 'Car'], ['Socks', 'Car'], ['Comb', null]]);
  await openList(page, list);
  await expect(row(page, 'Headlamp').locator('.location')).toHaveText('Bottom Desk Drawer, Camp Bin');
  await expect(row(page, 'Sunscreen').locator('.location')).toHaveText('Bathroom Cabinet, Hygiene Kit');
  await expect(row(page, 'Socks').locator('.location')).toHaveText('Bedroom Dresser');
  await expect(row(page, 'Car').locator('.location')).toHaveText('Driveway');
  // The filter finds an entry by any of its places.
  await page.locator('.filter-box').fill('camp bin');
  expect(await rowNames(page)).toEqual(['Car', 'Headlamp']);
  await expect(row(page, 'Headlamp')).not.toHaveClass(/dim/);
  await page.locator('.filter-box').fill('hygiene kit');
  expect(await rowNames(page)).toEqual(['Car', 'Sunscreen']);
  await page.locator('.filter-box').fill('');
  // Sorted by where things are stored: by the first place's name.
  await page.locator('#btn-sort').click();
  await page.locator('.sort-add').selectOption({ label: 'Stored in' });
  await page.keyboard.press('Escape');
  expect(await rowNames(page)).toEqual(['Car', 'Sunscreen', 'Socks', 'Headlamp', 'Comb']);
  // A new item made on the way is stored in the places picked in its dialog (none to begin with).
  const name = `Kite ${uid()}`;
  await page.locator('#btn-add-item').click();
  await page.keyboard.type(name);
  await page.locator('.combo-opt.create').click();
  const dialog = page.locator('.modal.new-item');
  await expect(dialog.locator('.places-btn')).toHaveText('Nowhere');
  await dialog.locator('select').first().selectOption({ label: 'Camp' });
  await dialog.locator('.places-btn').click();
  await option(page, 'Hall Closet').locator('input').click();
  await option(page, 'Car').locator('input').click();
  await page.keyboard.press('Escape');
  await expect(dialog.locator('.places-btn')).toHaveText('Car, Hall Closet');
  const done = saved(page, 'POST');
  await dialog.locator('button.primary').click();
  await done;
  await expect(dialog).toHaveCount(0);
  const item = await pack.track('items', name);
  expect(item.stored_in.sort()).toEqual([pack.itemId('Car'), pack.itemId('Hall Closet')].sort());
  await expect(row(page, name).locator('.location')).toHaveText('Car, Hall Closet');
});

test('resting the pointer on an entry shows where its item is stored', async ({ page, pack }) => {
  const list = await pack.list('Places', [['Car', null], ['Headlamp', 'Car'], ['Socks', 'Car']]);
  const name = `Kite ${uid()}`;
  const kite = await pack.createRef('items', { name, item_category_id: pack.ref.item_categories[0].id, is_container: false, warnings: 'Not near power lines' });
  expect((await page.request.post(`/api/lists/${list.id}/contents`, { data: { item_id: kite.id } })).status()).toBe(201);
  await openList(page, list);
  const tip = page.locator('.pk-tip');
  await expect(tip).toHaveCount(0);
  // Every place, each on a line of its own. (The name is on the row in full, so it is not said again.)
  await row(page, 'Headlamp').locator('.item-name').hover();
  await expect(tip).toBeVisible();
  await expect(tip.locator('.pk-tip-head')).toHaveText('Stored in');
  await expect(tip.locator('.pk-tip-name')).toHaveCount(0);
  expect(await tip.locator('.pk-tip-places li').allTextContents()).toEqual(['Bottom Desk Drawer', 'Camp Bin']);
  // It is under the row, clear of it, beside the pointer, and inside the window.
  const r = await row(page, 'Headlamp').boundingBox(), t = await tip.boundingBox();
  const at = await row(page, 'Headlamp').locator('.item-name').boundingBox();
  expect(t.y).toBeGreaterThanOrEqual(r.y + r.height);
  expect(t.x).toBeGreaterThan(at.x + at.width / 2);
  expect(t.x).toBeLessThan(at.x + at.width / 2 + 40);
  expect(t.x + t.width).toBeLessThanOrEqual(page.viewportSize().width);
  // The next row's replaces it; a container is an item too.
  await row(page, 'Socks').locator('.item-name').hover();
  await expect(tip.locator('.pk-tip-places li')).toHaveText(['Bedroom Dresser']);
  await expect(tip).toHaveCount(1);
  await row(page, 'Car').locator('.item-name').hover();
  await expect(tip.locator('.pk-tip-places li')).toHaveText(['Driveway']);
  // Anywhere on the row that says nothing else of its own will do: the place itself, cut short there.
  await page.mouse.move(2, 400);
  await expect(tip).toHaveCount(0);
  await row(page, 'Headlamp').locator('.location').hover();
  await expect(tip.locator('.pk-tip-places li')).toHaveText(['Bottom Desk Drawer', 'Camp Bin']);
  // An item stored nowhere says so; its warning is there too.
  await row(page, name).locator('.item-name').hover();
  await expect(tip.locator('.pk-tip-head')).toHaveText('Stored in: nowhere yet');
  await expect(tip.locator('.pk-tip-warning')).toHaveText('Not near power lines');
  await expect(tip.locator('.pk-tip-places')).toHaveCount(0);
  // It keeps out of the way: gone when the pointer leaves for one of the row's controls, at a press and at a key.
  await row(page, 'Headlamp').locator('.item-name').hover();
  await expect(tip).toBeVisible();
  await row(page, 'Headlamp').locator('.status-chip').hover();
  await expect(tip).toHaveCount(0);
  await row(page, 'Headlamp').locator('.item-name').hover();
  await expect(tip).toBeVisible();
  await page.mouse.down();
  await expect(tip).toHaveCount(0);
  await page.mouse.up();
  await row(page, 'Socks').locator('.item-name').hover();
  await expect(tip).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(tip).toHaveCount(0);
  // With the category and storage location turned off, it is where the places are still to be read.
  await listMenu(page, 'Hide category and storage location');
  await expect(row(page, 'Headlamp').locator('.location')).toBeHidden();
  await page.mouse.move(2, 400);
  await row(page, 'Headlamp').locator('.item-name').hover();
  await expect(tip.locator('.pk-tip-places li')).toHaveText(['Bottom Desk Drawer', 'Camp Bin']);
  await listMenu(page, 'Show category and storage location');
  // A name the row cuts short is given in full, before the places.
  await page.setViewportSize({ width: 300, height: 800 });
  const cut = await row(page, name).locator('.item-name').evaluate((e) => e.scrollWidth > e.clientWidth + 1);
  await row(page, name).locator('.item-name').hover();
  await expect(tip.locator('.pk-tip-head')).toBeVisible();
  await expect(tip.locator('.pk-tip-name')).toHaveCount(cut ? 1 : 0);
  if (cut) await expect(tip.locator('.pk-tip-name')).toHaveText(name);
});
