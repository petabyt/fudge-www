# Visual design direction

## References and status

- [Fujihack](https://fujihack.org/), also designed by Daniel, is a major
  inspiration for the website and web app: practical, technical, and visually
  restrained, with a little color rather than a completely neutral palette.
- `proto/split-vertical/index.html` is a starting point for the app's vertical
  navigation and split setup wizard. It is a prototype, not a final design;
  the later wizard steps still need design work.
- This is an evolving direction, not a mandate to copy Fujihack exactly. Some
  older visual rules in `AGENTS.md` describe the previous design; reconcile
  them as the new design is established rather than assuming every existing
  page has already been updated.

## Shared visual language

- Prefer rectangular shapes and straightforward layouts; avoid rounded UI.
- Fujihack's reference palette is near-black (`#141414`) with subtly raised
  surfaces (`#1a1a1a`), gray borders, muted text, and blue accents. Use color
  purposefully for primary actions, selected states, links, and status rather
  than tinting everything.
- Monospace typography, compact navigation, clear hierarchy, and restrained
  borders help give the design its technical character. Keep dense controls
  and long device names readable; typography and exact values can evolve.
- Preserve automatic light mode as well as dark mode. Provide deliberately
  chosen light colors and accessible contrast, hover states, and visible
  keyboard focus. Do not simply invert the dark palette.
- Favor simple, consistent SVG icons. The current site uses Material Symbols
  and an inline Discord SVG; evaluate a small, maintainable icon set rather
  than adding complexity. Icon-only links must have accessible labels.
- Daniel writes all marketing and user-facing copy. Preserve existing wording
  wherever possible; mark new copy as a placeholder rather than authoring it.

## Website and landing page

- The full landing page is enabled; the Android download section still says
  “Coming Soon for Android” and links to the existing nightly build.
- The landing page uses a shorter photographic hero with a dark overlay,
  left-aligned content, and a blue primary action. Its own images and existing
  copy remain in use. Below it, feature sections and cards have calmer borders,
  constrained widths, and generous spacing.
- Landing-specific styling currently lives in `public/css/landing.css` so the
  rest of the site isn't unintentionally restyled. Other pages have not yet
  been redesigned to match.
- The shared site navbar uses a constrained, compact layout, monospace type,
  blue-tinted hover states, and visible links that wrap on narrow screens. It
  includes Supported Devices, icon-only Source Code and Discord links, and a
  blue Browser Demo button. The app uses a separate shell.

## Web app

- Keep the app shell's vertical navigation and action bar, with a compact rail
  on narrow screens, keyboard-accessible controls, safe-area handling, and
  independently scrolling content. The app remains viewport-locked.
- The current rail has blue-gray surfaces and blue selection accents. A closer
  Fujihack-inspired direction would use more neutral charcoal for the shell
  and reserve blue washes for selection and primary actions; this is still a
  proposed refinement, not a completed change.
- The setup wizard is intended to evolve toward a device list and selected
  device detail side by side, stacking on narrow screens. It must use real
  manifest data and retain existing connection, support, and history behavior.
  Transport, options, connecting, and dashboard designs remain open.
- Apply the same restrained visual language to dashboard controls without
  compromising readable labels, interaction feedback, or status colors.

## Scope

The proposed portable TypeScript backend core is on hold. UI work can improve
separation and simplify code incrementally, but does not itself commit to a
backend rewrite or change the existing module ABI.
