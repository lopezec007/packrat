// Linked lists (static/js/importlists.js "Link", static/js/list/boxes.js linkedBox; internal/store/links.go): a
// list imported by reference. Its entries are shown on the list that links it as they are on their own list,
// whatever changes there; on the linking list each has a status and notes of its own, and nothing else about it
// can be changed from there.
import { test, expect, uid, openList, listMenu, row, rowNames, saved, toast } from './helpers.js';

const linkedBox = (page, list) => page.locator(`.pk-box.linked[data-link="${list.id}"]`);
const source = (page, name) => page.locator('.modal.import-lists .source-opt', { hasText: name }).locator('input');
const link = async (page, from, to) => expect((await page.request.post(`/api/lists/${from.id}/links`, { data: { sources: [to.id] } })).status()).toBe(200);
const linkedSaved = (page) => page.waitForResponse((r) => /\/api\/lists\/\d+\/linked\/\d+$/.test(r.url()) && r.request().method() === 'PATCH');
/** Come back to the tab: the page reads the list again. */
const comeBack = (page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));

test('a list is linked from the import dialog and shown in a box of its own; only status and notes are changed here', async ({ page, pack }) => {
  const kit = await pack.list('Link Kit', [
    ['Hygiene Kit', null], ['Comb', 'Hygiene Kit'], ['Toothbrush', 'Hygiene Kit', { notes: 'travel size', status: 'Packed' }],
    ['Sun Hat', null, { quantity: 2 }],
  ]);
  const trip = await pack.list('Link Trip', [['Daypack', null], ['Socks', 'Daypack']]);
  await openList(page, trip);

  // The import dialog asks whether to copy or to link.
  await listMenu(page, 'Import other lists…');
  const dialog = page.locator('.modal.import-lists');
  await expect(dialog.locator('input[name="import-mode"][value="copy"]')).toBeChecked();
  await dialog.locator('input[name="import-mode"][value="link"]').check();
  await expect(dialog.locator('.modal-foot button.primary')).toHaveText('Link');
  await expect(dialog.locator('.import-summary')).toContainText('Tick the lists to link');
  await source(page, kit.name).check();
  await expect(dialog.locator('.import-summary')).toContainText(`Shows “${kit.name}” on this list: 4 entries as of now`);
  await expect(dialog.locator('.import-summary')).toContainText('starting as “In Storage Location”');
  await dialog.locator('.modal-foot button.primary').click();
  await expect(dialog).toBeHidden();
  await expect(toast(page)).toContainText(`Linked “${kit.name}”`);

  // The linked list is a box, headed by its name (which opens it), with its entries as they are on it.
  const linked = linkedBox(page, kit);
  await expect(linked).toBeVisible();
  await expect(linked.locator('.pk-link-name')).toHaveText(kit.name);
  await expect(linked.locator('.pk-link-name')).toHaveAttribute('href', `#/list?id=${kit.id}`);
  await expect(linked.locator('.pk-link-what')).toHaveText('linked list');
  expect(await linked.locator('.row.entry').evaluateAll((rs) => rs.map((r) => r.dataset.name))).toEqual(['Hygiene Kit', 'Comb', 'Toothbrush', 'Sun Hat']);
  expect(await rowNames(page)).toEqual(['Daypack', 'Socks', 'Hygiene Kit', 'Comb', 'Toothbrush', 'Sun Hat']);
  await expect(page.locator('.legend-total')).toHaveText('6 entries');
  // Nothing was copied: the list's own entries are the two it had.
  let got = await pack.fetch(trip.id);
  expect(got.entries.map((e) => e.item)).toEqual(['Daypack', 'Socks']);
  expect(got.links).toEqual([kit.id]);
  expect(got.linked).toHaveLength(1);
  expect(got.rows).toBe(6);
  // Their statuses are this list's, and start at the default: the toothbrush is packed on its own list, not here.
  await expect(row(page, 'Toothbrush').locator('.status-chip')).toHaveText('In Storage Location');
  await expect(row(page, 'Toothbrush').locator('.notes-input')).toHaveValue('travel size');

  // A linked entry: its quantity and unit are read-only, and it has no buttons to remove or move it or add inside it.
  await row(page, 'Sun Hat').locator('.item-name').click();
  await expect(row(page, 'Sun Hat')).toHaveClass(/linked/);
  await expect(row(page, 'Sun Hat').locator('.qty-input')).toHaveValue('2');
  await expect(row(page, 'Sun Hat').locator('.qty-input')).toHaveAttribute('readonly', '');
  await expect(row(page, 'Sun Hat').locator('.unit-input')).toHaveAttribute('readonly', '');
  await expect(row(page, 'Sun Hat').locator('.actions > button:visible')).toHaveClass([/edit-item/]);
  await row(page, 'Hygiene Kit').locator('.item-name').click();
  await expect(row(page, 'Hygiene Kit').locator('.actions > button:visible')).toHaveClass([/edit-item/]);
  await expect(linked.locator('.add-here')).toHaveCount(0);
  // Nothing is dragged into it, or out of it.
  await row(page, 'Socks').locator('.item-name').dragTo(row(page, 'Hygiene Kit').locator('.item-name'));
  await row(page, 'Comb').locator('.item-name').dragTo(row(page, 'Daypack').locator('.item-name'));
  got = await pack.fetch(trip.id);
  expect(got.entries.map((e) => [e.item, e.container])).toEqual([['Daypack', null], ['Socks', 'Daypack']]);
  expect((await pack.fetch(kit.id)).entries.map((e) => [e.item, e.container])).toEqual([['Hygiene Kit', null], ['Comb', 'Hygiene Kit'], ['Toothbrush', 'Hygiene Kit'], ['Sun Hat', null]]);

  // A status key gives the selected linked entry a status here, and only here.
  await row(page, 'Comb').locator('.item-name').click();
  let done = linkedSaved(page);
  await page.keyboard.press(pack.ref.statuses.find((s) => s.name === 'Packed').shortcut);
  expect((await done).status()).toBe(200);
  await expect(row(page, 'Comb').locator('.status-chip')).toHaveText('Packed');
  const linkedEntry = async (item) => { const d = await pack.fetch(trip.id); return d.linked[0].contents.find((c) => c.item_id === pack.itemId(item)); };
  expect((await linkedEntry('Comb')).status_id).toBe(pack.statusId('Packed'));
  expect((await pack.fetch(kit.id)).entry('Comb').status).toBe('In Storage Location');
  await expect(page.locator('.legend-row .status-chip', { hasText: 'Packed' }).locator('.count')).toHaveText('1');

  // Notes typed on a linked entry are this list's.
  await row(page, 'Sun Hat').locator('.item-name').click();
  await row(page, 'Sun Hat').locator('.notes-input').fill('the blue one');
  done = linkedSaved(page);
  await row(page, 'Sun Hat').locator('.notes-input').press('Enter');
  expect((await done).status()).toBe(200);
  expect((await linkedEntry('Sun Hat')).notes).toBe('the blue one');
  expect((await pack.fetch(kit.id)).entry('Sun Hat').notes).toBeNull();
  // Over the notes it has on its own list too; cleared, those show again.
  const brush = row(page, 'Toothbrush').locator('.notes-input');
  await brush.fill('mine');
  done = linkedSaved(page);
  await brush.press('Enter');
  await done;
  expect(await linkedEntry('Toothbrush')).toMatchObject({ notes: 'mine', source_notes: 'travel size' });
  await brush.fill('');
  done = linkedSaved(page);
  await brush.press('Enter');
  await done;
  await expect(brush).toHaveValue('travel size');
  expect((await pack.fetch(kit.id)).entry('Toothbrush')).toMatchObject({ notes: 'travel size', status: 'Packed' });

  // What changes on the linked list shows here: an entry added, one changed, one removed. What this list
  // has on the others (the hat's notes) stays.
  const kitRow = (item) => kit.rows.find((r) => r.item === item).id;
  expect((await page.request.post(`/api/lists/${kit.id}/contents`, { data: { item_id: pack.itemId('Toothpaste'), parent_id: kitRow('Hygiene Kit'), quantity: 1, unit: null, notes: null } })).status()).toBe(201);
  expect((await page.request.patch(`/api/contents/${kitRow('Sun Hat')}`, { data: { quantity: 5 } })).status()).toBe(200);
  expect((await page.request.delete(`/api/contents/${kitRow('Comb')}`)).status()).toBeLessThan(300);
  await comeBack(page);
  await expect(row(page, 'Toothpaste')).toBeVisible();
  await expect(row(page, 'Comb')).toHaveCount(0);
  await expect(row(page, 'Sun Hat').locator('.qty-input')).toHaveValue('5');
  await expect(row(page, 'Sun Hat').locator('.notes-input')).toHaveValue('the blue one');
  expect(await linked.locator('.row.entry').evaluateAll((rs) => rs.map((r) => r.dataset.name))).toEqual(['Hygiene Kit', 'Toothbrush', 'Toothpaste', 'Sun Hat']);
  await expect(page.locator('.legend-total')).toHaveText('6 entries');

  // "Give every entry a status" reaches the linked entries, here only.
  await listMenu(page, 'Give every entry a status');
  await expect(page.locator('.modal')).toContainText('That includes the entries of the lists it links');
  done = saved(page, 'POST');
  await page.locator('.status-pick .status-chip', { hasText: 'Missing' }).click();
  await done;
  await expect(row(page, 'Toothpaste').locator('.status-chip')).toHaveText('Missing');
  expect((await pack.fetch(trip.id)).status_counts).toEqual({ [pack.statusId('Missing')]: 6 });
  expect((await pack.fetch(kit.id)).entry('Toothbrush').status).toBe('Packed');

  // Linked already: the dialog says so, and linking it again does nothing.
  await listMenu(page, 'Import other lists…');
  await expect(dialog.locator('.source-opt', { hasText: kit.name }).locator('.source-note')).toHaveText('linked');
  await dialog.locator('input[name="import-mode"][value="link"]').check();
  await source(page, kit.name).check();
  await expect(dialog.locator('.import-summary')).toContainText('linked already');
  await dialog.locator('.modal-foot button', { hasText: 'Cancel' }).click();

  // Unlinked, its entries are gone from here, and it is as it was.
  page.once('dialog', (d) => { expect(d.message()).toContain(`Unlink "${kit.name}"`); d.accept(); });
  await linked.locator('button.unlink').click();
  await expect(linked).toHaveCount(0);
  await expect(toast(page)).toContainText(`Unlinked “${kit.name}”`);
  expect(await rowNames(page)).toEqual(['Daypack', 'Socks']);
  got = await pack.fetch(trip.id);
  expect(got.links).toEqual([]);
  expect(got.linked).toEqual([]);
  expect(got.rows).toBe(2);
  expect((await pack.fetch(kit.id)).entries).toHaveLength(4);
});

