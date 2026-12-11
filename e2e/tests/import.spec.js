// Importing other lists into a list (static/js/importlists.js; the ⋯ menu of
// a list): what they have and the list does not is added to it.
import { test, expect, openList, listMenu, row, rowNames, toast } from './helpers.js';

const source = (page, name) => page.locator('.modal.import-lists .source-opt', { hasText: name }).locator('input');

test('importing lists adds what they have and this list does not, and says so first', async ({ page, pack }) => {
  const tpl = await pack.list('Imp First', [
    ['Car', null], ['Blue Backpack', 'Car'], ['Socks', 'Blue Backpack', { quantity: 5, unit: 'pairs', status: 'Packed' }],
    ['Comb', 'Blue Backpack', { status: 'Packed' }], ['Camp Chair', 'Car', { status: 'Missing' }],
  ]);
  const plain = await pack.list('Imp Plain', [
    ['Daypack', null], ['Sun Hat', 'Daypack', { status: 'Packed' }], ['Socks', null, { quantity: 2, unit: 'pairs', notes: 'spare', status: 'Packed' }],
  ]);
  const trip = await pack.list('Imp Trip', [
    ['Blue Backpack', null, { status: 'Packed' }], ['Socks', 'Blue Backpack', { quantity: 3, unit: 'pairs', status: 'Missing' }], ['Sun Hat', null],
  ]);
  await openList(page, trip);
  await listMenu(page, 'Import other lists…');
  const dialog = page.locator('.modal.import-lists');
  await expect(dialog).toHaveAttribute('aria-label', `Import into “${trip.name}”`);
  const summary = dialog.locator('.import-summary');
  await expect(summary).toContainText('Tick the lists to import');
  // The list itself is not on offer.
  await expect(dialog.locator('.source-opt', { hasText: trip.name })).toHaveCount(0);
  // Nothing ticked: nothing happens.
  await dialog.locator('button.primary').click();
  await expect(toast(page)).toContainText('Tick at least one list');
  await expect(dialog).toBeVisible();

  // The first list adds the car, the comb and the chair; its socks in the backpack raise the ones here.
  await source(page, tpl.name).check();
  await expect(summary).toContainText('Adds 3 entries, and raises the quantity of 1 entry already here');
  await expect(summary).toContainText('What is added starts as “In Storage Location”');
  // The other list adds the daypack, the hat in it and the spare socks.
  await source(page, plain.name).check();
  await expect(summary).toContainText('Adds 6 entries, and raises the quantity of 1 entry already here to what the 2 lists have');
  await expect(summary).toContainText('What is already here stays where it is, with its status');
  // The preview changed nothing.
  expect((await pack.fetch(trip.id)).entries).toHaveLength(3);

  await dialog.locator('button.primary').click();
  await expect(dialog).toBeHidden();
  await expect(toast(page)).toContainText('Imported the 2 lists: 6 entries added, 1 quantity raised.');
  // The page shows the list as it now is, without a reload.
  await expect(row(page, 'Daypack')).toBeVisible();
  await expect(row(page, 'Car')).toBeVisible();
  expect(await rowNames(page)).toEqual(expect.arrayContaining(['Car', 'Camp Chair', 'Comb', 'Daypack', 'Blue Backpack']));

  const got = await pack.fetch(trip.id);
  expect(got.entries).toHaveLength(9);
  // What was here stays as it was: the backpack at the top level, its socks still missing, now five pairs.
  expect(got.entry('Blue Backpack')).toMatchObject({ id: trip.rows[0].id, container: null, status: 'Packed' });
  expect(got.entries.filter((e) => e.item === 'Blue Backpack')).toHaveLength(1);
  expect(got.entry('Socks', 'Blue Backpack')).toMatchObject({ id: trip.rows[1].id, quantity: 5, status: 'Missing' });
  expect(got.entry('Sun Hat', null)).toMatchObject({ id: trip.rows[2].id });
  // What the first list packs into the backpack went into it here. Whatever comes in starts at the default
  // status, not the one it had on the list it came from.
  expect(got.entry('Comb', 'Blue Backpack')).toMatchObject({ status: 'In Storage Location' });
  expect(got.entry('Camp Chair', 'Car')).toMatchObject({ status: 'In Storage Location' });
  expect(got.entry('Sun Hat', 'Daypack')).toMatchObject({ status: 'In Storage Location' });
  expect(got.entry('Socks', null, 'spare')).toMatchObject({ quantity: 2, status: 'In Storage Location' });
  // The lists imported are as they were.
  expect((await pack.fetch(tpl.id)).entries).toHaveLength(5);
  expect((await pack.fetch(plain.id)).entries).toHaveLength(3);

  // Importing them again: there is nothing left to bring in, and the dialog says so.
  await listMenu(page, 'Import other lists…');
  await source(page, tpl.name).check();
  await expect(summary).toContainText(`Nothing to add: this list already has everything that is on “${tpl.name}”`);
  await dialog.locator('button.primary').click();
  await expect(toast(page)).toContainText('Nothing to import');
  expect((await pack.fetch(trip.id)).entries).toHaveLength(9);
});

test('the import dialog can be left without changing anything', async ({ page, pack }) => {
  const other = await pack.list('Imp Other', [['Daypack', null], ['Comb', 'Daypack']]);
  const trip = await pack.list('Imp Stay', [['Sun Hat', null]]);
  await openList(page, trip);
  await listMenu(page, 'Import other lists…');
  const dialog = page.locator('.modal.import-lists');
  await source(page, other.name).check();
  await expect(dialog.locator('.import-summary')).toContainText('Adds 2 entries.');
  await dialog.locator('.modal-foot button', { hasText: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect((await pack.fetch(trip.id)).entries).toHaveLength(1);
  expect(await rowNames(page)).toEqual(['Sun Hat']);
});
