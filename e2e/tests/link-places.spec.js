// Where a linked list is, and what it is drawn as (static/js/list/model.js, boxes.js; internal/store/links.go):
// a linked list can be put inside a container of the list that links it, made a copy of, and, when it has a
// container of its own, is drawn as that container instead of in a box for the list.
import { test, expect, openList, listMenu, row, box, compartment, rowNames, toast } from './helpers.js';

const linkedBox = (page, list) => page.locator(`.pk-box.linked[data-link="${list.id}"]`);
const link = async (page, from, to, place = {}) => expect((await page.request.post(`/api/lists/${from.id}/links`, { data: { sources: [to.id], ...place } })).status()).toBe(200);
const linkMoved = (page) => page.waitForResponse((r) => /\/api\/lists\/\d+\/links\/\d+$/.test(r.url()) && r.request().method() === 'PATCH');
const entryOf = (list, item) => list.rows.find((r) => r.item === item).id;
const comeBack = (page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));
const moveTo = (page, container, comp = '') => page.locator(`.move-menu button[data-container="${container}"][data-compartment="${comp}"]`);

test('a linked list is put inside a container of the list, in a compartment, and back out; it outlives the container', async ({ page, pack }) => {
  const kit = await pack.list('Lp Kit', [['Comb', null], ['Sun Hat', null]]);
  const trip = await pack.list('Lp Trip', [['Daypack', null], ['Socks', 'Daypack'], ['Suitcase, Large', null]]);
  const daypack = entryOf(trip, 'Daypack'), suitcase = entryOf(trip, 'Suitcase, Large');
  await link(page, trip, kit);
  await openList(page, trip);
  const linked = linkedBox(page, kit);
  // At the top level to start with, after the list's own containers.
  await expect(page.locator('.pk-boxes.top').locator(linked)).toHaveCount(1);
  await expect(box(page, 'Daypack').locator(linked)).toHaveCount(0);

  // Its Move button offers the list's own containers and their compartments, not its own entries' places.
  await linked.locator('button.move-link').click();
  await expect(page.locator('.move-menu')).toContainText(`Move the linked list “${kit.name}” to`);
  await expect(page.locator('.move-menu button')).toHaveText(['Daypack', 'Main', 'Front Pocket', 'Side Pocket', 'Suitcase, Large', 'Main', 'Mesh Pocket']);
  let done = linkMoved(page);
  await moveTo(page, daypack).click();
  expect((await done).status()).toBe(200);
  // It is now a box inside the Daypack's, among what is in no compartment, with its entries as before.
  await expect(box(page, 'Daypack').locator(linked)).toHaveCount(1);
  expect(await linked.locator('.row.entry').evaluateAll((rs) => rs.map((r) => r.dataset.name))).toEqual(['Comb', 'Sun Hat']);
  let got = await pack.fetch(trip.id);
  expect(got.linked[0]).toMatchObject({ list_id: kit.id, direct: true, via: trip.id, parent_id: daypack, compartment_id: null });
  expect(got.entries.map((e) => e.item)).toEqual(['Daypack', 'Socks', 'Suitcase, Large']); // (nothing was copied)
  // The Daypack counts what is linked into it with what is in it.
  await expect(row(page, 'Daypack').locator('.inside-total')).toHaveText('3');

  // Into a compartment.
  await linked.locator('button.move-link').click();
  await expect(moveTo(page, daypack)).toBeDisabled(); // (where it is)
  done = linkMoved(page);
  await moveTo(page, daypack, pack.compartmentId('Daypack', 'Front Pocket')).click();
  await done;
  await expect(compartment(page, 'Daypack', 'Front Pocket').locator(linked)).toHaveCount(1);
  await expect(compartment(page, 'Daypack', 'Front Pocket').locator('.pk-comp-empty')).toHaveCount(0);
  expect((await pack.fetch(trip.id)).linked[0]).toMatchObject({ parent_id: daypack, compartment_id: pack.compartmentId('Daypack', 'Front Pocket') });

  // Closing the container hides it; a status set on one of its entries is still this list's alone.
  await row(page, 'Daypack').locator('.caret').click();
  await expect(linked).toHaveCount(0);
  await row(page, 'Daypack').locator('.caret').click();
  await expect(linked).toHaveCount(1);

  // Dragged by its heading onto another container.
  done = linkMoved(page);
  await linked.locator('.pk-link-what').dragTo(row(page, 'Suitcase, Large').locator('.item-name'));
  expect((await done).status()).toBe(200);
  await expect(box(page, 'Suitcase, Large').locator(linked)).toHaveCount(1);
  expect((await pack.fetch(trip.id)).linked[0]).toMatchObject({ parent_id: suitcase, compartment_id: null });
  // Nothing of this list's is dragged into it, there either.
  await row(page, 'Socks').locator('.item-name').dragTo(linked.locator('.row.entry').first().locator('.item-name'));
  expect((await pack.fetch(trip.id)).entry('Socks').container).toBe('Daypack');

  // The filter shows the container for what is linked into it.
  await page.locator('.filter-box').fill('comb');
  expect(await rowNames(page)).toEqual(['Suitcase, Large', 'Comb']);
  await page.locator('.filter-box').fill('');
  await page.locator('.legend-total').click(); // (out of the filter box: the page does not read the list again while something is being typed)

  // Removing the container with what is in it does not unlink the list: it is at the top level again.
  expect((await page.request.delete(`/api/contents/${suitcase}`)).status()).toBeLessThan(300);
  await comeBack(page);
  await expect(row(page, 'Suitcase, Large')).toHaveCount(0);
  await expect(page.locator('.pk-boxes.top').locator(linked)).toHaveCount(1);
  got = await pack.fetch(trip.id);
  expect(got.links).toEqual([kit.id]);
  expect(got.linked[0]).toMatchObject({ parent_id: null, compartment_id: null });
  // And back out of a container with the menu's "Top level".
  await linked.locator('button.move-link').click();
  done = linkMoved(page);
  await moveTo(page, daypack).click();
  await done;
  await linked.locator('button.move-link').click();
  done = linkMoved(page);
  await page.locator('.move-menu button', { hasText: 'Top level' }).click();
  await done;
  await expect(box(page, 'Daypack').locator(linked)).toHaveCount(0);
  await expect(linked).toHaveCount(1);
});

