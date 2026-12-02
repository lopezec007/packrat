// Packrat's own helpers. The DOM, text and number helpers every Burrow app
// shares (el, svg, toast, debounce, contrastText, fmtNum, plural, fold,
// byText, typingTarget...) are Burrow's (../_ui/js/util.js) and are passed on
// from here, so a page imports everything from the one place.

export * from '../_ui/js/util.js';
import { localPrefs } from '../_ui/js/util.js';

/**
 * Small per-browser preferences (collapsed containers, sort order...):
 * prefs.get(key, fallback), prefs.set(key, value), kept under "packrat.<key>".
 */
export const prefs = localPrefs('packrat');
