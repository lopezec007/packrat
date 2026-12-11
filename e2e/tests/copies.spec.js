// A container can be on a list more than once (two packing cubes, a second backpack), each copy holding its own
// things (internal/store/contents.go; static/js/list/model.js). The copies are told apart by their notes, which
// no two of them share anywhere on the list, and an entry inside one belongs to that copy's own entry
// (parent_id), not to the container's item.
import { test, expect, openList, row, rowById, rowNames, moveMenu, saved, toast } from './helpers.js';

const draft = (page) => page.locator('.pack .row.new');
const option = (page, name) => page.locator('.combo-opt:not(.create)', { hasText: name }).first();
const boxOf = (page, id) => page.locator(`.pack .pk-box[data-box="${id}"]`);
/** The names of the entries directly inside a container's copy, in the order they are drawn. */
const inside = (page, id) => boxOf(page, id).locator(':scope > .pk-body .row.entry:not(.new)').evaluateAll((els) => els.map((e) => e.dataset.name));

/** Post an entry straight to a list; returns the row. */
async function post(page, list, data) {
  const r = await page.request.post(`/api/lists/${list.id}/contents`, { data });
  expect(r.status(), await r.text()).toBe(201);
  return r.json();
}

test('a container already on the list goes on again as a copy with notes of its own, and holds its own things', async ({ page, pack }) => {
  const list = await pack.list('Copies', [['Car', null], ['Blue Backpack', 'Car'], ['Socks', 'Blue Backpack']]);
  const first = list.rows[1].id;
  await openList(page, list);
  let posts = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/contents')) posts++; });

  // In the car, the backpack is offered although the list has it: it says so, and without notes it is refused
  // before anything is sent.
  await row(page, 'Car').hover();
  await row(page, 'Car').locator('button.add-inside').click();
  await page.keyboard.type('blue back');
  await expect(option(page, 'Blue Backpack')).toContainText('already on this list');
  await option(page, 'Blue Backpack').click();
  await page.keyboard.press('Enter');
  await expect(toast(page)).toContainText('“Blue Backpack” is a container and is already on this list with no notes: give this one notes to tell the two apart.');
  await expect(draft(page).locator('.notes-input')).toBeFocused();
  await expect(draft(page).locator('.notes-input')).toHaveClass(/invalid/);
  expect(posts).toBe(0);

  // With notes it goes on: a second backpack, beside the first.
  await draft(page).locator('.notes-input').fill('spare');
  let done = saved(page, 'POST');
  await page.keyboard.press('Enter');
  expect((await done).status()).toBe(201);
  await expect(page.locator('.pack .row.entry[data-name="Blue Backpack"]')).toHaveCount(2);
  let now = await pack.fetch(list.id);
  const packs = now.entries.filter((e) => e.item === 'Blue Backpack');
  expect(packs.map((e) => [e.notes, e.container])).toEqual([[null, 'Car'], ['spare', 'Car']]);
  const spare = packs[1].id;

  // A third needs notes neither of them has, wherever it would go: at the top level too.
  posts = 0;
  await page.keyboard.press('Escape');
  await page.locator('#btn-add-item').click();
  await page.keyboard.type('blue back');
  await option(page, 'Blue Backpack').click();
  await draft(page).locator('.notes-input').fill('spare');
  await page.keyboard.press('Enter');
  await expect(toast(page)).toContainText('“Blue Backpack” is a container and is already on this list with the same notes: give this one different notes to tell the two apart.');
  expect(posts).toBe(0);
  const refused = await page.request.post(`/api/lists/${list.id}/contents`, { data: { item_id: pack.itemId('Blue Backpack'), notes: 'spare' } });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toContain('"Blue Backpack" is a container and is already on this list with the same notes');
  await page.keyboard.press('Escape');

  // What goes into the spare is the spare's: socks are not "already here" (those are in the other backpack), and
  // go in without notes.
  await rowById(page, spare).hover();
  await rowById(page, spare).locator('button.add-inside').click();
  await page.keyboard.type('sock');
  await expect(option(page, 'Socks')).toBeVisible();
  await expect(option(page, 'Socks')).not.toContainText('already');
  await option(page, 'Socks').click();
  done = saved(page, 'POST');
  await page.keyboard.press('Enter');
  expect((await done).status()).toBe(201);
  await draft(page).locator('.combo-input').fill('comb');
  await option(page, 'Comb').click();
  done = saved(page, 'POST');
  await page.keyboard.press('Enter');
  expect((await done).status()).toBe(201);
  // Now they are, in the spare.
  await draft(page).locator('.combo-input').fill('sock');
  await expect(option(page, 'Socks')).toContainText('already here');
  // The backpack itself is not offered inside a backpack.
  await draft(page).locator('.combo-input').fill('blue back');
  await expect(option(page, 'Blue Backpack')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  expect(await inside(page, first)).toEqual(['Socks']);
  expect(await inside(page, spare)).toEqual(['Comb', 'Socks']);
  now = await pack.fetch(list.id);
  expect(now.entries.filter((e) => e.container === 'Blue Backpack').map((e) => [e.item, e.parent_id])).toEqual([['Socks', first], ['Socks', spare], ['Comb', spare]]);

  // By the item alone the server cannot tell which backpack is meant, and says how to.
  const which = await page.request.post(`/api/lists/${list.id}/contents`, { data: { item_id: pack.itemId('Sun Hat'), container_id: pack.itemId('Blue Backpack') } });
  expect(which.status()).toBe(400);
  expect((await which.json()).error).toContain('"Blue Backpack" is on this list more than once: say which one with parent_id');

  // The notes are what a copy is known by: they cannot become the other's, nor go while the other has none.
  const notes = rowById(page, spare).locator('.notes-input');
  await notes.fill('');
  done = saved(page);
  await notes.press('Enter');
  expect((await done).status()).toBe(409);
  await expect(toast(page)).toContainText('"Blue Backpack" is a container and is already on this list with no notes');
  await expect(rowById(page, spare).locator('.notes-input')).toHaveValue('spare');
  // Other notes are fine, and what is in it stays in it.
  await rowById(page, spare).locator('.notes-input').fill('for the kids');
  done = saved(page);
  await rowById(page, spare).locator('.notes-input').press('Enter');
  expect((await done).status()).toBe(200);
  expect(await inside(page, spare)).toEqual(['Comb', 'Socks']);
});

test('entries move between the copies of a container, which open, close and go on their own', async ({ page, pack }) => {
  const list = await pack.list('Copies', [['Car', null], ['Blue Backpack', 'Car'], ['Camp Bin', 'Car']]);
  const first = list.rows[1].id;
  const spare = (await post(page, list, { item_id: pack.itemId('Blue Backpack'), notes: 'spare' })).id;
  const socks = (await post(page, list, { item_id: pack.itemId('Socks'), parent_id: first })).id;
  const comb = (await post(page, list, { item_id: pack.itemId('Comb'), parent_id: spare })).id;
  await post(page, list, { item_id: pack.itemId('Socks'), parent_id: spare, notes: 'wool' });
  await openList(page, list);
  const menu = (entry) => moveMenu(page, entry);
  const parentOf = async (id) => (await pack.fetch(list.id)).contents.find((c) => c.id === id).parent_id;

  // The Move menu names each backpack by its notes; the one an entry is in is not a place to go.
  await menu(rowById(page, comb));
  await expect(page.locator('.move-menu button')).toHaveText(['Top level', 'Car', 'Blue Backpack (no notes)', 'Camp Bin']);
  let done = saved(page);
  await page.locator('.move-menu button', { hasText: 'Blue Backpack (no notes)' }).click();
  expect((await done).status()).toBe(200);
  expect(await parentOf(comb)).toBe(first);
  expect(await inside(page, first)).toEqual(['Comb', 'Socks']);
  expect(await inside(page, spare)).toEqual(['Socks']);

  // Dragged onto the other backpack's heading, the plain socks go into that one (the wool ones there do not clash).
  done = saved(page);
  await rowById(page, socks).locator('.item-name').dragTo(rowById(page, spare).locator('.item-name'));
  expect((await done).status()).toBe(200);
  expect(await parentOf(socks)).toBe(spare);
  expect(await inside(page, first)).toEqual(['Comb']);
  expect(await inside(page, spare)).toEqual(['Socks', 'Socks']);

  // A backpack moves with what is in it, but not straight into the other backpack.
  await menu(rowById(page, spare));
  await expect(page.locator('.move-menu button')).toHaveText(['Car', 'Camp Bin']);
  done = saved(page);
  await page.locator('.move-menu button', { hasText: 'Camp Bin' }).click();
  expect((await done).status()).toBe(200);
  expect(await parentOf(spare)).toBe(list.rows[2].id);
  expect(await inside(page, spare)).toEqual(['Socks', 'Socks']);
  const before = JSON.stringify((await pack.fetch(list.id)).contents);
  await rowById(page, first).locator('.item-name').dragTo(rowById(page, spare).locator('.item-name'));
  await page.waitForTimeout(200);
  expect(JSON.stringify((await pack.fetch(list.id)).contents)).toBe(before);

  // Closing one leaves the other open, and that is remembered.
  await rowById(page, spare).locator('.item-name').click();
  await page.keyboard.press(' ');
  expect(await rowNames(page)).toEqual(['Car', 'Blue Backpack', 'Comb', 'Camp Bin', 'Blue Backpack']);
  await page.reload();
  await expect(page.locator('.pack .row.entry').first()).toBeVisible();
  expect(await rowNames(page)).toEqual(['Car', 'Blue Backpack', 'Comb', 'Camp Bin', 'Blue Backpack']);
  await rowById(page, spare).locator('.item-name').click();
  await page.keyboard.press(' ');
  expect(await rowNames(page)).toEqual(['Car', 'Blue Backpack', 'Comb', 'Camp Bin', 'Blue Backpack', 'Socks', 'Socks']);

  // Removing one takes what is in it, and nothing of the other's.
  await rowById(page, spare).hover();
  await rowById(page, spare).locator('button.delete').click();
  const dialog = page.locator('.modal');
  await expect(dialog).toContainText('2 entries inside');
  done = saved(page, 'DELETE');
  await dialog.locator('button', { hasText: 'Remove all 3' }).click();
  await done;
  await expect(rowById(page, spare)).toHaveCount(0); // (the page asks the server what is left, then draws it)
  expect(await rowNames(page)).toEqual(['Car', 'Blue Backpack', 'Comb', 'Camp Bin']);
  expect((await pack.fetch(list.id)).entries.map((e) => [e.item, e.container])).toEqual([['Car', null], ['Blue Backpack', 'Car'], ['Camp Bin', 'Car'], ['Comb', 'Blue Backpack']]);
});

test('each copy of a container has the container\'s compartments to itself', async ({ page, pack }) => {
  const list = await pack.list('Copies', [['Daypack', null], ['Camera', 'Daypack', { compartment: 'Main' }]]);
  const first = list.rows[0].id;
  const second = (await post(page, list, { item_id: pack.itemId('Daypack'), notes: 'hers' })).id;
  await openList(page, list);
  const pocket = (id, name) => boxOf(page, id).locator(`:scope > .pk-body > .pk-boxes > .pk-col > .pk-comp[data-name="${name}"]`);

  // Both show all three compartments; the camera is in the first one's Main only.
  for (const id of [first, second]) await expect(boxOf(page, id).locator(':scope > .pk-body > .pk-boxes .pk-comp')).toHaveCount(3);
  await expect(pocket(first, 'Main').locator('.row.entry[data-name="Camera"]')).toHaveCount(1);
  await expect(pocket(second, 'Main').locator('.row.entry')).toHaveCount(0);

  // The + of the second one's front pocket adds there.
  await pocket(second, 'Front Pocket').locator('button.add-to-compartment').click();
  await expect(pocket(second, 'Front Pocket').locator('.row.new')).toHaveCount(1);
  await expect(page.locator('.pack .row.new')).toHaveCount(1);
  await page.keyboard.type('passp');
  await option(page, 'Passport').click();
  let done = saved(page, 'POST');
  await page.keyboard.press('Enter');
  expect((await done).status()).toBe(201);
  await page.keyboard.press('Escape');
  await expect(pocket(second, 'Front Pocket').locator('.row.entry[data-name="Passport"]')).toHaveCount(1);
  await expect(pocket(first, 'Front Pocket').locator('.row.entry')).toHaveCount(0);
  let passport = (await pack.fetch(list.id)).entry('Passport');
  expect([passport.parent_id, passport.compartment]).toEqual([second, 'Front Pocket']);

  // The camera is dragged from the first one's Main into the second one's side pocket, and the Move menu lists
  // each daypack with its compartments under it.
  done = saved(page);
  await row(page, 'Camera').locator('.item-name').dragTo(pocket(second, 'Side Pocket').locator('.pk-comp-name'));
  expect((await done).status()).toBe(200);
  const camera = (await pack.fetch(list.id)).entry('Camera');
  expect([camera.parent_id, camera.compartment]).toEqual([second, 'Side Pocket']);
  await moveMenu(page, row(page, 'Passport'));
  await expect(page.locator('.move-menu button')).toHaveText([
    'Top level', 'Daypack (no notes)', 'Main', 'Front Pocket', 'Side Pocket', 'Daypack (hers)', 'Main', 'Side Pocket']);
  done = saved(page);
  await page.locator(`.move-menu button.to-compartment[data-container="${first}"]`, { hasText: 'Main' }).click();
  expect((await done).status()).toBe(200);
  passport = (await pack.fetch(list.id)).entry('Passport');
  expect([passport.parent_id, passport.compartment]).toEqual([first, 'Main']);
});
