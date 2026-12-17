# Design System

Source of truth: `apps/web/src/styles/index.css` (tokens) and `apps/web/src/components/ui/` (components).
Components reference tokens through Tailwind utilities (`bg-brand-600`, `text-ink-500`, `rounded-md`);
raw hex values do not appear in components.

## Tokens

| Group         | Tokens                                                     | Usage                                                                                                            |
| ------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Ink (neutral) | `ink-50` … `ink-900`                                       | Page background `ink-50`; body text `ink-900`; secondary `ink-500/600`; borders `ink-200`                        |
| Brand         | `brand-50` … `brand-900`                                   | Primary actions `brand-600` (hover `700`); selected nav `brand-50` bg + `brand-700` text; focus ring `brand-100` |
| Status        | `success-*`, `warning-*`, `danger-*`                       | Alerts, badges, validation                                                                                       |
| Radius        | `sm` 6 · `md` 8 · `lg` 12 · `xl` 16 px                     | Inputs/buttons `md`; cards `lg`; auth card `xl`                                                                  |
| Shadow        | `xs`, `sm`, `md`, `lg`                                     | Controls `xs`; cards `xs`; overlays `md`/`lg`                                                                    |
| Type          | system UI stack (Inter if installed); mono for identifiers | No webfont download (performance budget)                                                                         |

Contrast: `brand-600` (#3b3fd8) on white and white on `brand-600` both exceed WCAG AA for normal text.
`ink-500` (#6b7588) on white is used for secondary text at ≥ 14 px.

## Components

| Component                                                                              | Notes                                                                                                     |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `Button`                                                                               | `primary` · `secondary` · `ghost` · `danger`; `sm` · `md` · `lg`; `loading` sets `aria-busy` and disables |
| `TextField`                                                                            | Visible label; hint and error wired through `aria-describedby`; `aria-invalid` on error                   |
| `Alert`                                                                                | `role="alert"` for danger, `role="status"` otherwise                                                      |
| `Card`, `Badge`, `PageHeader`, `Spinner`, `Logo`, `FullPageLoading`, `FullPageMessage` | Layout and status primitives                                                                              |

## Interaction rules

- Every interactive element shows the global `:focus-visible` outline (brand-600, 2 px offset).
- Motion is minimal and disabled under `prefers-reduced-motion`.
- Mobile (< 1024 px): sidebar becomes a modal drawer with a close button, Escape-to-close, focus moved in and restored on close.
- Each page has a single `h1` via `PageHeader`; a skip link targets `#main`.

## Screenshots

Real captures in `docs/screenshots/` (refresh with `npm run e2e:screenshots`).
