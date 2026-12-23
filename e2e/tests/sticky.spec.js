// Where a long list stands on the page (static/js/list/boxes.js): the headings
// of the container and compartment being read stay at the top while it is
// scrolled, as each user likes it; and a change to an entry does not scroll it.
import { test, expect, openList, listMenu, row, compartment, rowNames, selectedName, saved, toast } from './helpers.js';

// The preference is the user's, on the server, and every test here is the same user.
test.beforeEach(async ({ page, request }) => {
  await request.patch('/api/me/prefs', { data: { sticky_headings: true } });
  await page.setViewportSize({ width: 800, height: 700 }); // (one column of boxes)
});
test.afterEach(async ({ request }) => { await request.patch('/api/me/prefs', { data: { sticky_headings: true } }); });

/** A car with a daypack in it, whose main compartment is several pages long. */
const longList = (pack) => {
  const names = pack.ref.items.filter((i) => !i.is_container).slice(0, 30).map((i) => i.name);
  return pack.list('Long', [['Car', null], ['Daypack', 'Car'], ...names.map((n) => [n, 'Daypack', { compartment: 'Main' }])]);
};
const settled = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(null)))));
const scrollTo = async (page, y) => { await page.evaluate((v) => { document.querySelector('main').scrollTop = v; }, y); await settled(page); };
const scrolled = (page) => page.evaluate(() => document.querySelector('main').scrollTop);
const heading = (page) => compartment(page, 'Daypack', 'Main').locator('> .pk-comp-head');
/** The top and bottom of something, counted from the top of what <main> shows. */
const span = (loc) => loc.evaluate((e) => {
  const top = document.querySelector('main').getBoundingClientRect().top, r = e.getBoundingClientRect();
  return { top: r.top - top, bottom: r.bottom - top };
});
/** The row in the middle of the page. */
const middleRow = async (page) => {
  const name = await page.evaluate(() => {
    const m = document.querySelector('main').getBoundingClientRect();
    return [...document.querySelectorAll('.pack .row.entry:not(.container)')].find((r) => r.getBoundingClientRect().top > m.top + m.height / 2).dataset.name;
  });
  return row(page, name);
};

test('the headings of what is being read stay at the top, each under the one it is in', async ({ page, pack }) => {
  await openList(page, await longList(pack));
  await scrollTo(page, 600);
  const car = await span(row(page, 'Car')), bag = await span(row(page, 'Daypack')), main = await span(heading(page));
  expect(Math.abs(car.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(bag.top - car.bottom)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(main.top - bag.bottom)).toBeLessThanOrEqual(1.5);
  // They are what is on top there, and nothing shows through them.
  for (const h of [row(page, 'Car'), row(page, 'Daypack'), heading(page)]) {
    expect(await h.evaluate((e) => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); })).toBe(true);
    expect(await h.evaluate((e) => {
      const c = document.createElement('canvas').getContext('2d');
      c.fillStyle = getComputedStyle(e).backgroundColor;
      c.fillRect(0, 0, 1, 1);
      return c.getImageData(0, 0, 1, 1).data[3];
    })).toBe(255);
  }
  // A row the keys move to stops clear of them.
  await (await middleRow(page)).locator('.item-name').click();
  // (Eight rows up: far enough to scroll the page, and still among the compartment's rows in every browser.)
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowUp');
  const sel = await span(row(page, await selectedName(page)));
  expect(sel.top).toBeGreaterThanOrEqual((await span(heading(page))).bottom - 1);
  // Closed by its heading from far down, the daypack's heading is still on the page.
  await scrollTo(page, 600);
  await row(page, 'Daypack').locator('.caret').click();
  expect(await rowNames(page)).toEqual(['Car', 'Daypack']);
  expect((await span(row(page, 'Daypack'))).top).toBeGreaterThanOrEqual((await span(row(page, 'Car'))).bottom - 1.5);
});

