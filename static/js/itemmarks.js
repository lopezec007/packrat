// What an item's warning and comments look like beside its name, wherever
// the item is shown (a list, the Library's hierarchy): a red sign for the
// warning and an "i" for the comments. Pointing at one shows its text;
// clicking it (or tapping: a phone has no pointer to hover with) shows the
// text in a panel that stays until it is dismissed.

import { el } from './util.js';
import { icon } from './icons.js';
import { popover } from './widgets.js';

function mark(kind, glyph, heading, text, name) {
  const btn = el('button', {
    type: 'button', class: `item-mark ${kind}`, title: `${heading}: ${text}`, 'aria-label': `${heading} about ${name}: ${text}`,
    onClick: (e) => {
      e.stopPropagation();
      popover(btn, el('div', { class: `item-mark-text ${kind}` }, el('strong', {}, heading), el('p', {}, text)));
    },
  }, icon(glyph, { size: 14 }));
  // (A row can be dragged by anything in it; not by this.)
  btn.addEventListener('dragstart', (e) => e.preventDefault());
  return btn;
}

/** Does the item carry a warning? (Its name is then drawn in red: class "has-warning" on the row.) */
export const hasWarning = (item) => !!item?.warnings;

/** The marks to put after an item's name: [] for an item with neither a warning nor comments. */
export function itemMarks(item) {
  if (!item) return [];
  return [
    item.warnings ? mark('warning', 'warning', 'Warning', item.warnings, item.name) : null,
    item.comments ? mark('comments', 'info', 'Comments', item.comments, item.name) : null,
  ].filter(Boolean);
}
