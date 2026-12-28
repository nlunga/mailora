# Design System

Source of truth: `apps/web/src/styles/index.css` (tokens) and `apps/web/src/components/ui/` (components).
Components reference tokens through Tailwind utilities (`bg-brand-600`, `text-ink-500`, `rounded-md`);
raw hex values do not appear in components.

## Direction

Warm neutrals, near-black actions and a single ember accent. The work area is a rounded sheet
(`ink-50`) set into a warm canvas (`ink-100`) that carries the navigation; content sits on white cards.
Ember marks what is selected, linked, focused or measured. Primary buttons are ink, so the accent stays
rare. Dots are the signature: sparklines, the workflow canvas and the envelope on the sign-in pages.

## Tokens

| Group         | Tokens                                                     | Usage                                                                                                                                                                            |
| ------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ink (neutral) | `ink-50` … `ink-900`                                       | Canvas `ink-100`; sheet `ink-50`; body text and primary buttons `ink-900`; secondary text `ink-500`/`600`; borders `ink-200`, field borders `ink-300`. `ink-400` is not for text |
| Brand (ember) | `brand-50` … `brand-900`                                   | Links, selection, focus and data. Accent `brand-600`; text on `ink-100` uses `brand-700`                                                                                         |
| Tints         | `blue-*`, `violet-*` (`tint`, `ink`)                       | Icon tiles; `blue` also information alerts                                                                                                                                       |
| Status        | `success-*`, `warning-*`, `danger-*`                       | Warning is yellow and danger is rose, so neither reads as the accent                                                                                                             |
| Radius        | `sm` 6 · `md` 9 · `lg` 14 · `xl` 20 px                     | Inputs and buttons `md`; cards `lg`; the sheet and sign-in card `xl`                                                                                                             |
| Shadow        | `xs`, `sm`, `md`, `lg`                                     | Controls and cards `xs`; overlays `md`/`lg`                                                                                                                                      |
| Type          | system UI stack (Inter if installed); mono for identifiers | No webfont download (performance budget)                                                                                                                                         |

Contrast on white: `brand-600` (#c93f0c) 5.0:1, `ink-500` 5.6:1; `ink-500` on the canvas 4.9:1. All
meet WCAG AA for normal text. `brand-600` on the canvas is 4.4:1, below AA for text.

## Components

| Component                                                                              | Notes                                                                                                                                                     |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Button`, `buttonClass`                                                                | `primary` · `secondary` · `ghost` · `danger`; `sm` · `md` · `lg`; `loading` sets `aria-busy` and disables. Links that look like buttons use `buttonClass` |
| `TextField`, `TextAreaField`, `SelectField`                                            | Visible label; hint and error wired through `aria-describedby`; `aria-invalid` on error                                                                   |
| `Segmented`                                                                            | A switch between views of the same thing (pressed buttons in a group); `segmentedClass` and `segmentClass` give tab lists and radio groups the same look  |
| `Icon`, `IconTile`                                                                     | The icon set, and a tinted square for lists and workflow steps                                                                                            |
| `EmptyState`                                                                           | Icon, title, one sentence and the action that fills the page                                                                                              |
| `Alert`                                                                                | `role="alert"` for danger, `role="status"` otherwise                                                                                                      |
| `Card`, `Badge`, `PageHeader`, `Spinner`, `Logo`, `FullPageLoading`, `FullPageMessage` | Layout and status primitives                                                                                                                              |
| `QuickSearch`                                                                          | Any page by name (Ctrl or ⌘ K). New pages go in `features/shell/nav.ts`, which feeds it and the sidebar                                                   |

## Interaction rules

- Every interactive element shows the global `:focus-visible` outline (brand-600, 2 px offset).
- Motion is minimal and disabled under `prefers-reduced-motion`.
- Mobile (< 1024 px): sidebar becomes a modal drawer with a close button, Escape-to-close, focus moved in and restored on close.
- Each page has a single `h1` via `PageHeader`; a skip link targets `#main`.

## Screenshots

Real captures in `docs/screenshots/` (refresh with `npm run e2e:screenshots`).
