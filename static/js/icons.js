// The icons are Burrow's, one set for every app (../_ui/js/icons.js):
//
//   icon('trash')            -> <svg class="icon icon-trash">
//   icon('plus', {size: 14})
//
// and two of Packrat's own: 'pin', a drawing pin (a list kept at the top), and
// 'tag', a label (the Library's categories).

import { registerIcons } from '../_ui/js/icons.js';

registerIcons({
  pin: 'M5.5 2.5h5M6.5 2.5v4.2L4.3 9.5h7.4L9.5 6.7V2.5M8 9.5v4',
  tag: 'M2.5 2.5h5.2l5.8 5.8-5.2 5.2-5.8-5.8zM5.4 5.4h.01',
});

export * from '../_ui/js/icons.js';
