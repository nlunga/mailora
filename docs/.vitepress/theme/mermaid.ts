// Renders ```mermaid placeholders (see config.ts) in the browser. Mermaid is
// loaded only on pages that have a diagram, and diagrams are drawn again when
// the reader switches between light and dark.
let counter = 0;

function isDark(): boolean {
  return document.documentElement.classList.contains('dark');
}

export async function renderMermaid(): Promise<void> {
  const nodes = Array.from(document.querySelectorAll<HTMLElement>('.mermaid-diagram'));
  if (nodes.length === 0) return;
  const { default: mermaid } = await import('mermaid');
  const theme = isDark() ? 'dark' : 'default';
  mermaid.initialize({ startOnLoad: false, theme, securityLevel: 'strict' });
  for (const node of nodes) {
    if (node.dataset.theme === theme) continue;
    const source = decodeURIComponent(node.dataset.source ?? '');
    try {
      const { svg } = await mermaid.render(`mermaid-${counter++}`, source);
      node.innerHTML = svg;
      node.dataset.theme = theme;
    } catch (err) {
      // Leave the source visible, so a broken diagram is still readable.
      node.dataset.theme = 'error';
      node.setAttribute('title', err instanceof Error ? err.message : String(err));
    }
  }
}

export function watchTheme(): void {
  new MutationObserver(() => {
    void renderMermaid();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
}