test('a linked list is made a copy: its entries become the list\'s own, where it was, with the status and notes they had here', async ({ page, pack }) => {
  const kit = await pack.list('Lc Kit', [['Hygiene Kit', null], ['Comb', 'Hygiene Kit'], ['Sun Hat', null, { notes: 'straw' }]]);
  const trip = await pack.list('Lc Trip', [['Daypack', null], ['Socks', 'Daypack']]);
  const daypack = entryOf(trip, 'Daypack');
  await link(page, trip, kit, { parent_id: daypack });
  // On this list the comb is packed and the hat has notes of this list's.
  const set = async (item, data) => expect((await page.request.patch(`/api/lists/${trip.id}/linked/${entryOf(kit, item)}`, { data })).status()).toBe(200);
  await set('Comb', { status_id: pack.statusId('Packed') });
  await set('Sun Hat', { notes: 'the blue one' });
  await openList(page, trip);
  const linked = linkedBox(page, kit);
  await expect(box(page, 'Daypack').locator(linked)).toHaveCount(1);

  const copied = page.waitForResponse((r) => r.url().endsWith(`/api/lists/${trip.id}/links/${kit.id}/copy`) && r.request().method() === 'POST');
  page.once('dialog', (d) => { expect(d.message()).toContain(`Make "${kit.name}" a copy on this list?`); d.accept(); });
  await linked.locator('button.copy-link').click();
  expect((await copied).status()).toBe(200);
  await expect(toast(page)).toContainText(`“${kit.name}” is now a copy: 3 entries added.`);
  // No link any more: the entries are the list's own, inside the Daypack, and are changed like any others.
  await expect(page.locator('.pk-box.linked')).toHaveCount(0);
  await expect(page.locator('.row.entry.linked')).toHaveCount(0);
  expect(await box(page, 'Daypack').locator('.row.entry').evaluateAll((rs) => rs.map((r) => r.dataset.name))).toEqual(['Daypack', 'Hygiene Kit', 'Comb', 'Socks', 'Sun Hat']);
  await expect(row(page, 'Comb').locator('.status-chip')).toHaveText('Packed');
  await expect(row(page, 'Sun Hat').locator('.notes-input')).toHaveValue('the blue one');
  await expect(row(page, 'Sun Hat').locator('.qty-input')).not.toHaveAttribute('readonly', '');
  const got = await pack.fetch(trip.id);
  expect(got.links).toEqual([]);
  expect(got.linked).toEqual([]);
  expect(got.entries.map((e) => [e.item, e.container]).sort()).toEqual([['Comb', 'Hygiene Kit'], ['Daypack', null], ['Hygiene Kit', 'Daypack'], ['Socks', 'Daypack'], ['Sun Hat', 'Daypack']]);
  expect(got.entry('Comb').status).toBe('Packed');
  expect(got.entry('Sun Hat').notes).toBe('the blue one');
  expect(got.entry('Hygiene Kit').status).toBe('In Storage Location');
  // The list it was made from is as it was.
  const src = await pack.fetch(kit.id);
  expect(src.entries.map((e) => [e.item, e.container, e.notes])).toEqual([['Hygiene Kit', null, null], ['Comb', 'Hygiene Kit', null], ['Sun Hat', null, 'straw']]);
  expect(src.linked_by).toBe(0);
});

