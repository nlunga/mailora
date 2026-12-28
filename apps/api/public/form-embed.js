/*! Mailora form embed (ADR-0014). Embedded: <div data-mailora-form="ID"></div>
 * Pop-up: <script src=".../api/f/embed.js" data-mailora-popup="ID" async></script>
 * Renders inside a Shadow DOM with textContent only, and sends no cookies. */
(function () {
  'use strict';
  var me = document.currentScript;
  if (!me || !me.src) return;
  var base = new URL(me.src).origin;
  var ID = /^[A-Za-z0-9]{16}$/;
  var HEX = /^#[0-9a-fA-F]{6}$/;
  var done = (window.__mailoraForms = window.__mailoraForms || {});

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    for (var k in attrs || {})
      if (attrs[k] !== null && attrs[k] !== false)
        n.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    if (text) n.textContent = text;
    return n;
  }
  function hex(v, d) {
    return HEX.test(v) ? v : d;
  }
  function getForm(id, refresh) {
    return fetch(base + '/api/f/' + id + (refresh ? '?refresh=1' : ''), {
      credentials: 'omit',
    }).then(function (r) {
      if (!r.ok) throw new Error('unavailable');
      return r.json();
    });
  }
  function css(s) {
    var a = hex(s.accent, '#4f46e5'),
      bg = hex(s.background, '#ffffff'),
      tx = hex(s.text, '#111827');
    var r = Math.max(0, Math.min(24, s.radius | 0));
    return (
      ':host{all:initial;display:block}*{box-sizing:border-box}' +
      '.f{font:15px/1.5 -apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:' +
      tx +
      ';background:' +
      bg +
      ';border-radius:' +
      r +
      'px;padding:20px;max-width:480px}' +
      'h2{margin:0 0 8px;font-size:20px;line-height:1.3}p{margin:0 0 12px}.c{font-size:12px;opacity:.85}' +
      'fieldset{border:0;padding:0;min-width:0}label,legend{display:block;padding:0;font-weight:600;font-size:13px;margin:0 0 4px}.k{display:flex;gap:8px;font-weight:400}.k input{flex:none}' +
      '.d{margin:0 0 12px}input:not([type=checkbox]):not([type=radio]),select,textarea{width:100%;padding:9px 11px;font:inherit;color:#111827;background:#fff;border:1px solid #c4c9d4;border-radius:' +
      Math.min(r, 12) +
      'px}' +
      ':focus-visible{outline:3px solid ' +
      a +
      ';outline-offset:2px}' +
      '[aria-invalid=true]{border-color:#b42318}.e{color:#b42318;font-size:13px;margin:4px 0 0}' +
      'button.s{width:100%;padding:11px;font:inherit;font-weight:600;color:#fff;background:' +
      a +
      ';border:0;border-radius:' +
      r +
      'px;cursor:pointer}' +
      'button.s[disabled]{opacity:.6}.m{padding:10px 12px;border-radius:8px;background:rgba(0,0,0,.05)}.h{position:absolute;left:-9999px}' +
      '.o{position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;padding:16px;z-index:2147483647}' +
      '.o .f{position:relative;width:100%;box-shadow:0 10px 40px rgba(0,0,0,.3)}.x{position:absolute;top:6px;right:8px;background:none;border:0;font-size:24px;line-height:1;cursor:pointer;color:inherit;padding:6px}'
    );
  }

  /** Styles go into `root` (a shadow root), the form box into `parent` (the root or an overlay in it). */
  function build(def, root, parent, onClose) {
    root.appendChild(el('style', null, css(def.style || {})));
    var box = el('div', { class: 'f' });
    var uid = 'm' + def.id;
    var token = def.token;
    var issued = Date.now();
    if (onClose) {
      var x = el('button', { type: 'button', class: 'x', 'aria-label': 'Close' }, '\u00d7');
      x.addEventListener('click', onClose);
      box.appendChild(x);
    }
    if (def.heading) box.appendChild(el('h2', { id: uid + 'h' }, def.heading));
    if (def.intro) box.appendChild(el('p', null, def.intro));
    var status = el('div', { role: 'status', 'aria-live': 'polite' });
    var form = el('form', { novalidate: true });
    var inputs = {};
    def.fields.forEach(function (f, i) {
      var wrap = el('div', { class: 'd' });
      var id = uid + 'f' + i;
      var o = f.options || [];
      var optional = f.required ? '' : ' (optional)';
      var many = f.type === 'checkboxes';
      var group = many || f.type === 'radio';
      var err = el('p', { class: 'e', id: id + 'e', hidden: true });
      var input;
      function pick(type, value, text) {
        var l = el('label', { class: 'k' });
        var c = el('input', { type: type, name: f.name, value: value, required: f.required });
        l.appendChild(c);
        l.appendChild(document.createTextNode(text));
        wrap.appendChild(l);
        return c;
      }
      if (group) {
        wrap = el('fieldset', { class: 'd', role: many ? null : 'radiogroup' });
        wrap.appendChild(el('legend', null, f.label + optional));
        var picks = o.map(function (v) {
          return pick(many ? 'checkbox' : 'radio', v, v);
        });
        input = picks[0];
      } else if (f.type === 'checkbox') {
        input = pick('checkbox', null, f.label);
      } else {
        var tag = f.type === 'select' || f.type === 'textarea' ? f.type : 'input';
        input = el(tag, {
          id: id,
          name: f.name,
          type: tag === 'input' ? f.type : null,
          required: f.required,
          placeholder: f.placeholder || null,
          autocomplete:
            { first_name: 'given-name', last_name: 'family-name' }[f.name] ||
            (/^(email|tel|url)$/.test(f.type) ? f.type : null),
        });
        if (tag === 'select')
          [''].concat(o).forEach(function (v) {
            input.appendChild(el('option', { value: v }, v || f.placeholder || 'Choose'));
          });
        wrap.appendChild(el('label', { for: id }, f.label + optional));
        wrap.appendChild(input);
      }
      wrap.appendChild(err);
      if (input)
        inputs[f.name] = {
          input: input,
          mark: group ? wrap : input,
          err: err,
          required: f.required,
          get: function () {
            if (!group) return f.type === 'checkbox' ? input.checked : input.value;
            var on = picks
              .filter(function (c) {
                return c.checked;
              })
              .map(function (c) {
                return c.value;
              });
            return many ? on : on[0] || '';
          },
        };
      form.appendChild(wrap);
    });
    var hp = el('input', {
      type: 'text',
      name: 'mlr_website',
      tabindex: '-1',
      autocomplete: 'off',
      'aria-hidden': 'true',
      class: 'h',
    });
    form.appendChild(hp);
    if (def.consentText) form.appendChild(el('p', { class: 'c' }, def.consentText));
    if (def.privacyUrl && /^https:\/\//.test(def.privacyUrl)) {
      var pp = el('p', { class: 'c' });
      pp.appendChild(
        el(
          'a',
          { href: def.privacyUrl, target: '_blank', rel: 'noopener noreferrer' },
          'Privacy policy',
        ),
      );
      form.appendChild(pp);
    }
    var btn = el('button', { type: 'submit', class: 's' }, def.buttonLabel);
    form.appendChild(btn);
    box.appendChild(status);
    box.appendChild(form);
    parent.appendChild(box);

    function showErrors(errors) {
      var first = null;
      for (var name in inputs) {
        var msg = errors && errors[name] && errors[name][0];
        inputs[name].err.hidden = !msg;
        inputs[name].err.textContent = msg || '';
        if (msg) {
          inputs[name].mark.setAttribute('aria-invalid', 'true');
          inputs[name].mark.setAttribute('aria-describedby', inputs[name].err.id);
          first = first || inputs[name].input;
        } else {
          inputs[name].mark.removeAttribute('aria-invalid');
          inputs[name].mark.removeAttribute('aria-describedby');
        }
      }
      if (first) first.focus();
    }
    function values() {
      var v = { mlr_token: token, mlr_website: hp.value };
      for (var name in inputs) v[name] = inputs[name].get();
      return v;
    }
    function post(again) {
      return fetch(base + '/api/f/' + def.id, {
        method: 'POST',
        credentials: 'omit',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(values()),
      }).then(function (r) {
        return r
          .json()
          .catch(function () {
            return {};
          })
          .then(function (b) {
            if (r.ok) return b;
            var code = b.error && b.error.code;
            if (code === 'FORM_RETRY' && !again) {
              // Fresh token, then wait out the minimum fill time and send once more.
              return getForm(def.id, true)
                .then(function (d) {
                  token = d.token;
                  issued = Date.now();
                  return new Promise(function (ok) {
                    setTimeout(ok, 2100);
                  });
                })
                .then(function () {
                  return post(true);
                });
            }
            var e = new Error(
              (b.error && b.error.message) || 'Something went wrong. Please try again.',
            );
            e.fields = b.error && b.error.fieldErrors;
            throw e;
          });
      });
    }
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var missing = {};
      for (var name in inputs) {
        var i = inputs[name].input;
        // false (not ticked), '' or an empty list.
        if (inputs[name].required && !String(inputs[name].get() || '').trim())
          missing[name] = ['Please fill this in.'];
        else if (
          i.type === 'email' &&
          i.value &&
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(i.value.trim())
        )
          missing[name] = ['Enter a valid email address.'];
      }
      showErrors(missing);
      if (Object.keys(missing).length) return;
      btn.disabled = true;
      status.textContent = '';
      var wait = Math.max(0, 2100 - (Date.now() - issued));
      new Promise(function (ok) {
        setTimeout(ok, wait);
      })
        .then(function () {
          return post(false);
        })
        .then(
          function (res) {
            if (res.redirectUrl && /^https:\/\//.test(res.redirectUrl)) {
              window.location.assign(res.redirectUrl);
              return;
            }
            form.remove();
            status.className = 'm';
            status.textContent = res.message;
          },
          function (e) {
            btn.disabled = false;
            if (e.fields) showErrors(e.fields);
            status.textContent = e.message;
          },
        );
    });
    var firstName = Object.keys(inputs)[0];
    return firstName && inputs[firstName].input;
  }

  function embed(node) {
    var id = node.getAttribute('data-mailora-form');
    if (!ID.test(id) || node.__mailora) return;
    node.__mailora = true;
    getForm(id).then(
      function (def) {
        var root = node.attachShadow({ mode: 'open' });
        build(def, root, root);
      },
      function () {},
    );
  }

  function popup(id) {
    if (!ID.test(id) || done[id]) return;
    done[id] = true;
    // Holds the time until which the pop-up stays hidden. Checked before any
    // request, so a pop-up that will not open costs no request and no view.
    var key = 'mailora-popup-until-' + id;
    try {
      if (+localStorage.getItem(key) > Date.now()) return;
    } catch {
      // Storage blocked (private mode): show the pop-up every visit.
    }
    getForm(id, true).then(
      function (def) {
        var p = def.popup || {};
        var shown = false;
        function open() {
          if (shown) return;
          shown = true;
          try {
            localStorage.setItem(key, String(Date.now() + (p.frequencyDays || 30) * 864e5));
          } catch {
            // Storage blocked (private mode): show the pop-up every visit.
          }
          fetch(base + '/api/f/' + id + '/view', { method: 'POST', credentials: 'omit' }).catch(
            function () {
              // A view that was not counted changes nothing for the visitor.
            },
          );
          var before = document.activeElement;
          var host = el('div', { 'data-mailora-popup-host': id });
          document.body.appendChild(host);
          function close() {
            document.removeEventListener('keydown', onKey);
            host.remove();
            if (before && before.focus) before.focus();
          }
          var root = host.attachShadow({ mode: 'open' });
          function onKey(e) {
            if (e.key === 'Escape') return close();
            if (e.key !== 'Tab') return;
            // Keep Tab inside the dialog (AUD-229): from the last control back to the
            // first, and the reverse; focus that left it comes back in.
            var all = overlay.querySelectorAll(
              'input:not([disabled]):not([type=hidden]),button:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href]',
            );
            if (!all.length) return;
            var head = all[0];
            var tail = all[all.length - 1];
            var at = root.activeElement;
            if (e.shiftKey ? at === head || !at : at === tail || !at) {
              e.preventDefault();
              (e.shiftKey ? tail : head).focus();
            }
          }
          var overlay = el('div', { class: 'o', role: 'dialog', 'aria-modal': 'true' });
          if (def.heading) overlay.setAttribute('aria-labelledby', 'm' + id + 'h');
          else overlay.setAttribute('aria-label', 'Sign up');
          var first = build(def, root, overlay, close);
          root.appendChild(overlay);
          overlay.addEventListener('click', function (e) {
            if (e.target === overlay) close();
          });
          document.addEventListener('keydown', onKey);
          if (first) first.focus();
        }
        if (
          p.trigger === 'exit' &&
          window.matchMedia &&
          window.matchMedia('(pointer:fine)').matches
        ) {
          document.addEventListener('mouseout', function h(e) {
            if (!e.relatedTarget && e.clientY <= 0) {
              document.removeEventListener('mouseout', h);
              open();
            }
          });
        } else {
          setTimeout(open, Math.max(0, Math.min(600, p.delaySeconds | 0)) * 1000);
        }
      },
      function () {},
    );
  }

  function scan() {
    var nodes = document.querySelectorAll('[data-mailora-form]');
    for (var i = 0; i < nodes.length; i++) embed(nodes[i]);
  }
  var pid = me.getAttribute('data-mailora-popup');
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      scan();
      if (pid) popup(pid);
    });
  } else {
    scan();
    if (pid) popup(pid);
  }
})();
