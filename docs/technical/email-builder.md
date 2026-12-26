# Email builder

The builder edits an **email document**, a validated JSON structure, never raw HTML. The same
document model is used by the browser (editing, checks) and the server (validation, rendering), from
`packages/shared/src/email/` ([ADR-0006](../adr/0006-email-document-model-and-renderer.md),
[ADR-0007](../adr/0007-email-designs-and-builder.md),
[ADR-0008](../adr/0008-templates-sections-brand-kits.md)).

## The document

```mermaid
flowchart TB
  D["Document (version 1)<br/>settings: width, colours, font, preheader"] --> R1[Row]
  D --> R2[Row …up to 100]
  R1 --> C1["Column (1–4 per row,<br/>widths add to 100%)"]
  R1 --> C2[Column]
  C1 --> B1[Heading]
  C1 --> B2[Text: rich text spans]
  C1 --> B3[Image]
  C2 --> B4[Button]
  C2 --> B5[Divider, spacer, social,<br/>menu, video, HTML]
```

- **Ten block types:** heading, text, image, button, divider, spacer, social, menu, video (a linked
  thumbnail) and HTML.
- **Text is structured:** paragraphs and lists of spans with bold, italic, underline, strike and link
  marks. It is never stored as markup, so it cannot carry a script.
- **Every value that reaches markup is constrained:** colours `#rrggbb`, fonts from a fixed list of
  web-safe stacks, bounded sizes, links that are http(s), `mailto:`, `tel:` or a merge tag, images
  over http(s).
- **Limits:** 100 rows, 50 blocks per column, 500 blocks, 20 KB per HTML block.
- **Responsive:** rows stack on phones unless told not to; a row can be desktop-only or mobile-only.
- **Drafts may be incomplete.** A missing link or image is reported by the design checks
  (`lintEmailDocument`), not refused, so work in progress can be saved.

## Merge tags

`{{ contact.first_name | there }}`: a field name and an optional fallback. Names are the standard
contact fields, the organisation's custom fields (`contact.<key>`), `organisation.name` and
`unsubscribe_url`. The renderer replaces each tag with a random per-render token whose context
(text, whole link, part of a link) decides how the contact's value is escaped, so a value can never
become markup or a `javascript:` link ([Rendering pipeline](./rendering.md)).

## Saving: revisions and autosave

```mermaid
sequenceDiagram
  participant E as Builder
  participant A as API
  participant P as PostgreSQL
  E->>E: edit (pure model: model.ts, drop.ts)
  E->>A: PUT /api/designs/:id { revision: 7, document }
  A->>P: UPDATE … WHERE id = $1 AND revision = 7
  alt saved
    A-->>E: 200 { revision: 8 }
  else someone saved first
    A-->>E: 409 REVISION_CONFLICT
    E->>E: offer to reload or save a copy
  end
```

- Each design has a **revision number**. A save names the revision it started from; if another tab
  or person saved since, it is refused rather than overwriting their work. There is no real-time
  co-editing, by design.
- The builder **autosaves** a moment after changes stop (`use-autosave.ts`), and on leaving.
- **Undo and redo** work on the in-memory document; every operation is a pure function of the
  document, which keeps them simple and testable.

## Preview

The preview asks the server for the real rendering (`POST /api/email/preview`) and shows it in a
sandboxed iframe at desktop, tablet and mobile widths, with sample data for merge tags. What the
reader sees is what will be sent.

## Templates, history, sections and brand kits

| Feature         | How it works                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Templates       | Designs of kind `template`, edited in the same builder; built-in templates live in code (`modules/templates/library.ts`)             |
| Version history | A snapshot at most every 10 minutes while saving, plus named versions; restoring can be undone                                       |
| Saved sections  | Rows saved for reuse, copied into a design with a link to their version; updated in a design only when chosen                        |
| Brand kits      | Logo, colours, fonts and button style; one default for new designs; applied in one undoable step; off-brand warnings                 |
| Campaign emails | Each campaign owns a private copy (kind `campaign`), editable only while the campaign is a draft ([Campaign engine](./campaigns.md)) |

## Code

| Path                                                     | What                                                              |
| -------------------------------------------------------- | ----------------------------------------------------------------- |
| `packages/shared/src/email/`                             | Document schema, merge tags, design checks, brand kit application |
| `apps/web/src/features/designs/builder/`                 | The builder: canvas, library, inspector, autosave                 |
| `apps/api/src/modules/designs/`                          | Saving, revisions, versions, campaign locks                       |
| `apps/api/src/modules/templates/`, `sections/`, `brand/` | Templates, saved sections, brand kits                             |
