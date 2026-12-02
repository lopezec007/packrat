// Under a prefix. Behind the Burrow portal Packrat is not at / but at
// /packrat/, and it does not know: every link, script, stylesheet and API
// request is relative (static/index.html, static/js/api.js). prefix-proxy.js
// mounts the app at /packrat/ the way the portal does (the prefix stripped,
// nothing rewritten), answers the two portal addresses the title bar uses,
// and answers 404 to anything else outside the prefix, so a single address
// written with a leading slash shows up here as a failed request.
import { test, expect } from '@playwright/test';

const BASE = () => process.env.PACKRAT_E2E_PREFIX_BASE;
const PREFIX = '/packrat/';

test('served under /packrat/, every request stays under it and nothing fails', async ({ page }) => {
  const requests = [], failed = [], errors = [];
  // The one address above the prefix is the title bar's question to the portal ("../api/session").
  const portalProbe = (url) => new URL(url).pathname === '/api/session';
  page.on('request', (r) => { if (!r.url().startsWith('data:') && !r.url().startsWith('blob:')) requests.push(r.url()); });
  // (A request cut short by going on to the next page is not a failure.)
  page.on('requestfailed', (r) => { if (!/ERR_ABORTED|NS_BINDING_ABORTED/.test(r.failure()?.errorText || '')) failed.push(`${r.method()} ${r.url()}: ${r.failure()?.errorText}`); });
  page.on('response', (r) => { if (r.status() >= 400) failed.push(`${r.status()} ${r.request().method()} ${r.url()}`); });
  page.on('pageerror', (e) => errors.push(String(e.stack || e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()} (${m.location().url})`); });

  // Without the trailing slash the proxy (like the portal) redirects to it.
  await page.goto(`${BASE()}/packrat`);
  await expect(page).toHaveURL(`${BASE()}${PREFIX}#/lists`);
  await expect(page.locator('#user-menu')).toHaveText('Alex');
  await expect(page.locator('#app-version')).toHaveText(/^v\d+\.\d+\.\d+$/);
  await expect(page.locator('.lists-table .row[data-name="Paris 2027"]')).toBeVisible();

  // A list opens from its name, and stays under the prefix.
  await page.locator('.lists-table .row[data-name="Paris 2027"] .list-link').click();
  await expect(page.locator('.pack .row.entry').first()).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(PREFIX);
  const listHash = new URL(page.url()).hash;

  // Each page, and something on it that only shows once its data has arrived.
  const PAGES = [
    ['lists', '.lists-table .row[data-name]'],
    [listHash.slice(2), '.pack .row.entry'],
    ['library', '.ref-table .row[data-name="Blue Backpack"]'],
    ['library?section=item-categories', '.ref-table .row[data-name="Clothing"]'],
    ['library?section=items', '.ref-table .row[data-name="Hall Closet"]'], // (a place to store things is an item)
    ['settings', '.ref-table .row[data-name="Packed"]'],
  ];
  for (const [route, ready] of PAGES) {
    await page.goto(`${BASE()}${PREFIX}#/${route}`);
    await expect(page.locator(ready).first(), route).toBeVisible();
    expect(new URL(page.url()).pathname, route).toBe(PREFIX);
  }
  // Moving between pages by the title bar's own links stays inside too.
  await page.locator('#nav a', { hasText: 'Library' }).click();
  await expect(page.locator('.settings-layout')).toBeVisible();
  await page.locator('#btn-settings').click();
  await expect(page.locator('.keys-card')).toBeVisible();
  await page.locator('.brand').click();
  await expect(page.locator('.lists-table')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(PREFIX);

  // A change made through the page: the API is reached under the prefix as well.
  await page.goto(`${BASE()}${PREFIX}#/library?section=item-categories`);
  await page.locator('#btn-add').click();
  const name = `Prefix ${Math.random().toString(36).slice(2, 8)}`;
  await page.locator('.ref-table .row.new [data-col="name"] input').fill(name);
  const saved = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === `${PREFIX}api/ref/item_categories`);
  await page.locator('.ref-table .row.new button.save').click();
  const category = await (await saved).json();
  await expect(page.locator(`.ref-table .row[data-name="${name}"]`)).toBeVisible();
  expect((await page.request.delete(`${BASE()}${PREFIX}api/ref/item_categories/${category.id}`)).status()).toBe(204);

  // The portal is there: the Burrow button lists the apps (this one marked) and leads home,
  // and the user menu leads to the portal's account page and logs out there.
  await page.locator('#btn-burrow').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Burrow home', 'Packrat', /^Squirrel/]);
  await expect(page.locator('.menu [aria-current="true"]')).toHaveText('Packrat');
  await expect(page.getByRole('menuitem', { name: 'Burrow home' })).toHaveAttribute('href', `${BASE()}/`);
  await page.keyboard.press('Escape');
  await page.locator('#user-menu').click();
  await expect(page.getByRole('menuitem')).toHaveText(['Account…', 'Log out']);
  await expect(page.getByRole('menuitem', { name: 'Account…' })).toHaveAttribute('href', `${BASE()}/#/account`);
  await page.keyboard.press('Escape');

  // (the test's own first address, /packrat without the slash, is the redirect checked above)
  const outside = requests.filter((u) => !new URL(u).pathname.startsWith(PREFIX) && new URL(u).pathname !== '/packrat' && !portalProbe(u));
  expect(outside, 'requests outside /packrat/').toEqual([]);
  expect(requests.filter((u) => new URL(u).pathname.startsWith(`${PREFIX}_ui/`)).length, 'the shared front end comes from under the prefix').toBeGreaterThan(5);
  expect(requests.some((u) => new URL(u).pathname === `${PREFIX}api/me`)).toBe(true);
  expect(failed).toEqual([]);
  expect(errors).toEqual([]);

  // Logging out is the portal's: the title bar asks it to, and goes there.
  await page.locator('#user-menu').click();
  const loggedOut = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/auth/logout');
  await page.getByRole('menuitem', { name: 'Log out' }).click();
  expect((await loggedOut).status()).toBe(204);
  await expect(page.locator('#portal')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
});
