// Editable reference tables (the Library and Settings pages). The component
// is Burrow's (../_ui/js/refedit.js: refTable and the column kinds every app
// has; the head of that file documents a table's spec and its columns) and is
// passed on from here. What this file adds is where Packrat's rows live:
// state.js, so every write goes through saveRef / removeRef and the shared
// reference cache follows.

export * from '../_ui/js/refedit.js';
import { configureRefTables } from '../_ui/js/refedit.js';
import { refStore } from './state.js';

configureRefTables({ store: refStore });
