import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import { nextTick } from 'vue';
import { renderMermaid, watchTheme } from './mermaid';
import { zoomImages } from './zoom';
import './custom.css';

const theme: Theme = {
  extends: DefaultTheme,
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
