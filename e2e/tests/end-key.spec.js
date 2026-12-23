// End and Ctrl+End on a list (static/js/list/boxes.js, "the end of where the
// selection is"): the last row of the compartment the selected entry is in,
// and of its container.
import { test, expect, openList, row, rowNames, selectedName } from './helpers.js';

const TRIP = [
  ['Car', null],
  ['Camp Bin', 'Car'], ['Camp Stove', 'Camp Bin'],
  ['Daypack', 'Car'],
  ['Hygiene Kit', 'Daypack', { compartment: 'Main' }], ['Comb', 'Hygiene Kit'], ['Toothbrush', 'Hygiene Kit'],
  ['Camera', 'Daypack', { compartment: 'Main' }], ['Headlamp', 'Daypack', { compartment: 'Main' }],
  ['Passport', 'Daypack', { compartment: 'Front Pocket' }], ['Sun Hat', 'Daypack', { compartment: 'Front Pocket' }],
  ['Socks', 'Daypack'],
  ['Frisbee', null],
];

test('End goes to the end of the compartment the selection is in, Ctrl+End to the end of its container', async ({ page, pack }) => {
  await openList(page, await pack.list('Ends', TRIP));
  expect(await rowNames(page)).toEqual(['Car', 'Camp Bin', 'Camp Stove', 'Daypack', 'Hygiene Kit', 'Comb', 'Toothbrush', 'Camera', 'Headlamp',
    'Passport', 'Sun Hat', 'Socks', 'Frisbee']);
  /** Select an entry with the mouse, press the key, and say which entry is then selected. */
  const from = async (name, key) => {
    await row(page, name).locator('.item-name').click();
    expect(await selectedName(page)).toBe(name);
    await page.keyboard.press(key);
    return selectedName(page);
  };
  // In a compartment: its last row, and there it stays.
  expect(await from('Camera', 'End')).toBe('Headlamp');
  await page.keyboard.press('End');
  expect(await selectedName(page)).toBe('Headlamp');
  expect(await from('Passport', 'End')).toBe('Sun Hat');
  // A container is in the compartment it was put in, not in itself.
  expect(await from('Hygiene Kit', 'End')).toBe('Headlamp');
  // In no compartment: with the others of the container that are in none.
  expect(await from('Socks', 'End')).toBe('Socks');
  expect(await from('Comb', 'End')).toBe('Toothbrush');
  // (The car has no compartments: the daypack is with the camp bin, and the end is the last row inside them.)
  expect(await from('Daypack', 'End')).toBe('Socks');
  expect(await from('Camp Stove', 'End')).toBe('Camp Stove');

  // With Ctrl: the last row of the container, whichever compartment that is in.
  expect(await from('Camera', 'Control+End')).toBe('Socks');
  expect(await from('Passport', 'Control+End')).toBe('Socks');
  expect(await from('Comb', 'Control+End')).toBe('Toothbrush');
  expect(await from('Camp Stove', 'Control+End')).toBe('Camp Stove');
  expect(await from('Camp Bin', 'Control+End')).toBe('Socks');

  // At the top level both are the last row of the list, as End is with nothing selected.
  expect(await from('Car', 'End')).toBe('Frisbee');
  expect(await from('Car', 'Control+End')).toBe('Frisbee');
  await page.keyboard.press('Escape');
  expect(await selectedName(page)).toBe('');
  await page.keyboard.press('End');
  expect(await selectedName(page)).toBe('Frisbee');
});

test('End typed into a text box is the box’s own key', async ({ page, pack }) => {
  await openList(page, await pack.list('Ends typed', TRIP));
  await row(page, 'Camera').locator('.item-name').click();
  await page.keyboard.press('Enter');
  await expect(row(page, 'Camera').locator('.qty-input')).toBeFocused();
  await page.keyboard.press('Control+End');
  expect(await selectedName(page)).toBe('Camera');
});
