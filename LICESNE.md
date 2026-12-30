# Third-party code in this folder

Generated files: do not edit by hand.

- cubing.js 0.66.1 (including its twips WebAssembly search), used under the Mozilla Public License 2.0
  (it is offered as MPL-2.0 OR GPL-3.0-or-later).
  Source: https://github.com/cubing/cubing.js (npm package `cubing@0.66.1`)
  Licence text: https://www.mozilla.org/MPL/2.0/
- random-uint-below 3.3.0, Unlicense.

Built with esbuild from two entry points: `export { randomScrambleForEvent } from 'cubing/scramble'`
(saved as scramble.js) and cubing's `search-worker-entry.js`, with --bundle --splitting --format=esm --minify.
