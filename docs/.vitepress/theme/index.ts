import DefaultTheme from 'vitepress/theme';
import { useData, type Theme } from 'vitepress';
import { h, nextTick } from 'vue';
import { renderMermaid, watchTheme } from './mermaid';
import { zoomImages } from './zoom';
import './custom.css';

// The way back to the app, in the help edition only (it is served at /docs/).
// `target` keeps VitePress from treating /app as one of its own pages.
const openApp = () => h('a', { href: '/app', target: '_self', class: 'open-app' }, 'Open Mailora');

const theme: Theme = {
  extends: DefaultTheme,
  Layout: () => {
    const inApp = useData().site.value.base === '/docs/';
    return h(
      DefaultTheme.Layout,
      null,
      inApp ? { 'nav-bar-content-after': openApp, 'nav-screen-content-after': openApp } : {},
    );
  },
  enhanceApp({ router }) {
    if (typeof window === 'undefined') return;
    const draw = () =>
      void nextTick(() => {
        void renderMermaid();
        zoomImages();
      });
    router.onAfterRouteChange = draw;
    window.addEventListener('load', draw, { once: true });
    watchTheme();
  },
};

export default theme;
