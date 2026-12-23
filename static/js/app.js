// Packrat's entry point. The shell (the title bar, the hash router and page
// lifecycle, the current user, the way to the other apps) is Burrow's
// (../_ui/js/shell.js); this file says what Packrat's pages are and what has
// to be loaded before the first of them shows.
//
// Routes are #/<page>?<params>; each page is a module in pages/ exporting
//
//   export async function mount(ctx)   // may return a cleanup function
//
// where ctx = {
//   main,      the element to render into (empty; laid out as <main> itself)
//   toolbar,   the title bar slot for the page's own controls (empty; laid out as the toolbar itself)
//   params,    URLSearchParams from the hash, e.g. #/list?id=3
//   setParams(obj, {replace = true}),  rewrite the hash's params without remounting
//   navigate(hash),                    go to another page, e.g. navigate('#/list?id=3')
//   setTitle(text), user               the browser tab's title (default: the page's label); the current user
// }
//
// The current user is whoever is logged in to Burrow (the portal tells the
// server, the server tells the page: GET api/me). Everyone who can log in
// packs from the same lists; a user's own are only the lists they have pinned
// and a few preferences (state.js `userPrefs`). Those and the reference data
// (state.js `ref`) are loaded before any page mounts.

import { startApp } from '../_ui/js/shell.js';
import { loadRef, app } from './state.js';
import { svg } from './util.js';
import { installSaveKey } from './savekey.js';

/** The rat beside the name. */
function rat() {
  const grey = '#7d8590', pink = '#e08f95';
  return svg('svg', { class: 'brand-rat', viewBox: '0 0 16 16', width: 24, height: 24, 'aria-hidden': 'true', focusable: 'false' },
    svg('g', { transform: 'translate(0 -0.8)' },
      svg('path', { d: 'M4.4 11.9C2.7 12.4 1 11.5 1.1 9.8 1.2 8.5 2.5 8 3.4 8.6', fill: 'none', stroke: pink, 'stroke-width': '1', 'stroke-linecap': 'round' }),
      svg('circle', { cx: '9.9', cy: '6.3', r: '1.9', fill: grey }),
      svg('circle', { cx: '9.9', cy: '6.3', r: '0.95', fill: pink }),
      svg('path', { d: 'M3.5 11.3C3.5 8.7 5.5 7 8.1 7c1.6 0 2.8.5 3.8 1.4l2.8 2.3c.5.4.3 1.1-.3 1.2l-3.6.6H5c-.9 0-1.5-.5-1.5-1.2z', fill: grey }),
      svg('path', { d: 'M5.6 12.3v1M9.6 12.3v1', stroke: grey, 'stroke-width': '1.1', 'stroke-linecap': 'round' }),
      svg('circle', { cx: '12', cy: '9.5', r: '0.6', fill: '#1c1f24' }),
      svg('circle', { cx: '14.9', cy: '10.9', r: '0.55', fill: pink })));
}

installSaveKey(); // Ctrl+Enter saves, on every page and in every dialog

startApp({
  name: 'packrat',
  title: 'Packrat',
  tagline: 'Packrat: Packing Assistant for Camping, Kit, Roadtrips And Travel',
  icon: rat,
  pages: [
    { route: 'lists', label: 'Lists', load: () => import('./pages/lists.js') },
    // One list, opened from the Lists page: shown under "Lists" in the navigation.
    { route: 'list', label: 'List', load: () => import('./pages/list.js'), under: 'lists' },
    { route: 'library', label: 'Library', load: () => import('./pages/library.js') },
    { route: 'settings', label: 'Settings', load: () => import('./pages/settings.js'), gear: true },
  ],
  defaultRoute: 'lists',
  // Ctrl+F (Cmd+F) goes to the page's own filter box, which searches
  // everything on the page (a list's entries, the library), not only what is
  // scrolled into view. Pressed again there, it is the browser's own Find.
  filterKey: true,
  init: () => loadRef(), // the reference tables, and the server's facts into `app`
  version: () => app,
});
