/**
 * Hosted form pages (ADR-0014): landing pages, thank-you and confirmation
 * pages, rendered by the API with no JavaScript. Every value is escaped;
 * colours were checked against a hex pattern and URLs against https:// when
 * the form was saved. Each response carries its own strict CSP.
 */
import {
  FORM_HONEYPOT_FIELD,
  FORM_TOKEN_FIELD,
  type FormKind,
  type FormStyle,
  type PublicFormField,
} from '@mailora/shared';
import { escapeHtml as esc } from '../../mail/templates.js';

export interface PageForm {
  publicId: string;
  kind: FormKind;
  heading: string;
  intro: string;
  imageUrl: string | null;
  fields: PublicFormField[];
  buttonLabel: string;
  consentText: string;
  privacyUrl: string | null;
  style: FormStyle;
  organisationName: string;
}

const DEFAULT_STYLE: FormStyle = {
  accent: '#4f46e5',
  background: '#ffffff',
  text: '#111827',
  radius: 8,
};

/** Paragraphs from plain text: blank lines separate paragraphs, single breaks become <br>. */
function paragraphs(text: string, className: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p class="${className}">${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function layout(input: {
  title: string;
  style?: FormStyle;
  body: string;
  noindex?: boolean;
}): string {
  const s = input.style ?? DEFAULT_STYLE;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${input.noindex ? '<meta name="robots" content="noindex">' : ''}
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${esc(input.title)}</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#f4f5f7;color:${s.text};font:16px/1.5 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{max-width:520px;margin:0 auto;padding:32px 16px}
.card{background:${s.background};border-radius:${s.radius}px;padding:28px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{margin:0 0 12px;font-size:24px;line-height:1.25}
.intro{margin:0 0 16px}
img.hero{display:block;width:100%;height:auto;border-radius:${s.radius}px;margin:0 0 20px}
.field{margin:0 0 14px}
label,legend{display:block;padding:0;font-weight:600;font-size:14px;margin:0 0 4px}
fieldset{border:0;padding:0;min-width:0}
.opt{font-weight:400}
.choices.inline{display:flex;flex-wrap:wrap;gap:4px 20px}
input:not([type=checkbox]):not([type=radio]),select,textarea{display:block;width:100%;padding:10px 12px;font:inherit;color:#111827;background:#fff;border:1px solid #c4c9d4;border-radius:${Math.min(s.radius, 12)}px}
input:focus-visible,select:focus-visible,textarea:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid ${s.accent};outline-offset:2px}
.check{display:flex;gap:8px;align-items:flex-start;font-weight:400}
.check input{flex:none;margin:3px 0 0;width:18px;height:18px;accent-color:${s.accent}}
.error{color:#b42318;font-size:14px;margin:4px 0 0}
[aria-invalid=true]{border-color:#b42318}
.consent{font-size:13px;opacity:.85;margin:4px 0 16px}
button{display:inline-block;width:100%;padding:12px 18px;font:inherit;font-weight:600;color:#fff;background:${s.accent};border:0;border-radius:${s.radius}px;cursor:pointer}
.notice{padding:12px 14px;border-radius:8px;margin:0 0 16px;background:#eef4ff}
.alert{padding:12px 14px;border-radius:8px;margin:0 0 16px;background:#fef3f2;color:#912018}
.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
footer{font-size:12px;opacity:.7;text-align:center;margin:16px 0 0}
a{color:inherit}
</style></head>
<body><main>${input.body}</main></body></html>`;
}

function field(
  f: PublicFormField,
  submitted: string | string[],
  error: string | undefined,
  index: number,
): string {
  const id = `f${index}`;
  const errorId = `${id}-error`;
  const described = error ? ` aria-describedby="${errorId}" aria-invalid="true"` : '';
  const errorHtml = error ? `<p class="error" id="${errorId}">${esc(error)}</p>` : '';
  const chosen = Array.isArray(submitted) ? submitted : [submitted];
  const value = chosen.at(-1) ?? '';
  const name = `name="${esc(f.name)}"`;
  const optional = f.required ? '' : ' <span class="opt">(optional)</span>';
  const required = f.required ? ' required' : '';
  const options = f.options ?? [];
  if (f.type === 'checkbox') {
    return `<div class="field"><label class="check"><input type="checkbox" ${name} id="${id}"${value ? ' checked' : ''}${required}${described}> ${esc(f.label)}</label>${errorHtml}</div>`;
  }
  if (f.type === 'radio' || f.type === 'checkboxes') {
    const type = f.type === 'radio' ? 'radio' : 'checkbox';
    const role = f.type === 'radio' ? ' role="radiogroup"' : '';
    // Short answers (yes or no, a rating) sit on one line.
    const inline = options.every((o) => o.length <= 3) ? ' inline' : '';
    const items = options
      .map(
        (o) =>
          `<label class="check"><input type="${type}" ${name} value="${esc(o)}"${chosen.includes(o) ? ' checked' : ''}> ${esc(o)}</label>`,
      )
      .join('');
    return `<fieldset class="field"${role}${described}><legend>${esc(f.label)}${optional}</legend><div class="choices${inline}">${items}</div>${errorHtml}</fieldset>`;
  }
  const label = `<label for="${id}">${esc(f.label)}${optional}</label>`;
  if (f.type === 'select') {
    const items = options
      .map((o) => `<option value="${esc(o)}"${o === value ? ' selected' : ''}>${esc(o)}</option>`)
      .join('');
    return `<div class="field">${label}<select ${name} id="${id}"${required}${described}><option value="">${esc(f.placeholder || 'Choose')}</option>${items}</select>${errorHtml}</div>`;
  }
  const placeholder = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : '';
  if (f.type === 'textarea') {
    return `<div class="field">${label}<textarea ${name} id="${id}" rows="4" maxlength="500"${placeholder}${required}${described}>\n${esc(value)}</textarea>${errorHtml}</div>`;
  }
  const complete =
    f.type === 'email' || f.type === 'tel' || f.type === 'url'
      ? f.type
      : f.name === 'first_name'
        ? 'given-name'
        : f.name === 'last_name'
          ? 'family-name'
          : null;
  const extra = complete ? ` autocomplete="${complete}"` : '';
  return `<div class="field">${label}<input type="${f.type}" ${name} id="${id}" value="${esc(value)}"${placeholder}${required}${extra}${described}>${errorHtml}</div>`;
}

export function renderFormPage(
  form: PageForm,
  state: {
    token: string;
    values?: Record<string, string | string[]>;
    errors?: Record<string, string[]>;
    /** Shown instead of the form after a successful submission. */
    message?: string;
    alert?: string;
  },
): string {
  const heading = form.heading || `Subscribe to ${form.organisationName}`;
  if (state.message) {
    return layout({
      title: heading,
      style: form.style,
      noindex: true,
      body: `<div class="card"><h1>${esc(heading)}</h1><div role="status">${paragraphs(state.message, 'intro')}</div></div>${footer(form.organisationName)}`,
    });
  }
  const values = state.values ?? {};
  const errors = state.errors ?? {};
  const fields = form.fields
    .map((f, i) => field(f, values[f.name] ?? '', errors[f.name]?.[0], i))
    .join('');
  const privacy = form.privacyUrl
    ? ` <a href="${esc(form.privacyUrl)}" rel="noopener noreferrer" target="_blank">Privacy policy</a>`
    : '';
  const consent =
    form.consentText || privacy
      ? `<div class="consent">${paragraphs(form.consentText, 'consent-p')}${privacy ? `<p class="consent-p">${privacy.trim()}</p>` : ''}</div>`
      : '';
  const alert = state.alert ? `<div class="alert" role="alert">${esc(state.alert)}</div>` : '';
  const image = form.imageUrl ? `<img class="hero" src="${esc(form.imageUrl)}" alt="">` : '';
  return layout({
    title: heading,
    style: form.style,
    body: `<div class="card">${image}<h1>${esc(heading)}</h1>${paragraphs(form.intro, 'intro')}${alert}
<form method="post" action="/f/${esc(form.publicId)}" novalidate>
<input type="hidden" name="${FORM_TOKEN_FIELD}" value="${esc(state.token)}">
<div class="hp" aria-hidden="true"><label>Leave this empty <input type="text" name="${FORM_HONEYPOT_FIELD}" tabindex="-1" autocomplete="off"></label></div>
${fields}${consent}<button type="submit">${esc(form.buttonLabel)}</button>
</form></div>${footer(form.organisationName)}`,
  });
}

function footer(organisationName: string): string {
  return `<footer>${esc(organisationName)} · Powered by Mailora</footer>`;
}

/** A simple page with a heading, text and optionally one button that POSTs back to this URL. */
export function renderMessagePage(input: {
  title: string;
  text: string;
  organisationName?: string;
  style?: FormStyle;
  button?: string;
  status?: 'status' | 'alert';
}): string {
  const role = input.status === 'alert' ? 'alert' : 'status';
  const button = input.button
    ? `<form method="post"><button type="submit">${esc(input.button)}</button></form>`
    : '';
  return layout({
    title: input.title,
    style: input.style,
    noindex: true,
    body: `<div class="card"><h1>${esc(input.title)}</h1><div role="${role}">${paragraphs(input.text, 'intro')}</div>${button}</div>${input.organisationName ? footer(input.organisationName) : ''}`,
  });
}

/**
 * CSP for hosted pages: no scripts at all, inline styles only, https images,
 * forms posting to this origin (and to the redirect's origin, which a 303
 * after the post leads to). Framing: anywhere, or only the listed domains.
 */
export function pageCsp(
  input: { allowedDomains?: readonly string[]; redirectUrl?: string | null } = {},
): string {
  const formAction = ["'self'"];
  if (input.redirectUrl) {
    try {
      formAction.push(new URL(input.redirectUrl).origin);
    } catch {
      // Validated when saved; ignore anything else.
    }
  }
  const domains = input.allowedDomains ?? [];
  const ancestors =
    domains.length === 0 ? '*' : ["'self'", ...domains.map((d) => `https://${d}`)].join(' ');
  return [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    // The organisation's own library images are served from this origin (ADR-0022).
    "img-src 'self' https: data:",
    `form-action ${formAction.join(' ')}`,
    `frame-ancestors ${ancestors}`,
    "base-uri 'none'",
  ].join('; ');
}
