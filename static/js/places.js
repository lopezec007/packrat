// The control that says where an item is stored when it is not in use: a
// button that shows the places picked ("Garage Shelf A, Suitcase › Mesh
// Pocket", or "Nowhere") and opens a searchable list of them. Used by the
// Library's items table and the add-item dialog.
//
//   const p = placesPicker({label: 'Stored in', item: () => id | null, onDone(places) {}});
//   p.el           the button to insert
//   p.value        the places picked: [{container_id, compartment_id}], by the containers' names (as the server lists them)
//   p.set(places)  show these (no onDone)
//
// The choices are every container but the item itself and what is stored in
// it, directly or further down (it cannot be stored in those: the server
// refuses circles), grouped by category, each with its compartments under
// it. A container is ticked for "in it", or one of its compartments for "in
// that compartment of it": an item is stored in a container once, in one of
// its compartments at most, so ticking a compartment unticks the others of
// the same container (and unticking it leaves the item in the container).
// There is a None to clear the lot, but no All: storing an item everywhere
// at once is never what is meant. onDone is called once the list is closed,
// if what is picked changed: a live row saves then, not on every tick.

import { ref, nameOf, placesIn, placesOf, placeName, compartmentsOf, categoryIcon, ownerChip } from './state.js';
import { el, byText, fold } from './util.js';
import { popover, closePopover } from './widgets.js';

/** The items stored in `id`, directly or in something stored there. */
function storedUnder(id) {
  const under = new Set();
  const walk = (place) => {
    for (const it of ref.items) {
      if (!under.has(it.id) && placesIn(it).some((p) => p.container_id === place)) { under.add(it.id); walk(it.id); }
    }
  };
  if (id != null) walk(id);
  return under;
}

/** The places an item can be stored in, for the picker: [{item, label, group, hint, compartments}], by category then name. */
export function placeOptions(itemId = null) {
  const out = storedUnder(itemId);
  return ref.items
    .filter((it) => it.is_container && it.id !== itemId && !out.has(it.id))
    .map((it) => {
      const where = placesOf(it);
      return { item: it, label: it.name, group: nameOf('item_categories', it.item_category_id), hint: where.length ? `in ${where.join(', ')}` : '', compartments: compartmentsOf(it.id) };
    })
    .sort((a, b) => byText(a.group, b.group) || byText(a.label, b.label));
}

/** Places in the server's order: by the container's name. */
const ordered = (places) => [...places].sort((a, b) => byText(nameOf('items', a.container_id), nameOf('items', b.container_id)) || a.container_id - b.container_id);
const keyOf = (places) => JSON.stringify(ordered(places).map((p) => [p.container_id, p.compartment_id ?? null]));

export function placesPicker({ label = 'Stored in', item = () => null, onDone }) {
  let value = [];
  let close = null; // the open list's close function
  const text = el('span', { class: 'places-text' });
  const btn = el('button', { type: 'button', class: 'multi-btn places-btn', 'aria-haspopup': 'true', 'aria-label': label }, text);

  function paint() {
    const names = ordered(value).map(placeName).filter(Boolean);
    text.textContent = names.length ? names.join(', ') : 'Nowhere';
    text.classList.toggle('muted', !names.length);
    btn.title = names.length ? `${label}: ${names.join(', ')}` : `${label}: nowhere yet (click to choose)`;
  }

  const placeOf = (container) => value.find((p) => p.container_id === container);
  /** In the container (compartment null), in one of its compartments, or (undefined) not in it. */
  function put(container, compartment) {
    value = value.filter((p) => p.container_id !== container);
    if (compartment !== undefined) value.push({ container_id: container, compartment_id: compartment });
    paint();
  }

  function open() {
    const options = placeOptions(item());
    const before = keyOf(value);
    const search = el('input', { type: 'search', class: 'multi-search', placeholder: `Search ${label.toLowerCase()}…`, 'aria-label': `Search ${label.toLowerCase()}` });
    const list = el('div', { class: 'multi-list' });
    const tick = (labelText, checked, onToggle, cls, title, lead = null, hint = '') => {
      const box = el('input', { type: 'checkbox', checked, onChange: () => { onToggle(box.checked); render(); } });
      return el('label', { class: `multi-opt${cls ? ` ${cls}` : ''}`, title }, box, lead, el('span', {}, labelText), hint ? el('span', { class: 'combo-hint' }, hint) : null);
    };
    function render() {
      const words = fold(search.value).split(/\s+/).filter(Boolean);
      const has = (s) => words.every((w) => s.includes(w));
      list.replaceChildren();
      let lastGroup = null;
      let shown = 0;
      for (const o of options) {
        const whole = has(fold(`${o.label} ${o.group} ${o.hint}`));
        const parts = o.compartments.filter((c) => whole || has(fold(`${o.label} ${o.group} ${c.name}`)));
        if (!whole && !parts.length) continue;
        shown++;
        if (o.group !== lastGroup) { list.append(el('div', { class: 'multi-group' }, o.group)); lastGroup = o.group; }
        const at = placeOf(o.item.id);
        list.append(tick(o.label, !!at, (on) => put(o.item.id, on ? (at?.compartment_id ?? null) : undefined),
          'container', o.label, [categoryIcon(o.item.item_category_id), ownerChip(o.item)], o.hint));
        for (const c of parts) {
          list.append(tick(c.name, at?.compartment_id === c.id, (on) => put(o.item.id, on ? c.id : null),
            'compartment', `${o.label} › ${c.name}`));
        }
      }
      if (!shown) list.append(el('div', { class: 'combo-empty' }, 'No matches'));
    }
    search.addEventListener('input', render);
    const panel = el('div', { class: 'multi-panel places-panel' },
      search,
      el('div', { class: 'multi-actions' },
        el('button', { type: 'button', title: 'Stored nowhere', onClick: () => { value = []; paint(); render(); } }, 'None')),
      list);
    render();
    close = popover(btn, panel, {
      align: 'left',
      onClose: () => { close = null; if (keyOf(value) !== before && onDone) onDone(ordered(value)); },
    });
    search.focus();
  }

  btn.addEventListener('click', () => { if (close) close(); else open(); });

  paint();
  return {
    el: btn,
    get value() { return ordered(value); },
    set(places) {
      const next = (places || []).map((p) => ({ container_id: p.container_id, compartment_id: p.compartment_id ?? null }));
      if (close && keyOf(next) !== keyOf(value)) closePopover();
      value = next;
      paint();
    },
  };
}
