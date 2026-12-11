// The "Import lists" dialog: tick other lists, and what they have that this
// list does not is added to it. The server does the work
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
 *     send(sources) {},       does the import (default: api.importLists); for a page with changes of its own on their way
 *     onImported(result) {},  called with {added, raised, list} once it is done
 *   });
 */
export function openImport({ lists, into, send = (sources) => api.importLists(into.id, sources), onImported }) {
  const others = lists.filter((l) => l.id !== into.id);
  const byId = new Map(others.map((l) => [l.id, l]));
  let preview = null; // {added, raised} for what is ticked; null while that is being asked
  let previewSeq = 0;

  const picker = sourcePicker({ lists: others, label: 'Lists to import', onChange: () => refreshPreview() });
  const summary = el('p', { class: 'hint new-list-summary import-summary', 'aria-live': 'polite' });

  const named = (picked) => (picked.length === 1 ? `“${byId.get(picked[0]).name}”` : `the ${picked.length} lists`);

  function renderSummary() {
    const picked = picker.picked();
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
    if (preview == null || preview.added) {
      const def = defaultStatus();
      const anyPlain = picked.some((id) => !byId.get(id).is_template);
      const anyTemplate = picked.some((id) => byId.get(id).is_template);
      const notes = ['What is already here stays where it is, with its status.'];
      if (anyTemplate) notes.push('Entries from a template keep the status the template gives them.');
      if (anyPlain && def) notes.push(`Entries from ${anyTemplate ? 'the other lists' : 'a list that is not a template'} start as “${def.name}”.`);
      lines.push(notes.join(' '));
    }
    summary.replaceChildren(...lines.flatMap((l, i) => (i ? [el('br'), l] : [l])));
  }

  async function refreshPreview() {
    const seq = ++previewSeq;
    const picked = picker.picked();
    preview = null;
    renderSummary();
    if (!picked.length) return;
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
    if (!picked.length) { toast('Tick at least one list to import.', { info: true }); return false; }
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
    ].filter(Boolean).join(', ');
    toast(did ? `Imported ${named(picked)}: ${did}.` : `Nothing to import: this list already has everything that is on ${named(picked)}.`, { info: true, ms: 5000 });
    if (onImported) onImported(result);
    return true;
  }

  const m = modal({
    title: `Import into “${into.name}”`,
    body: [
      el('div', { class: 'field' }, el('div', { class: 'field-label' }, 'Lists to import'), picker.el),
      summary,
    ],
    actions: [{ label: 'Cancel' }, { label: 'Import', primary: true, onClick: run }],
  });
  m.el.classList.add('new-list', 'import-lists');
  renderSummary();
  return m;
}
