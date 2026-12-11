// The "Import lists" dialog: tick other lists, and either copy what they have
// that this list does not into it, or link them: show their entries on this
// list as they are on their own, following every change made there, with only
// a status and notes of their own here (pages/list.js, list/boxes.js).
//
// Copying: what they have that this list does not is added to it. The server does the work
// (internal/store/merge.go, Import): the list ends up with everything that
// is on it or on any of the ticked lists, its own entries staying as they
// are but for a quantity that another list has more of. The dialog asks the
// server what that would come to and says so before anything is changed.

import { api } from './api.js';
import { defaultStatus } from './state.js';
import { el, toast, sentence, plural } from './util.js';
import { modal } from './widgets.js';
import { sourcePicker } from './newlist.js';

/**
 * Open the dialog.
 *
 *   openImport({
 *     lists,                  every list (as GET /api/lists returns them)
 *     into: {id, name},       the list to import into
 *     linked: [2],            the lists it links already (they are marked, and linking them again does nothing)
 *     send(sources) {},       does the import (default: api.importLists); for a page with changes of its own on their way
 *     link(sources) {},       links them instead (default: api.linkLists); resolves to the list with its contents
 *     onImported(result) {},  called with {list, ...} once either is done
 *   });
 */
export function openImport({ lists, into, linked = [], send = (sources) => api.importLists(into.id, sources), link = (sources) => api.linkLists(into.id, sources), onImported }) {
  let mode = 'copy'; // or 'link'
  const already = new Set(linked);
  const others = lists.filter((l) => l.id !== into.id);
  const byId = new Map(others.map((l) => [l.id, l]));
  let preview = null; // {added, raised} for what is ticked; null while that is being asked
  let previewSeq = 0;

  const picker = sourcePicker({ lists: others, label: 'Lists to import', onChange: () => refreshPreview(), note: (l) => (already.has(l.id) ? 'linked' : '') });
  // How they come in: copied once, or linked for good.
  const choice = (value, label, hint) => {
    const radio = el('input', { type: 'radio', name: 'import-mode', value, checked: value === mode, onChange: () => { mode = value; primary().textContent = mode === 'link' ? 'Link' : 'Import'; refreshPreview(); } });
    return el('label', { class: 'check import-mode' }, radio, el('span', {}, el('strong', {}, label), ' ', el('span', { class: 'muted' }, hint)));
  };
  const modes = el('div', { class: 'import-modes', role: 'radiogroup', 'aria-label': 'How to import' },
    choice('copy', 'Copy', 'what they have and this list does not is added to it, once.'),
    choice('link', 'Link', 'their entries show here as they are on those lists, and follow them. Here only the status and notes of each are changed.'));
  const primary = () => m.el.querySelector('.modal-foot button.primary');
  const summary = el('p', { class: 'hint new-list-summary import-summary', 'aria-live': 'polite' });

  const named = (picked) => (picked.length === 1 ? `“${byId.get(picked[0]).name}”` : `the ${picked.length} lists`);

  function renderSummary() {
    const picked = picker.picked();
    if (mode === 'link') {
      const fresh = picked.filter((id) => !already.has(id));
      const def = defaultStatus();
      if (!others.length) summary.replaceChildren('There is nothing to link.');
      else if (!picked.length) summary.replaceChildren('Tick the lists to link. Each is shown on this list in a box of its own, with whatever is on it at the time.');
      else if (!fresh.length) summary.replaceChildren(`${picked.length === 1 ? `“${byId.get(picked[0]).name}” is` : 'Those lists are'} linked already.`);
      else {
        const n = fresh.reduce((sum, id) => sum + byId.get(id).rows, 0);
        summary.replaceChildren(
          `Shows ${fresh.length === 1 ? `“${byId.get(fresh[0]).name}”` : `the ${fresh.length} lists`} on this list: ${plural(n, 'entry', 'entries')} as of now, and whatever ${fresh.length === 1 ? 'is' : 'are'} added, changed or removed there later.`,
          el('br'),
          `Each entry has a status${def ? ` (starting as “${def.name}”)` : ''} and notes of its own here; the rest is changed on the list it is from.`);
      }
      return;
    }
    if (!picked.length) {
      summary.replaceChildren(others.length ? 'Tick the lists to import. What they have and this list does not is added to it.' : 'There is nothing to import from.');
      return;
    }
    const lines = [];
    if (preview == null) lines.push(`Adds what ${named(picked)} ${picked.length === 1 ? 'has' : 'have'} and this list does not.`);
    else if (!preview.added && !preview.raised) lines.push(`Nothing to add: this list already has everything that is on ${named(picked)}.`);
    else {
      lines.push([
        preview.added ? `Adds ${plural(preview.added, 'entry', 'entries')}` : 'Adds no entries',
        preview.raised ? `raises the quantity of ${plural(preview.raised, 'entry', 'entries')} already here to what ${named(picked)} ${picked.length === 1 ? 'has' : 'have'}` : null,
      ].filter(Boolean).join(', and ') + '.');
    }
    // (A list that links others hands its links on, as it does to a list made from it.)
    if (preview?.linked) lines.push(`Also links the ${plural(preview.linked, 'list')} ${picked.length === 1 ? 'it links' : 'they link'}.`);
    if (preview == null || preview.added) {
      const def = defaultStatus();
      const notes = ['What is already here stays where it is, with its status.'];
      if (def) notes.push(`What is added starts as “${def.name}”.`);
      lines.push(notes.join(' '));
    }
    summary.replaceChildren(...lines.flatMap((l, i) => (i ? [el('br'), l] : [l])));
  }

  async function refreshPreview() {
    const seq = ++previewSeq;
    const picked = picker.picked();
    preview = null;
    renderSummary();
    if (!picked.length || mode === 'link') return;
    try {
      const p = await api.previewImport(into.id, picked);
      if (seq !== previewSeq) return;
      preview = p;
    } catch (e) {
      if (seq === previewSeq) toast(sentence(e.message));
      return;
    }
    renderSummary();
  }

  async function run() {
    const picked = picker.picked();
    if (!picked.length) { toast(`Tick at least one list to ${mode === 'link' ? 'link' : 'import'}.`, { info: true }); return false; }
    if (mode === 'link') {
      const fresh = picked.filter((id) => !already.has(id));
      if (!fresh.length) { toast('Those are linked already.', { info: true }); return false; }
      let list;
      try {
        list = await link(fresh);
      } catch (e) {
        toast(sentence(e.message));
        return false;
      }
      toast(`Linked ${named(fresh)}: ${fresh.length === 1 ? 'it is' : 'they are'} shown on this list from now on.`, { info: true, ms: 5000 });
      if (onImported) onImported({ list });
      return true;
    }
    let result;
    try {
      result = await send(picked);
    } catch (e) {
      toast(sentence(e.message));
      return false;
    }
    const did = [
      result.added ? `${plural(result.added, 'entry', 'entries')} added` : null,
      result.raised ? `${plural(result.raised, 'quantity', 'quantities')} raised` : null,
      result.linked ? `${plural(result.linked, 'list')} linked` : null,
    ].filter(Boolean).join(', ');
    toast(did ? `Imported ${named(picked)}: ${did}.` : `Nothing to import: this list already has everything that is on ${named(picked)}.`, { info: true, ms: 5000 });
    if (onImported) onImported(result);
    return true;
  }

  const m = modal({
    title: `Import into “${into.name}”`,
    body: [
      el('div', { class: 'field' }, el('div', { class: 'field-label' }, 'Lists to import'), picker.el),
      modes,
      summary,
    ],
    actions: [{ label: 'Cancel' }, { label: 'Import', primary: true, onClick: run }],
  });
  m.el.classList.add('new-list', 'import-lists');
  renderSummary();
  return m;
}
