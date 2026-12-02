// The control that says where an item is stored when it is not in use: a
// multi-select (Burrow's multiSelect, ./widgets.js) of the container items,
// whose button shows the places picked ("Garage Shelf A, Hall Closet", or
// "Nowhere"). Used by the Library's items table and the add-item dialog.
//
//   const p = placesPicker({label: 'Stored in', item: () => id | null, onDone(ids) {}});
//   p.el          the button to insert
//   p.value       the ids picked, by name (as the server lists them)
//   p.set(ids)    show these (no onDone)
//
// The choices are every container but the item itself and what is stored in
// it, directly or further down (it cannot be stored in those: the server
// refuses circles), grouped by category. onDone is called once the list is
// closed, if what is picked changed: a live row saves then, not on every tick.

import { ref, nameOf, placesOf } from './state.js';
import { el, byText } from './util.js';
import { multiSelect, closePopover } from './widgets.js';

/** The items stored in `id`, directly or in something stored there. */
function storedUnder(id) {
  const under = new Set();
  const walk = (place) => {
    for (const it of ref.items) {
      if (!under.has(it.id) && (it.stored_in || []).includes(place)) { under.add(it.id); walk(it.id); }
    }
  };
  if (id != null) walk(id);
  return under;
}

/** The places an item can be stored in, for the picker: [{value, label, group, hint}], by category then name. */
export function placeOptions(itemId = null) {
  const out = storedUnder(itemId);
  return ref.items
    .filter((it) => it.is_container && it.id !== itemId && !out.has(it.id))
    .map((it) => {
      const where = placesOf(it);
      return { value: it.id, label: it.name, group: nameOf('item_categories', it.item_category_id), hint: where.length ? `in ${where.join(', ')}` : '' };
    })
    .sort((a, b) => byText(a.group, b.group) || byText(a.label, b.label));
}

export function placesPicker({ label = 'Stored in', item = () => null, onDone }) {
  let options = [];
  const text = el('span', { class: 'places-text' });
  const m = multiSelect({ label, options: () => options, onChange: () => paint() });
  const btn = m.el;
  btn.type = 'button';
  btn.classList.add('places-btn');
  btn.firstChild.replaceWith(text);
  btn.querySelector('.badge')?.remove(); // the names say how many
  btn.setAttribute('aria-label', label);

  /** The picked ids, by name. */
  const picked = () => [...m.selected].sort((a, b) => byText(nameOf('items', a), nameOf('items', b)) || a - b);
  function paint() {
    const names = picked().map((id) => nameOf('items', id)).filter(Boolean);
    text.textContent = names.length ? names.join(', ') : 'Nowhere';
    text.classList.toggle('muted', !names.length);
    btn.title = names.length ? `${label}: ${names.join(', ')}` : `${label}: nowhere yet (click to choose)`;
  }

  // The options are worked out when the list opens (the library may have changed since).
  let before = '';
  btn.addEventListener('click', () => {
    options = placeOptions(item());
    before = JSON.stringify([...m.selected].sort((a, b) => a - b));
  }, { capture: true });
  // Once the list is showing (multiSelect opened it in its own click handler), hear when it closes.
  btn.addEventListener('click', () => {
    const panel = [...document.querySelectorAll('.popover .multi-panel')].pop();
    if (!panel) return;
    const ear = el('span', { hidden: true, dataset: { popoverClose: '' } });
    ear.addEventListener('popoverclose', () => {
      const after = JSON.stringify([...m.selected].sort((a, b) => a - b));
      if (after !== before && onDone) onDone(picked());
    });
    panel.append(ear);
  });

  options = placeOptions(item());
  paint();
  return {
    el: btn,
    get value() { return picked(); },
    set(ids) {
      const next = [...(ids || [])];
      if (JSON.stringify(next) !== JSON.stringify(picked())) closePopover();
      m.setSelected(next);
      paint();
    },
  };
}
