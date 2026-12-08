# fudge-www

Website for Fudge created with Astro, Vite, and Preact.js.

Includes a full-scale libpak module client, that supports WebUSB, Web Bluetooth, and more

The `libpak/` submodule pins the C API reference used by the TypeScript backend.
Initialize it after cloning with `git submodule update --init`. Module sources
are maintained at https://github.com/petabyt/gadget-libs.

Public GitHub release manifests and WASM assets are fetched through the Pages
Function at `/api/github-release`. `npm run dev` serves the same endpoint via
Astro middleware; for a production-like local test, run `npm run build` then
`npm run preview:pages`. `astro preview` serves only the static site. Deploy
from the project root so Wrangler includes `functions/` with `dist/`.