test('whether headings stay is the user’s to say, from the ⋯ menu, and is remembered by the server', async ({ page, pack }) => {
  const list = await longList(pack);
  await openList(page, list);
  const view = page.locator('.pack');
  await expect(view).toHaveClass(/sticky/);
  const prefSaved = () => page.waitForResponse((r) => r.url().endsWith('/api/me/prefs') && r.request().method() === 'PATCH');
  let done = prefSaved();
  await listMenu(page, 'Let headings scroll away');
  await done;
  await expect(view).not.toHaveClass(/sticky/);
  await scrollTo(page, 600);
  expect((await span(row(page, 'Car'))).bottom).toBeLessThan(0);
  await page.reload();
  await expect(row(page, 'Car')).toBeAttached();
  await expect(view).not.toHaveClass(/sticky/);
  // Refused by the server, it is as it was.
  await page.route('**/api/me/prefs', (r) => r.fulfill({ status: 500, json: { error: 'not today' } }));
  await listMenu(page, 'Keep headings at the top');
  await expect(toast(page)).toContainText('Not today');
  await expect(view).not.toHaveClass(/sticky/);
  await page.unroute('**/api/me/prefs');
  done = prefSaved();
  await listMenu(page, 'Keep headings at the top');
  await done;
  await expect(view).toHaveClass(/sticky/);
});

for (const sticky of [true, false]) {
  test(`changing a status leaves the entry where it is on the page (headings ${sticky ? 'staying' : 'scrolling away'})`, async ({ page, pack, request }) => {
    await request.patch('/api/me/prefs', { data: { sticky_headings: sticky } });
    await openList(page, await longList(pack));
    await scrollTo(page, 600);
    const entry = await middleRow(page);
    await entry.locator('.item-name').click();
    const at = await scrolled(page), y = (await span(entry)).top;
    const stays = async () => {
      await settled(page);
      expect(Math.abs((await scrolled(page)) - at)).toBeLessThanOrEqual(1);
      expect(Math.abs((await span(entry)).top - y)).toBeLessThanOrEqual(1);
    };
    // By its key.
    let done = saved(page);
    await page.keyboard.press('p');
    await done;
    await expect(entry).toHaveAttribute('data-status', String(pack.statusId('Packed')));
    await stays();
    // The status it has already.
    await page.keyboard.press('p');
    await stays();
    // From the menu under its chip.
    await entry.locator('.status-chip').click();
    done = saved(page);
    await page.locator('.status-menu button', { hasText: 'Missing' }).click();
    await done;
    await expect(entry).toHaveAttribute('data-status', String(pack.statusId('Missing')));
    await stays();
    // Every entry at once.
    await listMenu(page, 'Give every entry a status');
    done = saved(page, 'POST');
    await page.locator('.status-pick .status-chip', { hasText: 'Packed' }).click();
    await done;
    await expect(entry).toHaveAttribute('data-status', String(pack.statusId('Packed')));
    await stays();
  });
}

test('with several columns of boxes a status changed far down does not scroll the page either', async ({ page, pack }) => {
  await page.setViewportSize({ width: 1500, height: 500 });
  const names = pack.ref.items.filter((i) => !i.is_container).slice(0, 30).map((i) => i.name);
  const bags = ['Blue Backpack', 'Daypack', 'Suitcase, Large'];
  const list = await pack.list('Columns', [...bags.map((b) => [b, null]), ...bags.flatMap((b) => names.map((n) => [n, b]))]);
  await openList(page, list);
  await scrollTo(page, 300);
  const at = await scrolled(page);
  expect(at).toBeGreaterThan(50);
  const id = await page.evaluate(() => {
    const m = document.querySelector('main').getBoundingClientRect();
    return [...document.querySelectorAll('.pack .row.entry:not(.container)')].find((r) => r.getBoundingClientRect().top > m.top + m.height / 2).dataset.id;
  });
  const entry = page.locator(`.pack .row.entry[data-id="${id}"]`);
  await entry.locator('.item-name').click();
  const done = saved(page);
  await page.keyboard.press('p');
  await done;
  await settled(page);
  expect(Math.abs((await scrolled(page)) - at)).toBeLessThanOrEqual(1);
});