test('links are followed through other lists, counted on the Lists page, handed on to a copy, and go with a deleted list', async ({ page, pack }) => {
  const c = await pack.list('Link C', [['Comb', null]]);
  const b = await pack.list('Link B', [['Sun Hat', null]]);
  const a = await pack.list('Link A', [['Socks', null]]);
  await link(page, b, c);
  await link(page, a, b);
  await link(page, c, a); // (round in a circle: each list shows the other two, never itself)

  await openList(page, a);
  // The list it links, and inside its box the one that list links (where that list has it: at its top
  // level): that one is not unlinked from here.
  await expect(linkedBox(page, b).locator(`.pk-box.linked[data-link="${c.id}"]`)).toHaveCount(1);
  await expect(page.locator('.pk-box.linked .pk-link-name')).toHaveText([b.name, c.name]);
  await expect(linkedBox(page, b).locator(':scope > .pk-link-head .pk-link-what')).toHaveText('linked list');
  await expect(linkedBox(page, b).locator(':scope > .pk-link-head button.unlink')).toHaveCount(1);
  await expect(linkedBox(page, c).locator('.pk-link-what')).toHaveText('linked through another list');
  await expect(linkedBox(page, c).locator('button.unlink')).toHaveCount(0);
  expect(await rowNames(page)).toEqual(['Socks', 'Comb', 'Sun Hat']); // (a box comes before the items beside it)
  // Without a container of its own to sit beside, a list's own items come first, under their heading.
  await expect(page.locator('.pk-box.loose .pk-loose-head')).toHaveText('Not in a container');
  // The filter looks through the linked lists too, and leaves out the box of one with no match in it or in
  // the lists inside it.
  await page.locator('.filter-box').fill('comb');
  await expect(page.locator('.pk-box.linked .pk-link-name')).toHaveText([b.name, c.name]);
  expect(await rowNames(page)).toEqual(['Comb']);
  await page.locator('.filter-box').fill('socks');
  await expect(page.locator('.pk-box.linked')).toHaveCount(0);
  await page.locator('.filter-box').fill('');

  // The Lists page counts what a list shows: its own entry and the two it links.
  await page.goto('/#/lists');
  const listRow = (name) => page.locator(`.lists-table .row[data-name="${name}"]`);
  await expect(listRow(a.name).locator('.num')).toHaveText('3');
  // A list made from one that links others links them too.
  await listRow(a.name).locator('button.copy').click();
  const dialog = page.locator('.modal.new-list');
  await expect(dialog.locator('.new-list-summary')).toContainText('1 entry');
  await expect(dialog.locator('.new-list-summary')).toContainText('The new list also links the 1 list it links');
  const copy = `Link copy ${uid()}`;
  await dialog.locator('#new-list-name').fill(copy);
  await dialog.locator('button.primary').click();
  await expect(page).toHaveURL(/#\/list\?id=\d+$/);
  const made = await pack.trackListByName(copy);
  expect(made.links).toEqual([b.id]);
  // (The one it links, and inside each the one that links: the list it was made from is the innermost.)
  await expect(page.locator('.pk-box.linked .pk-link-name')).toHaveText([b.name, c.name, a.name]);

  // Deleting a list that others link says so, and takes its entries out of them.
  await page.goto('/#/lists');
  page.once('dialog', (d) => { expect(d.message()).toContain('2 other lists link it'); d.accept(); });
  await listRow(b.name).locator('button.delete').click();
  await expect(listRow(b.name)).toHaveCount(0);
  await expect(listRow(a.name).locator('.num')).toHaveText('1');
  const left = await pack.fetch(a.id);
  expect(left.links).toEqual([]);
  expect(left.linked).toEqual([]);
});
