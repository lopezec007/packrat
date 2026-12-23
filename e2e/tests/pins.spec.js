// Pinned lists (static/js/pages/lists.js): each user's own, kept at the top
// of the Lists page.
import { test, expect, uid, toast } from './helpers.js';

const listRow = (page, name) => page.locator(`.lists-table .row[data-name="${name}"]`);
const pin = (page, name) => listRow(page, name).locator('button.pin');
const pinSaved = (page, method) => page.waitForResponse((r) => /\/api\/lists\/\d+\/pin$/.test(r.url()) && r.request().method() === method);
/** The names under "Pinned", and all the names below it. */
const groups = (page) => page.locator('.lists-table > .row:not(.header)').evaluateAll((rows) => {
  const out = { pinned: [], rest: [] };
  let at = out.rest;
  for (const r of rows) {
    if (r.classList.contains('cat-row')) at = r.dataset.group === 'pinned' ? out.pinned : out.rest;
    else at.push(r.dataset.name);
  }
  return out;
});

test('a list is pinned to the top and unpinned; pinned lists are by name and are not repeated below', async ({ page, pack }) => {
  const b = await pack.list('Aa Pin B'), a = await pack.list('Aa Pin A');
  await page.goto('/#/lists');
  await expect(pin(page, b.name)).toHaveAttribute('aria-pressed', 'false');
  await expect(pin(page, b.name)).toHaveAttribute('aria-label', `Pin ${b.name} to the top`);
  for (const l of [b, a]) {
    const done = pinSaved(page, 'PUT');
    await pin(page, l.name).click();
    await done;
    await expect(pin(page, l.name)).toHaveAttribute('aria-pressed', 'true');
  }
  const both = [a.name, b.name].sort();
  let now = await groups(page);
  expect(now.pinned.filter((n) => both.includes(n))).toEqual(both);
  expect(now.rest.filter((n) => both.includes(n))).toEqual([]);
  await expect(page.locator('.lists-table > .row').nth(1)).toHaveAttribute('data-group', 'pinned');
  await expect(pin(page, a.name)).toBeFocused(); // the button that was pressed, wherever its row has gone
  // The server keeps it.
  await page.reload();
  await expect(pin(page, b.name)).toHaveAttribute('aria-pressed', 'true');
  // The filter is for the pinned ones too: a group with nothing in it is not shown.
  await page.locator('.filter-box').fill(a.name);
  await expect(page.locator('.lists-table .row[data-name]')).toHaveCount(1);
  await expect(page.locator('.lists-table .group-row')).toHaveText([/^Pinned/]);
  await page.locator('.filter-box').fill('park day');
  await expect(page.locator('.lists-table .row[data-group="pinned"]')).toHaveCount(0);
  await page.locator('.filter-box').fill('');
  const done = pinSaved(page, 'DELETE');
  await pin(page, a.name).click();
  await done;
  await expect(pin(page, a.name)).toHaveAttribute('aria-pressed', 'false');
  now = await groups(page);
  expect(now.pinned).not.toContain(a.name);
  expect(now.rest).toContain(a.name);
});

test('a pin the server refuses changes nothing, and says why', async ({ page, pack }) => {
  const list = await pack.list(`Pin No ${uid()}`);
  await page.route(/\/api\/lists\/\d+\/pin$/, (r) => r.fulfill({ status: 500, json: { error: 'no room for pins' } }));
  await page.goto('/#/lists');
  await pin(page, list.name).click();
  await expect(toast(page)).toContainText('No room for pins');
  await expect(pin(page, list.name)).toHaveAttribute('aria-pressed', 'false');
});
