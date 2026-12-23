// The title bar and the page around it are Burrow's (the shared front end
// under _ui/): the same in every app. These tests are about how Packrat sits
// in it: who the user is, what the bar holds, and that the pages keep their
// shape under it at a desk and on a phone.
import { test, expect, openList, sideways } from './helpers.js';

const TRIP = [
  ['Blue Backpack', null], ['Toothbrush', 'Blue Backpack'], ['Phone Charger', 'Blue Backpack'],
  ['Passport', null], ['Rain Jacket', null],
];

test('the title bar is Burrow\'s: the way home, the rat, the pages, the version, the gear and the user', async ({ page, request }) => {
  const me = await (await request.get('/api/me')).json();
  expect(me).toEqual({ user: { id: expect.any(Number), name: 'Alex', color: '#4e79a7', is_admin: true }, prefs: { sticky_headings: true } });

  await page.goto('/');
  await expect(page).toHaveURL(/#\/lists$/);
  await expect(page).toHaveTitle('Lists · Packrat');
  // Left to right, on one line.
  const ids = ['#btn-burrow', '.brand', '#nav', '#toolbar', '#app-version', '#btn-settings', '#user-menu'];
  const boxes = [];
  for (const id of ids) {
    await expect(page.locator(`.topbar ${id}`), id).toBeVisible();
    boxes.push(await page.locator(`.topbar ${id}`).boundingBox());
  }
  for (let i = 1; i < boxes.length; i++) expect(boxes[i].x, ids[i]).toBeGreaterThanOrEqual(boxes[i - 1].x + boxes[i - 1].width - 1);
  expect((await page.locator('.topbar').boundingBox()).height).toBeLessThan(60);
  await expect(page.locator('.brand')).toHaveText('Packrat');
  await expect(page.locator('.brand')).toHaveAttribute('title', /Packing Assistant/);
  await expect(page.locator('.brand svg.brand-rat')).toBeVisible();
  await expect(page.locator('#nav a')).toHaveText(['Lists', 'Library']);
  await expect(page.locator('#app-version')).toHaveText(/^v\d+\.\d+\.\d+$/);
  await expect(page.locator('#app-version')).toHaveAttribute('title', /^Packrat \d+\.\d+\.\d+, released \d{4}-\d\d-\d\d/);
  await expect(page.locator('#user-menu')).toHaveText('Alex');
  await expect(page.locator('body')).toHaveAttribute('data-app', 'packrat');

  // The same stylesheets as every Burrow app, before Packrat's own (the server stamps each address with its version).
  const sheets = await page.locator('link[rel="stylesheet"]').evaluateAll((ls) => ls.map((l) => l.getAttribute('href').replace(/\?v=\w+$/, '')));
  expect(sheets).toEqual(['_ui/css/tokens.css', '_ui/css/base.css', 'css/app.css', 'css/config.css', 'css/lists.css', 'css/list.css', 'css/library.css']);

  // With no portal in front (development), the Burrow menu says so.
  await page.locator('#btn-burrow').click();
  await expect(page.locator('.menu')).toContainText('Burrow is not running here');
  await page.keyboard.press('Escape');

  // The gear is Settings; the brand is the way back to the lists.
  await page.locator('#btn-settings').click();
  await expect(page).toHaveURL(/#\/settings$/);
  await expect(page.locator('#btn-settings')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.keys-card')).toBeVisible();
  await page.locator('.brand').click();
  await expect(page.locator('.lists-table')).toBeVisible();
});

test('the title bar stays put, and table headers pin just under it', async ({ page }) => {
  await page.setViewportSize({ width: 1300, height: 500 });
  await page.goto('/#/library');
  await expect(page.locator('.ref-table .row[data-name="Blue Backpack"]')).toBeVisible();
  const bar0 = await page.locator('.topbar').boundingBox();
  // The page scrolls inside <main>, under the bar (Burrow's frame): the window itself never scrolls.
  await page.locator('main').hover();
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.evaluate(() => document.querySelector('main').scrollTop)).toBeGreaterThan(300);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  const bar = await page.locator('.topbar').boundingBox();
  expect(bar.y).toBe(0);
  expect(bar.height).toBe(bar0.height);
  const head = await page.locator('.ref-table .row.header').boundingBox();
  expect(head.y).toBeGreaterThanOrEqual(bar.height);
  expect(head.y).toBeLessThan(bar.height + 30);
  // Rows pass under the header band, not over it or between it and the bar.
  const covered = await page.evaluate(() => {
    const h = document.querySelector('.ref-table .row.header').getBoundingClientRect();
    const at = document.elementFromPoint(h.left + 40, h.top + h.height / 2);
    return !!at.closest('.row.header');
  });
  expect(covered).toBe(true);
});

test('on a phone the bar wraps onto lines of its own and nothing spills sideways', async ({ page, pack }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  const noOverflow = async (what) => expect(await sideways(page), what).toBeLessThanOrEqual(0);

  await page.goto('/#/lists');
  await expect(page.locator('.lists-table .row[data-name]').first()).toBeVisible();
  const bar = await page.locator('.topbar').boundingBox();
  expect(bar.x).toBe(0);
  expect(bar.width).toBe(400);
  await expect(page.locator('#user-menu')).toBeInViewport();
  await expect(page.locator('#btn-settings')).toBeInViewport();
  await expect(page.locator('.brand svg.brand-rat')).toBeVisible();
  await noOverflow('lists');
  // The content starts under the bar, however many lines it took.
  const first = await page.locator('.lists-table').boundingBox();
  expect(first.y).toBeGreaterThanOrEqual(bar.y + bar.height);

  const list = await pack.list('Phone', TRIP);
  await openList(page, list);
  await expect(page.locator('.pack .row.entry[data-name="Toothbrush"]')).toBeVisible();
  await expect(page.locator('.list-switch')).toBeInViewport();
  await expect(page.locator('#btn-list-menu')).toBeInViewport();
  await noOverflow('a list');
  const top = await page.locator('.topbar').boundingBox();
  const pack0 = await page.locator('.pack').boundingBox();
  expect(pack0.y).toBeGreaterThanOrEqual(top.y + top.height);

  await page.goto('/#/settings');
  await expect(page.locator('.keys-card')).toBeVisible();
  await expect(page.locator('#btn-add')).toBeInViewport();
});
