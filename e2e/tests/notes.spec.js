// The notes tell entries apart (internal/store/contents.go, static/js/list/model.js clashWith): the same item can
// be in one place more than once while the entries' notes differ ("wool" socks and "cotton" socks in the
// backpack, or one pair with notes and one without), but not twice with the same notes, or twice with none.
// Adding, editing the notes and moving all keep that rule, and say so when they cannot.
import { test, expect, openList, row, rowById, moveMenu, saved, toast } from './helpers.js';

const draft = (page) => page.locator('.pack .row.new');
const option = (page, name) => page.locator('.combo-opt', { hasText: name }).first();
/** The notes of every entry of an item, as the server has them, in the order they were added. */
const notesOf = async (pack, list, item, container) => (await pack.fetch(list.id)).entries
  .filter((e) => e.item === item && (container === undefined || e.container === container)).map((e) => e.notes);

test('an item already in a place is added again with other notes, not with the same ones', async ({ page, pack }) => {
  const list = await pack.list('Notes', [['Car', null], ['Blue Backpack', 'Car'], ['Socks', 'Blue Backpack', { notes: 'wool' }]]);
  await openList(page, list);
  await row(page, 'Blue Backpack').hover();
  await row(page, 'Blue Backpack').locator('button.add-inside').click();

  // The socks are offered, marked as already here; with other notes they go in.
  await page.keyboard.type('sock');
  await expect(option(page, 'Socks')).toContainText('already here');
  await option(page, 'Socks').click();
  await draft(page).locator('.notes-input').fill('cotton');
  let done = saved(page, 'POST');
  await page.keyboard.press('Enter');
  await done;
  expect(await notesOf(pack, list, 'Socks', 'Blue Backpack')).toEqual(['wool', 'cotton']);
  await expect(page.locator('.pack .row.entry[data-name="Socks"]')).toHaveCount(2);

  // With the same notes they are refused, nothing is sent, and the notes are the field to change.
  let posts = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/contents')) posts++; });
  await draft(page).locator('.combo-input').fill('socks');
  await option(page, 'Socks').click();
  await draft(page).locator('.notes-input').fill('wool');
  await page.keyboard.press('Enter');
  await expect(toast(page)).toContainText('“Socks” is already in this place with the same notes: change its quantity instead, or give this one different notes.');
  await expect(draft(page).locator('.notes-input')).toBeFocused();
  await expect(draft(page).locator('.notes-input')).toHaveClass(/invalid/);
  expect(posts).toBe(0);

  // Without notes they go in (only notes-less socks would clash with them)...
  await draft(page).locator('.notes-input').fill('');
  await expect(draft(page).locator('.notes-input')).not.toHaveClass(/invalid/);
  done = saved(page, 'POST');
  await page.keyboard.press('Enter');
  await done;
  expect(await notesOf(pack, list, 'Socks', 'Blue Backpack')).toEqual(['wool', 'cotton', null]);
  posts = 0;
  // ...but only once.
  await draft(page).locator('.combo-input').fill('socks');
  await option(page, 'Socks').click();
  await page.keyboard.press('Enter');
  await expect(toast(page)).toContainText('“Socks” is already in this place with no notes: change its quantity instead, or give this one notes.');
  expect(posts).toBe(0);
  // The server keeps the same rule for whoever asks.
  const refused = await page.request.post(`/api/lists/${list.id}/contents`, { data: { item_id: pack.itemId('Socks'), container_id: pack.itemId('Blue Backpack'), notes: 'cotton' } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toContain('"Socks" is already in "Blue Backpack" on this list with the same notes');

  // Notes are compared as written: "Wool" is not "wool".
  await draft(page).locator('.notes-input').fill('Wool');
  done = saved(page, 'POST');
  await page.keyboard.press('Enter');
  await done;
  expect(await notesOf(pack, list, 'Socks', 'Blue Backpack')).toEqual(['wool', 'cotton', null, 'Wool']);
  // The backpack itself is not offered here: nothing goes straight into another of itself (copies.spec.js has
  // the places a second backpack can go).
  await draft(page).locator('.combo-input').fill('blue backpack');
  await expect(page.locator('.combo-opt:not(.create)', { hasText: 'Blue Backpack' })).toHaveCount(0);
});

test('editing the notes into those of another entry in the same place is refused, and the notes go back', async ({ page, pack }) => {
  const list = await pack.list('Notes', [
    ['Car', null], ['Blue Backpack', 'Car'], ['Socks', 'Blue Backpack', { notes: 'wool' }], ['Socks', 'Blue Backpack', { notes: 'cotton' }],
    ['Socks', 'Car'],
  ]);
  const cotton = rowById(page, list.rows[3].id).locator('.notes-input');
  await openList(page, list);

  await cotton.fill('wool');
  let done = saved(page);
  await cotton.press('Enter');
  expect((await done).status()).toBe(409);
  await expect(toast(page)).toContainText('"Socks" is already in "Blue Backpack" on this list with the same notes: change its quantity instead, or give this one different notes');
  await expect(rowById(page, list.rows[3].id).locator('.notes-input')).toHaveValue('cotton');
  expect(await notesOf(pack, list, 'Socks', 'Blue Backpack')).toEqual(['wool', 'cotton']);

  // Notes no other entry there has are fine; so is clearing them: the socks without notes are in the car, elsewhere.
  const input = rowById(page, list.rows[3].id).locator('.notes-input');
  await input.fill('linen');
  done = saved(page);
  await input.press('Enter');
  expect((await done).status()).toBe(200);
  await rowById(page, list.rows[3].id).locator('.notes-input').fill('');
  done = saved(page);
  await rowById(page, list.rows[3].id).locator('.notes-input').press('Enter');
  expect((await done).status()).toBe(200);
  expect(await notesOf(pack, list, 'Socks', 'Blue Backpack')).toEqual(['wool', null]);

  // Now socks without notes are in the backpack, and clearing the wool socks' notes clashes with them.
  const wool = rowById(page, list.rows[2].id).locator('.notes-input');
  await wool.fill('');
  done = saved(page);
  await wool.press('Enter');
  expect((await done).status()).toBe(409);
  await expect(toast(page)).toContainText('"Socks" is already in "Blue Backpack" on this list with no notes');
  await expect(rowById(page, list.rows[2].id).locator('.notes-input')).toHaveValue('wool');
  expect(await notesOf(pack, list, 'Socks')).toEqual(['wool', null, null]);
});

test('an entry moves next to the same item only when their notes differ', async ({ page, pack }) => {
  const list = await pack.list('Notes', [
    ['Car', null], ['Blue Backpack', 'Car'], ['Camp Bin', 'Car'],
    ['Socks', 'Blue Backpack', { notes: 'wool' }], ['Socks', 'Camp Bin', { notes: 'wool' }], ['Socks', 'Camp Bin', { notes: 'cotton' }],
  ]);
  await openList(page, list);
  const [, , , backpackWool, binWool, binCotton] = list.rows.map((r) => rowById(page, r.id));
  const menu = (entry) => moveMenu(page, entry);

  // The wool socks in the backpack cannot go into the bin (wool socks are there); the cotton ones in the bin can go
  // into the backpack.
  await menu(backpackWool);
  await expect(page.locator('.move-menu button')).toHaveText(['Top level', 'Car']);
  await page.keyboard.press('Escape');
  await menu(binCotton);
  await expect(page.locator('.move-menu button')).toHaveText(['Top level', 'Car', 'Blue Backpack']);
  await page.keyboard.press('Escape');

  // Dragged: the wool socks of the bin are not taken by the backpack; the cotton ones are.
  const before = JSON.stringify((await pack.fetch(list.id)).contents);
  await binWool.locator('.item-name').dragTo(row(page, 'Blue Backpack').locator('.item-name'));
  await page.waitForTimeout(200);
  expect(JSON.stringify((await pack.fetch(list.id)).contents)).toBe(before);
  let done = saved(page);
  await binCotton.locator('.item-name').dragTo(row(page, 'Blue Backpack').locator('.item-name'));
  expect((await done).status()).toBe(200);
  expect(await notesOf(pack, list, 'Socks', 'Blue Backpack')).toEqual(['wool', 'cotton']);
  expect(await notesOf(pack, list, 'Socks', 'Camp Bin')).toEqual(['wool']);

  // With other notes the backpack's wool socks are offered the bin, and go there.
  const notes = backpackWool.locator('.notes-input');
  await notes.fill('merino');
  done = saved(page);
  await notes.press('Enter');
  await done;
  await menu(backpackWool);
  await expect(page.locator('.move-menu button')).toHaveText(['Top level', 'Car', 'Camp Bin']);
  done = saved(page);
  await page.locator('.move-menu button', { hasText: 'Camp Bin' }).click();
  expect((await done).status()).toBe(200);
  expect(await notesOf(pack, list, 'Socks', 'Camp Bin')).toEqual(['merino', 'wool']);
});

// Where the notes are on a row (css/list.css): nowhere on an entry without any, which gives the name the room; on a
// second line on an entry with some. The box to write some in is on the selected entry, and takes its room from the
// name's (or from beside the category), so that selecting an entry moves none of its other fields.
test('notes are on a second line, and only on an entry that has some; the selected entry has the box to write them in', async ({ page, pack }) => {
  const list = await pack.list('Lines', [['Car', null], ['Socks', 'Car'], ['Headlamp', 'Car', { notes: 'spare batteries' }], ['Sun Hat', 'Car']]);
  /** Where a cell is on its row (both measured at one moment); y is -1 for a cell that is not drawn. */
  const at = (name, sel) => row(page, name).evaluate((e, q) => {
    const r = e.getBoundingClientRect(), c = e.querySelector(q).getBoundingClientRect();
    if (!c.width) return { x: -1, y: -1, w: 0, h: 0, right: -1, row: { width: r.width, height: r.height } };
    return { x: c.x - r.x, y: c.y - r.y, w: c.width, h: c.height, right: c.right - r.x, row: { width: r.width, height: r.height } };
  }, sel);
  const near = (a, b, by = 1.5) => expect(Math.abs(a - b), `${a} is about ${b}`).toBeLessThanOrEqual(by);

  // One wide box: every field on one line, the name up to the quantity, with no column kept for notes.
  await openList(page, list);
  await expect(row(page, 'Socks').locator('.notes')).toBeHidden();
  await expect(row(page, 'Sun Hat').locator('.notes')).toBeHidden();
  let name = await at('Socks', '.name'), qty = await at('Socks', '.qty');
  near(name.right, qty.x);
  expect(name.w).toBeGreaterThan(0.45 * name.row.width);
  // The headlamp's notes are a line under it, the width of the row; its first line is as the others'.
  await expect(row(page, 'Headlamp').locator('.notes-input')).toHaveValue('spare batteries');
  let notes = await at('Headlamp', '.notes');
  expect(notes.y).toBeGreaterThan((await at('Headlamp', '.name')).h - 2);
  near(notes.w, notes.row.width, 4);
  expect(notes.row.height).toBeGreaterThan(name.row.height + 15);
  near((await at('Headlamp', '.qty')).x, qty.x);
  near((await at('Headlamp', '.name')).w, name.w);

  // Selected, the socks have a box for notes after their name. Nothing else on the row has moved, and it is no taller.
  const status = await at('Socks', '.status');
  await row(page, 'Socks').locator('.item-name').click();
  const box = row(page, 'Socks').locator('.notes-input');
  await expect(box).toBeVisible();
  await expect(box).toHaveAttribute('placeholder', 'notes');
  near((await at('Socks', '.qty')).x, qty.x);
  near((await at('Socks', '.status')).x, status.x);
  near((await at('Socks', '.notes')).right, qty.x);
  near((await at('Socks', '.notes')).y, 0, 6);
  expect((await at('Socks', '.name')).row.height).toBe(name.row.height);
  // Another entry selected: the box is gone again.
  await row(page, 'Sun Hat').locator('.item-name').click();
  await expect(box).toBeHidden();
  await expect(row(page, 'Sun Hat').locator('.notes-input')).toBeVisible();

  // Notes written there go to their line once saved; the click that leaves the box still lands where it was aimed.
  await box.evaluate((e) => e.closest('.row').querySelector('.item-name').click());
  await box.fill('the thick ones');
  let done = saved(page);
  await row(page, 'Sun Hat').locator('.status-chip').click();
  expect((await done).status()).toBe(200);
  await expect(page.locator('.status-menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row(page, 'Socks')).toHaveClass(/has-notes/);
  notes = await at('Socks', '.notes');
  expect(notes.y).toBeGreaterThan(20);
  near(notes.w, notes.row.width, 4);
  // ...and cleared, the line goes.
  await box.fill('');
  done = saved(page);
  await box.press('Enter');
  await done;
  await expect(row(page, 'Socks')).not.toHaveClass(/has-notes/);
  await row(page, 'Sun Hat').locator('.item-name').click();
  await expect(row(page, 'Socks').locator('.notes')).toBeHidden();
  expect((await row(page, 'Socks').boundingBox()).height).toBe(name.row.height);

  // A narrower box, two lines to a row: the notes are on the second, after the category and storage location,
  // which have the line (up to the buttons) on a row without notes.
  await page.setViewportSize({ width: 800, height: 900 });
  await expect(row(page, 'Socks').locator('.notes')).toBeHidden();
  await expect.poll(async () => (await at('Socks', '.meta')).y).toBeGreaterThan(20); // (the boxes are laid out again for the width)
  const meta = await at('Socks', '.meta');
  near(meta.right, (await at('Socks', '.actions')).x);
  notes = await at('Headlamp', '.notes');
  near(notes.y, (await at('Headlamp', '.meta')).y, 8);
  near((await at('Headlamp', '.meta')).right, notes.x);
  near((await row(page, 'Headlamp').boundingBox()).height, (await row(page, 'Socks').boundingBox()).height, 2); // (but for the line between rows)

  // A phone: the notes have a line of their own, under the category and storage location.
  await page.setViewportSize({ width: 400, height: 900 });
  await expect(row(page, 'Socks').locator('.notes')).toBeHidden();
  await expect.poll(async () => (await at('Headlamp', '.notes')).y - (await at('Headlamp', '.meta')).y).toBeGreaterThan(10);
  notes = await at('Headlamp', '.notes');
  near(notes.w, notes.row.width, 4);
});
