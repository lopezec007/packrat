// Shared by the specs: making lists through the API, finding things on the
// page, and cleaning up afterwards. Every test builds the lists it works on
// (with a random suffix in the name) from the demo library, so the tests do
// not depend on one another or on the demo lists staying as they are.
import { test as base, expect } from '@playwright/test';

export { expect };
export const uid = () => Math.random().toString(36).slice(2, 8);

/**
 * `test` with two additions: page errors fail the test, and `pack` (below)
 * removes what it made when the test ends.
 */
export const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await use(page);
    expect(errors, 'uncaught errors on the page').toEqual([]);
  },
  pack: async ({ request }, use) => {
    const made = { lists: [], rows: [] }; // rows: [table, id] of library/settings rows
    const ref = await (await request.get('/api/ref')).json();
    const itemId = (name) => {
      const it = ref.items.find((i) => i.name === name);
      if (!it) throw new Error(`no demo item named ${name}`);
      return it.id;
    };
    /** A compartment of a (demo) container by name: compartmentId('Blue Backpack', 'Main'). */
    const compartmentId = (item, name) => {
      const c = ref.compartments.find((x) => x.item_id === itemId(item) && x.name === name);
      if (!c) throw new Error(`${item} has no compartment named ${name}`);
      return c.id;
    };
    const statusId = (name) => {
      const s = ref.statuses.find((x) => x.name === name);
      if (!s) throw new Error(`no status named ${name}`);
      return s.id;
    };
    const api = {
      ref, itemId, statusId, compartmentId,
      /**
       * Make a list. entries: [[item, container | null, {quantity, unit, status, notes, compartment}], ...],
       * containers before what goes inside them. Returns {id, name, row(item, container)}.
       */
      async list(prefix, entries = [], { template = false } = {}) {
        const name = `${prefix} ${uid()}`;
        const res = await request.post('/api/lists', { data: { name, is_template: template } });
        expect(res.status(), await res.text()).toBe(201);
        const list = await res.json();
        made.lists.push(list.id);
        const rows = [];
        for (const [item, container, opts = {}] of entries) {
          const r = await request.post(`/api/lists/${list.id}/contents`, { data: {
            item_id: itemId(item), container_id: container ? itemId(container) : null,
            compartment_id: opts.compartment ? compartmentId(container, opts.compartment) : null,
            quantity: opts.quantity ?? 1, unit: opts.unit ?? null, notes: opts.notes ?? null,
            status_id: opts.status ? statusId(opts.status) : undefined,
          } });
          expect(r.status(), `${item}: ${await r.text()}`).toBe(201);
          rows.push({ item, container: container ?? null, ...(await r.json()) });
        }
        return { id: list.id, name, rows };
      },
      /** The list as the server has it now, with item names resolved. */
      async fetch(listId) {
        const fresh = await (await request.get('/api/ref')).json();
        const names = new Map(fresh.items.map((i) => [i.id, i.name]));
        const statuses = new Map(fresh.statuses.map((s) => [s.id, s.name]));
        const compartments = new Map(fresh.compartments.map((c) => [c.id, c.name]));
        const d = await (await request.get(`/api/lists/${listId}`)).json();
        d.entries = d.contents.map((c) => ({ ...c, item: names.get(c.item_id), container: c.container_id == null ? null : names.get(c.container_id), compartment: c.compartment_id == null ? null : compartments.get(c.compartment_id), status: statuses.get(c.status_id) }));
        // (notes: undefined for any, null for none.)
        d.entry = (item, container, notes) => d.entries.find((e) => e.item === item && (container === undefined || e.container === container) && (notes === undefined || e.notes === notes));
        return d;
      },
      /** Remember a list made through the UI, so it is deleted afterwards. */
      async trackListByName(name) {
        const lists = await (await request.get('/api/lists')).json();
        const l = lists.find((x) => x.name === name);
        if (l) made.lists.push(l.id);
        return l;
      },
      /** Remember a library or settings row made through the UI: track('items', 'Kite'). */
      async track(table, name) {
        const rows = await (await request.get(`/api/ref/${table}`)).json();
        const r = rows.find((x) => x.name === name);
        if (r) made.rows.push([table, r.id]);
        return r;
      },
      async createRef(table, data) {
        const res = await request.post(`/api/ref/${table}`, { data });
        expect(res.status(), await res.text()).toBe(201);
        const row = await res.json();
        made.rows.push([table, row.id]);
        return row;
      },
    };
    await use(api);
    for (const id of made.lists) await request.delete(`/api/lists/${id}`);
    // Items before the categories they use; the items made last first (a place
    // cannot go while something made after it is still stored in it).
    const order = { compartments: 0, items: 1, statuses: 2, item_categories: 3, list_categories: 4 };
    const rows = made.rows.map((r, i) => [...r, i]).sort((a, b) => order[a[0]] - order[b[0]] || b[2] - a[2]);
    for (const [table, id] of rows) await request.delete(`/api/ref/${table}/${id}`);
  },
});

