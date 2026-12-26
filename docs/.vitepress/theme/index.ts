import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import { nextTick } from 'vue';
import { renderMermaid, watchTheme } from './mermaid';
import './custom.css';

const theme: Theme = {
  extends: DefaultTheme,
  enhanceApp({ router }) {
    if (typeof window === 'undefined') return;
    const draw = () => void nextTick(() => renderMermaid());
    router.onAfterRouteChange = draw;
    window.addEventListener('load', draw, { once: true });
    watchTheme();
  },
};

export default theme;
