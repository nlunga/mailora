/**
 * Click a screenshot to see it full size. One <dialog> for the site, so Escape,
 * focus and the backdrop come from the browser; a plain click anywhere closes it.
 */
let box: HTMLDialogElement | null = null;

function dialog(): HTMLDialogElement {
  if (box) return box;
  box = document.createElement('dialog');
  box.className = 'zoom';
  box.addEventListener('click', () => box?.close());
  document.body.append(box);
  return box;
}

function open(img: HTMLImageElement): void {
  const big = document.createElement('img');
  big.src = img.src;
  big.alt = img.alt;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  const d = dialog();
  d.setAttribute('aria-label', img.alt || 'Screenshot');
  d.replaceChildren(close, big);
  d.showModal();
}

/** Make the page's screenshots open full size; safe to call again after navigation. */
export function zoomImages(): void {
  for (const img of document.querySelectorAll<HTMLImageElement>('.vp-doc img')) {
    if (img.dataset.zoom || img.closest('a')) continue;
    img.dataset.zoom = 'on';
    img.tabIndex = 0;
    img.setAttribute('role', 'button');
    img.setAttribute('aria-label', `${img.alt} (enlarge)`);
    img.addEventListener('click', () => open(img));
    img.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      open(img);
    });
  }
}