/** Open a list and wait for it to be drawn. */
export async function openList(page, list) {
  await page.goto(`/#/list?id=${list.id}`);
  await expect(page.locator('.list-switch')).toHaveValue(String(list.id));
  await expect(page.locator('.pack > *').first()).toBeVisible();
}

/** An entry's row by item name: a container's heading, or an item in a list (the first one, when the item is on the list more than once). */
export const row = (page, name) => page.locator(`.pack .row.entry[data-name="${name}"]`).first();
/** An entry's row by its id (one of several of the same item: pack.list's rows[i].id). */
export const rowById = (page, id) => page.locator(`.pack .row.entry[data-id="${id}"]`);
/** A container's box (its heading and everything inside it) by item name. */
export const box = (page, name) => row(page, name).locator('xpath=..');
/** The names of the rows in view, in reading order. */
export const rowNames = (page) => page.locator('.pack .row.entry:not(.new)').evaluateAll((els) => els.map((e) => e.dataset.name));
/** The name of the selected entry ('' when nothing is selected). */
export const selectedName = (page) => page.evaluate(() => document.querySelector('.pack .row.selected')?.dataset.name ?? '');
/** A compartment's section inside its container's box, by the container's and the compartment's names. */
export const compartment = (page, container, name) => box(page, container).locator(`:scope > .pk-body > .pk-boxes > .pk-col > .pk-comp[data-name="${name}"]`);
/** Choose an entry of the list's ⋯ menu. */
export async function listMenu(page, label) {
  await page.locator('#btn-list-menu').click();
  await page.locator('.menu button', { hasText: label }).click();
}
export const toast = (page) => page.locator('#toast');

/**
 * Open an entry's Move menu. Its button is only there in the phone layout (anywhere else an entry is moved by
 * dragging it), so the page is made that narrow to press it, and put back once the menu is open (which it
 * stays).
 */
export async function moveMenu(page, entry) {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 700, height: size.height });
  await entry.locator('.item-name').click(); // selected: on a phone that is what shows an entry's buttons
  await entry.locator('button.move').click();
  await expect(page.locator('.move-menu')).toBeVisible();
  await page.setViewportSize(size);
  await expect(page.locator('.move-menu')).toBeVisible();
}
/**
 * How far anything runs off the side, in pixels (0 or less: nothing does). The page scrolls inside <main>
 * (Burrow's frame), so that is measured as well as the window.
 */
export const sideways = (page) => page.evaluate(() => {
  const main = document.querySelector('main');
  return Math.max(document.documentElement.scrollWidth - window.innerWidth, main ? main.scrollWidth - main.clientWidth : 0);
});
/** Resolves when the next change to a list entry has been answered. */
export const saved = (page, method = 'PATCH') => page.waitForResponse((r) => /\/api\/(contents|lists)\//.test(r.url()) && r.request().method() === method);
