// The statuses of lists: how far along a list as a whole is ("In-Progress",
// "Final": whatever the owner makes). They are not the statuses of the
// entries on a list (status.js: Packed, Missing…), which say where each thing
// is. A list has one or none; each can carry an icon (Material Design Icons,
// caticons.js) and a colour, and is drawn as a tag: the icon in the colour,
// then the name.
//
// They are a reference table like the others (state.js: ref.list_statuses),
// kept in the order they were made in. What is here is how one is drawn
// (listStatusChip), the button that gives a list one (listStatusPick: a menu
// of them) and the dialog that adds, changes and deletes them
// (openListStatuses).

import { ref, reloadRef } from './state.js';
import { el, toast, sentence, plural } from './util.js';
import { icon } from './icons.js';
import { modal, popover, menu } from './widgets.js';
import { refTable } from './refedit.js';
import { iconSvg, iconColumn } from './caticons.js';

// (No icon: a dot, mdi's "circle-medium".)
const DOT = 'M12,8A4,4 0 0,0 8,12A4,4 0 0,0 12,16A4,4 0 0,0 16,12A4,4 0 0,0 12,8Z';

const statusOf = (id) => (id == null ? null : ref.by.list_statuses.get(id) ?? null);

/** A list status's name ('' for none, or one that is gone). */
export const listStatusName = (id) => statusOf(id)?.name ?? '';

/** A list status's icon (a dot when it has none), in its colour. */
function glyph(s) {
  const span = el('span', { class: `cat-icon${s.color ? ' tinted' : ''}` }, iconSvg(s.icon_path || DOT));
  if (s.color) span.style.setProperty('--cat', s.color);
  return span;
}

/**
 * A list's status as a tag: its icon and its name. null when the list has none.
 *
 *   listStatusChip(list.list_status_id)
 */
export function listStatusChip(id) {
  const s = statusOf(id);
  if (!s) return null;
  const chip = el('span', { class: 'ls-chip', dataset: { listStatus: s.id } }, glyph(s), el('span', { class: 'ls-name' }, s.name));
  if (s.color) chip.style.setProperty('--ls', s.color);
  return chip;
}

/**
 * The menu that gives a list a status, under `anchor`: each status, "No status", and the way to the dialog
 * that edits them.
 *
 *   openListStatusMenu(button, { value: list.list_status_id, onPick(id | null) {}, onEdited() {} });
 *
 * onPick is called with the choice; onEdited when the dialog that edits the statuses has been closed (their
 * names, icons and colours may have changed, and one may be gone).
 */
export function openListStatusMenu(anchor, { value = null, onPick, onEdited, align = 'left' } = {}) {
  const all = ref.list_statuses;
  const close = popover(anchor, menu([
    ...all.map((s) => ({ label: s.name, icon: glyph(s), current: s.id === value, onClick: () => onPick(s.id) })),
    all.length ? { label: 'No status', current: value == null, onClick: () => onPick(null) } : { note: 'There are no list statuses yet.' },
    { separator: true },
    { label: all.length ? 'Edit statuses…' : 'Add statuses…', id: 'menu-edit-list-statuses', onClick: () => openListStatuses({ onClose: onEdited }) },
  ], () => close()), { flush: true, align });
  close.element.classList.add('ls-menu');
  return close;
}

/**
 * A button showing a list's status, which opens the menu that changes it.
 *
 *   const p = listStatusPick({ value: list.list_status_id, label: 'Status of Paris 2027', onChange(id) {}, onEdited() {} });
 *   p.el         the <button>
 *   p.value      the status's id, or null for none
 *   p.set(id)    show another (onChange is not called)
 *
 * none: what it shows while the list has no status (default: "No status", faint): text, or a function
 * that gives what to draw (nodes), called each time it is drawn.
 */
export function listStatusPick({ value = null, label = 'Status', cls = '', none = 'No status', align = 'left', onChange, onEdited } = {}) {
  let current = statusOf(value) ? value : null;
  const btn = el('button', { type: 'button', class: `ls-pick${cls ? ` ${cls}` : ''}`, 'aria-haspopup': 'menu', 'aria-label': label });
  function paint() {
    if (!statusOf(current)) current = null;
    btn.replaceChildren(listStatusChip(current) ?? el('span', { class: 'ls-none' }, typeof none === 'function' ? none() : none));
    btn.dataset.value = current ?? '';
    btn.title = current == null ? `${label}: none. Click to give it one.` : `${label}: ${listStatusName(current)}. Click to change it.`;
  }
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    openListStatusMenu(btn, {
      value: current, align,
      onPick: (id) => { if (id === current) return; current = id; paint(); if (onChange) onChange(id); },
      onEdited: () => { paint(); if (onEdited) onEdited(); },
    });
  });
  paint();
  return {
    el: btn,
    get value() { return current; },
    set(id) { current = id; paint(); },
    refresh: paint,
  };
}

/**
 * The dialog that manages the list statuses: add, rename, give an icon and a
 * colour, delete. onClose is called when it is closed, with the reference
 * data up to date. Deleting a status deletes no list: its lists then have
 * none.
 */
export async function openListStatuses({ onClose } = {}) {
  // (How many lists have each changes as lists are made, changed and deleted.)
  try { await reloadRef(); } catch (e) { toast(sentence(e.message)); }
  const table = refTable({
    table: 'list_statuses', title: 'List statuses', noun: 'status', label: (r) => r.name,
    emptyText: 'No list statuses yet. Add the first with the button above: “In-Progress”, “Final”…',
    // (One at a time: Escape closes the dialog, so a run of new rows could not be ended with it.)
    staticHeader: true,
    // In the order made, as everywhere they are listed.
    sort: (a, b) => a.id - b.id,
    columns: [
      { key: 'name', label: 'Name', kind: 'text', required: true, maxLength: 127, primary: true, width: 'minmax(140px, 1fr)' },
      iconColumn('Shown before the status’s name (Material Design Icons)', 'minmax(140px, 0.9fr)'),
      { key: 'color', label: 'Colour', kind: 'color', auto: true, autoTitle: 'No colour: the icon is drawn in the colour of the text', title: 'The colour of the icon and of the tag', width: '140px' },
      {
        key: 'list_count', label: 'Lists', kind: 'computed', width: '70px', title: 'How many lists have the status',
        render: (r) => (r.list_count ? plural(r.list_count, 'list') : el('span', { class: 'muted' }, '—')),
      },
    ],
    onChange: () => table.refresh(),
  });
  const addBtn = el('button', { type: 'button', class: 'primary', id: 'btn-add-list-status', onClick: () => table.addDraft(addBtn) }, icon('plus', { size: 14 }), 'Add status');
  const m = modal({
    title: 'List statuses',
    body: [
      el('div', { class: 'list-cats-head' },
        el('p', { class: 'hint' }, 'How far along a list is: “In-Progress”, “Final”. A list has one or none. They are not the statuses of the entries on a list (Packed, Missing…), which are in Settings. Deleting one deletes no list: its lists go back to having none.'),
        addBtn),
      el('div', { class: 'table-wrap list-cats-wrap' }, table.el),
    ],
    actions: [{ label: 'Done', primary: true }],
    onClose: () => { if (onClose) onClose(); },
  });
  m.el.classList.add('list-cats', 'list-statuses');
  addBtn.focus();
  return m;
}