test('a list names a container as its own, and is then drawn as that container where it is linked', async ({ page, pack }) => {
  const kit = await pack.list('Lr Kit', [['Hygiene Kit', null], ['Comb', 'Hygiene Kit'], ['Toothbrush', 'Hygiene Kit'], ['Camera', null]]);
  const trip = await pack.list('Lr Trip', [['Daypack', null], ['Socks', 'Daypack']]);
  const top = entryOf(kit, 'Hygiene Kit'), daypack = entryOf(trip, 'Daypack');
  await link(page, trip, kit);

  // On the list itself: ⋯ › List's container… offers its top-level containers.
  await openList(page, kit);
  await listMenu(page, 'List’s container…');
  const dialog = page.locator('.modal.list-root');
  await expect(dialog.locator('#list-root option')).toHaveText(['None', 'Hygiene Kit']);
  await dialog.locator('#list-root').selectOption({ label: 'Hygiene Kit' });
  const saved = page.waitForResponse((r) => r.url().endsWith(`/api/lists/${kit.id}`) && r.request().method() === 'PATCH');
  await dialog.locator('.modal-foot button.primary').click();
  expect((await saved).status()).toBe(200);
  await expect(toast(page)).toContainText(`“Hygiene Kit” is now the container of “${kit.name}”`);
  await expect(row(page, 'Hygiene Kit').locator('.pk-root-pill')).toHaveText('the list');
  expect((await pack.fetch(kit.id)).root_id).toBe(top);

  // On the list that links it there is no box for the list: the Hygiene Kit's box is the link's, its heading
  // carrying the link's mark (which opens the list) and one button for what is done with the link.
  await openList(page, trip);
  const linked = linkedBox(page, kit);
  await expect(linked).toHaveClass(/rooted/);
  await expect(linked.locator('.pk-link-head')).toHaveCount(0);
  await expect(linked.locator(':scope > .row.entry')).toHaveAttribute('data-name', 'Hygiene Kit');
  const pill = row(page, 'Hygiene Kit').locator('.pk-link-pill');
  await expect(pill).toHaveText(kit.name);
  await expect(pill).toHaveAttribute('href', `#/list?id=${kit.id}`);
  await expect(row(page, 'Hygiene Kit').locator('.pk-root-pill')).toHaveCount(0);
  expect((await pack.fetch(trip.id)).linked[0]).toMatchObject({ list_id: kit.id, root_id: top });
  // One level less: the comb is in a box that is directly at the top of the page.
  expect(await row(page, 'Comb').evaluate((r) => r.closest('.pk-box').parentElement.closest('.pk-box') === null)).toBe(true);
  // What else the list has at its top level is inside the same box, under a heading that says so.
  await expect(linked.locator('.pk-link-beside-head')).toHaveText(`Also on “${kit.name}”, not in Hygiene Kit`);
  expect(await linked.locator('.pk-list.pk-link-beside .row.entry').evaluateAll((rs) => rs.map((r) => r.dataset.name))).toEqual(['Camera']);
  expect(await rowNames(page)).toEqual(['Daypack', 'Socks', 'Hygiene Kit', 'Comb', 'Toothbrush', 'Camera']);

  // The kit itself has a status here like any linked entry.
  await row(page, 'Hygiene Kit').locator('.item-name').click();
  const patched = page.waitForResponse((r) => /\/api\/lists\/\d+\/linked\/\d+$/.test(r.url()) && r.request().method() === 'PATCH');
  await page.keyboard.press(pack.ref.statuses.find((s) => s.name === 'Packed').shortcut);
  await patched;
  await expect(row(page, 'Hygiene Kit').locator('.status-chip')).toHaveText('Packed');
  expect((await pack.fetch(kit.id)).entry('Hygiene Kit').status).toBe('In Storage Location');

  // Dragged by the kit's heading into the Daypack, the kit is a box straight inside it.
  const moved = () => page.waitForResponse((r) => /\/api\/lists\/\d+\/links\/\d+$/.test(r.url()) && r.request().method() === 'PATCH');
  let done = moved();
  await row(page, 'Hygiene Kit').locator('.item-name').dragTo(row(page, 'Daypack').locator('.item-name'));
  expect((await done).status()).toBe(200);
  await expect(box(page, 'Daypack').locator(linked)).toHaveCount(1);
  expect(await row(page, 'Comb').evaluate((r) => r.closest('.pk-box').parentElement.closest('.pk-box').dataset.box)).toBe(String(daypack));
  expect((await pack.fetch(trip.id)).linked[0]).toMatchObject({ parent_id: daypack });
  // Its link button: open, move, copy, unlink. Back to the top level with Move….
  await row(page, 'Hygiene Kit').locator('.item-name').click();
  await row(page, 'Hygiene Kit').locator('button.link-menu').click();
  await expect(page.locator('.link-menu-panel [role="menuitem"]')).toHaveText([`Open “${kit.name}”`, 'Move…', 'Make it a copy', 'Unlink']);
  await page.locator('.link-menu-panel [role="menuitem"]', { hasText: 'Move…' }).click();
  done = moved();
  await page.locator('.move-menu button', { hasText: 'Top level' }).click();
  await done;
  await expect(box(page, 'Daypack').locator(linked)).toHaveCount(0);
  await expect(linked).toHaveCount(1);

  // Without a container of its own again, the list is back in a box of its own.
  expect((await page.request.patch(`/api/lists/${kit.id}`, { data: { root_id: null } })).status()).toBe(200);
  await comeBack(page);
  await expect(linked).not.toHaveClass(/rooted/);
  await expect(linked.locator('.pk-link-head .pk-link-name')).toHaveText(kit.name);
  await expect(row(page, 'Hygiene Kit').locator('.pk-link-pill')).toHaveCount(0);
});
