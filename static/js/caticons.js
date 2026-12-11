// The control that chooses a category's icon (Library › Categories): a
// button showing the icon chosen (in the category's colour) and its name,
// which opens a searchable grid of the icons of the set built into the
// service (Material Design Icons; GET api/icons searches it). Typing narrows
// the grid by name, alias and tag ("shirt", "tooth", "car"); Enter takes the
// first one shown; "No icon" takes it off.
//
//   const p = iconPicker({label: 'Icon', color: () => '#rrggbb' | null, onPick(name | null) {}});
//   p.el, p.value, p.set(name, path), p.focus()

import { api } from './api.js';
import { el, debounce, toast } from './util.js';
import { popover } from './widgets.js';

const NS = 'http://www.w3.org/2000/svg';

/** An icon's drawing as an <svg> (decorative). */
export function iconSvg(path) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', path);
  svg.append(p);
  return svg;
}

export function iconPicker({ label = 'Icon', color = () => null, onPick }) {
  let value = null, path = null, close = null;
  const glyph = el('span', { class: 'cat-icon' });
  const text = el('span', { class: 'icon-pick-name' });
  const btn = el('button', { type: 'button', class: 'icon-pick-btn', 'aria-haspopup': 'dialog', 'aria-label': label }, glyph, text);

  function paint() {
    const c = color();
    glyph.className = `cat-icon${c ? ' tinted' : ''}`;
    if (c) glyph.style.setProperty('--cat', c); else glyph.style.removeProperty('--cat');
    glyph.replaceChildren(...(path ? [iconSvg(path)] : []));
    glyph.hidden = !path;
    text.textContent = value || 'None';
    text.classList.toggle('muted', !value);
    btn.title = value ? `Icon “${value}”: click to change it` : 'No icon: click to choose one';
  }

  function pick(name, p) {
    value = name; path = p;
    paint();
    if (close) close();
    if (onPick) onPick(name);
  }

  function open() {
    const search = el('input', { type: 'search', class: 'icon-search', placeholder: 'Search icons (shirt, tooth, car…)', 'aria-label': 'Search icons' });
    const grid = el('div', { class: 'icon-grid', role: 'listbox', 'aria-label': 'Icons' });
    const note = el('div', { class: 'icon-note muted' });
    let shown = [];
    let asked = 0;
    async function load() {
      const q = search.value.trim();
      const n = ++asked;
      let res;
      try { res = await api.icons(q); } catch (e) { toast(e.message); return; }
      if (n !== asked) return; // a later search has been asked for
      shown = res.icons;
      const c = color();
      grid.replaceChildren(...shown.map((ic) => {
        const b = el('button', {
          type: 'button', class: `icon-opt cat-icon${c ? ' tinted' : ''}`, role: 'option', title: ic.name, 'aria-label': ic.name,
          'aria-selected': ic.name === value ? 'true' : 'false', dataset: { icon: ic.name }, onClick: () => pick(ic.name, ic.path),
        }, iconSvg(ic.path));
        if (c) b.style.setProperty('--cat', c);
        return b;
      }));
      note.textContent = !q ? 'Some to start with: type to search the whole set.'
        : !shown.length ? 'No icon matches.' : shown.length >= 120 ? 'The first 120 matches: type more to narrow them.' : `${shown.length} ${shown.length === 1 ? 'match' : 'matches'}`;
    }
    const later = debounce(load, 150);
    search.addEventListener('input', later);
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); if (shown[0]) pick(shown[0].name, shown[0].path); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); grid.querySelector('button')?.focus(); }
    });
    // The arrows move through the grid (as many across as fit).
    grid.addEventListener('keydown', (e) => {
      const all = [...grid.querySelectorAll('button')];
      const i = all.indexOf(document.activeElement);
      if (i < 0) return;
      const across = Math.max(1, Math.round(grid.clientWidth / all[0].offsetWidth) - 0);
      const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: across, ArrowUp: -across }[e.key];
      if (!step) return;
      e.preventDefault();
      if (i + step < 0) { search.focus(); return; }
      all[Math.min(all.length - 1, i + step)]?.focus();
    });
    const panel = el('div', { class: 'icon-panel', role: 'dialog', 'aria-label': label },
      search,
      el('div', { class: 'icon-actions' },
        el('button', { type: 'button', disabled: value == null, onClick: () => pick(null, null) }, 'No icon'),
        note),
      grid,
      el('div', { class: 'icon-credit muted' }, 'Material Design Icons (Pictogrammers), Apache License 2.0'));
    close = popover(btn, panel, { align: 'left', onClose: () => { close = null; } });
    search.focus();
    load();
  }

  btn.addEventListener('click', () => { if (close) close(); else open(); });
  paint();
  return {
    el: btn,
    get value() { return value; },
    set(name, p) { value = name ?? null; path = p ?? null; paint(); },
    repaint: paint,
    focus: () => btn.focus(),
  };
}

/**
 * The column of an editable table (refedit.js refTable) that holds a row's icon: the picker above, drawn in
 * the row's colour (its `color`). The row has `icon` (the name, saved) and `icon_path` (its drawing).
 *
 *   columns: [name, iconColumn('Shown before the names of the category’s items'), ...]
 */
export function iconColumn(title, width = 'minmax(150px, 0.8fr)') {
  return {
    key: 'icon', label: 'Icon', width, title,
    searchText: (r) => r.icon || '',
    sortBy: (r) => r.icon || null,
    editor: (col, ctx) => {
      const p = iconPicker({ label: ctx.label, color: () => ctx.row()?.color || null, onPick: () => { if (!ctx.draft) ctx.commit(); } });
      return {
        nodes: [p.el], control: p.el,
        show: (v, row) => p.set(v, row?.icon_path),
        read: () => ({ value: p.value }),
        mark: () => {},
        focus: () => p.focus(),
        relabel: (label) => p.el.setAttribute('aria-label', label),
      };
    },
  };
}
