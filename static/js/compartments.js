// The compartments of a container (a backpack's lid pocket, a car's boot):
// a dialog that lists them, lets each be renamed or deleted, and adds new
// ones. Opened from the Library's Items table.
//
// A container being made (a new row in the Library, the "New item" dialog
// of a list) can be given its compartments straight away: one text box,
// the names separated by commas (compartmentsInput below; state.js
// createItem makes the item and then them).
//
// On a list, an entry that is in a container can be put in one of the
// container's compartments. Deleting a compartment leaves what was in it in
// the container, in no compartment.

import { ref, saveRef, removeRef, reloadRef, compartmentsOf, placesIn } from './state.js';
import { el, toast, sentence, plural } from './util.js';
import { icon } from './icons.js';
import { modal } from './widgets.js';

/** The longest name a compartment can have (as the server counts: characters, not bytes). */
const MAX_NAME = 127;

/**
 * The compartments typed into one box, separated by commas: {names} in the
 * order typed (trimmed, empty ones and repeats left out: "Main, main" is one,
 * as the server would refuse the second) or {error} naming the one that is
 * too long.
 */
export function parseCompartmentNames(text) {
  const names = [];
  const seen = new Set();
  for (const raw of String(text ?? '').split(',')) {
    const name = raw.trim();
    if (!name) continue;
    const folded = name.toLocaleLowerCase();
    if (seen.has(folded)) continue;
    if ([...name].length > MAX_NAME) {
      return { error: `The compartment “${[...name].slice(0, 24).join('')}…” has too long a name (at most ${MAX_NAME} characters).` };
    }
    seen.add(folded);
    names.push(name);
  }
  return { names };
}

/**
 * The text box for the compartments of a container not made yet. It can only
 * be typed in while the item is a container (enable(true), when its
 * Container box is ticked); disabled, it says why.
 *
 *   const b = compartmentsInput({label: 'Compartments', cls: 'cell-input'});
 *   b.el                  the <input>
 *   b.enable(on)          the item is (not) a container
 *   b.read()              -> {value: ['Main', 'Lid Pocket']} | {value: null} (none, or not a container) | {error}
 *   b.clear()
 */
export function compartmentsInput({ label = 'Compartments', cls = '', id = null } = {}) {
  const input = el('input', {
    type: 'text', class: `compartments-input ${cls}`.trim(), id, autocomplete: 'off', spellcheck: 'false', 'aria-label': label,
  });
  input.addEventListener('input', () => input.classList.remove('invalid'));
  function enable(on) {
    input.disabled = !on;
    input.placeholder = on ? 'Main, Lid Pocket, …' : 'Containers only';
    input.title = on
      ? 'The compartments to give it, separated by commas: Main, Lid Pocket, Side Pocket (more can be added later)'
      : 'Only a container has compartments: tick Container to give it some';
    if (!on) input.classList.remove('invalid');
  }
  enable(false);
  return {
    el: input,
    enable,
    read() {
      if (input.disabled) return { value: null };
      const r = parseCompartmentNames(input.value);
      if (r.error) return r;
      return { value: r.names.length ? r.names : null };
    },
    mark(bad) { input.classList.toggle('invalid', !!bad); },
    clear() { input.value = ''; input.classList.remove('invalid'); },
  };
}

/**
 * Open the editor for an item's compartments; resolves when it is closed.
 *
 *   await compartmentsDialog(item);
 */
export function compartmentsDialog(item) {
  return new Promise((done) => {
    const list = el('div', { class: 'comp-list' });
    const newName = el('input', { type: 'text', class: 'comp-new', maxlength: 127, autocomplete: 'off', placeholder: 'New compartment, e.g. Lid Pocket', 'aria-label': 'Name of the new compartment' });
    const addBtn = el('button', { type: 'button', class: 'primary comp-add', onClick: add }, icon('plus', { size: 14 }), 'Add');

    function row(c) {
      const input = el('input', { type: 'text', class: 'comp-name', value: c.name, maxlength: 127, autocomplete: 'off', 'aria-label': `Name of the compartment ${c.name}` });
      input.addEventListener('change', async () => {
        const name = input.value.trim();
        if (!name || name === c.name) { input.value = c.name; return; }
        try {
          c = await saveRef('compartments', c.id, { name });
        } catch (e) {
          toast(sentence(e.message));
        }
        input.value = c.name;
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); input.blur(); newName.focus(); }
        else if (e.key === 'Escape') { e.stopPropagation(); input.value = c.name; input.blur(); }
      });
      const used = c.use_count ? plural(c.use_count, 'entry', 'entries') : '';
      return el('div', { class: 'comp-row', dataset: { name: c.name } }, input,
        el('span', { class: 'muted comp-used', title: used ? 'List entries that are in this compartment' : null }, used),
        el('button', { type: 'button', class: 'bare icon danger comp-delete', title: 'Delete', 'aria-label': `Delete the compartment ${c.name}`, onClick: () => remove(c) }, icon('trash', { size: 14 })));
    }

    function render() {
      const all = compartmentsOf(item.id);
      list.replaceChildren(...(all.length ? all.map(row) : [el('p', { class: 'muted comp-none' }, 'No compartments yet.')]));
    }

    async function add() {
      const name = newName.value.trim();
      if (!name) { newName.focus(); return; }
      try {
        await saveRef('compartments', null, { item_id: item.id, name });
      } catch (e) {
        toast(sentence(e.message));
        newName.classList.add('invalid');
        newName.focus();
        return;
      }
      newName.value = '';
      render();
      newName.focus();
    }

    async function remove(c) {
      // (What is stored there is counted from the library as it is here: stored_count is only as fresh as the last reload.)
      const stored = ref.items.filter((x) => placesIn(x).some((p) => p.compartment_id === c.id)).length;
      const says = [
        c.use_count ? `${plural(c.use_count, 'entry', 'entries')} on lists ${c.use_count === 1 ? 'is' : 'are'} in it; ${c.use_count === 1 ? 'it stays' : 'they stay'} in ${item.name}, in no compartment.` : '',
        stored ? `${plural(stored, 'item')} ${stored === 1 ? 'is' : 'are'} stored in it; ${stored === 1 ? 'it stays' : 'they stay'} stored in ${item.name}.` : '',
      ].filter(Boolean);
      if (says.length && !confirm(`Delete the compartment "${c.name}"?\n\n${says.join('\n')}`)) return;
      try {
        await removeRef('compartments', c.id);
        // The items that were stored in it are stored in the container now.
        if (stored) await reloadRef();
      } catch (e) {
        toast(sentence(e.message));
        return;
      }
      render();
    }

    newName.addEventListener('input', () => newName.classList.remove('invalid'));
    newName.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
    render();
    const m = modal({
      title: `Compartments of ${item.name}`,
      body: [
        el('p', { class: 'hint' }, `The parts of ${item.name} that things can be packed into. On a list, anything inside ${item.name} can be put in one of them (or left in none).`),
        list,
        el('div', { class: 'comp-add-row' }, newName, addBtn),
      ],
      actions: [{ label: 'Done', primary: true }],
      onClose: () => done(),
    });
    m.el.classList.add('compartments');
    newName.focus();
  });
}
