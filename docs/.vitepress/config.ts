// Mailora documentation site (slice 21c). Markdown under docs/ is the source;
// this builds it into a static site with search, diagrams and version details.
//   npm run docs:dev      local preview with live reload
//   npm run docs:build    static site in docs/.vitepress/dist
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type DefaultTheme } from 'vitepress';
import type MarkdownIt from 'markdown-it';

const docsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoDir = path.resolve(docsDir, '..');
const REPO_URL = 'https://github.com/nlunga/mailora';

const pkg = JSON.parse(readFileSync(path.join(repoDir, 'package.json'), 'utf8')) as {
  version: string;
};
function gitCommit(): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf8',
    }).trim();
  } catch {
    return 'unknown';
  }
}
const commit = process.env.MAILORA_DOCS_COMMIT ?? gitCommit();
const builtOn = new Date().toISOString().slice(0, 10);
export const versionLabel = `v${pkg.version} · ${commit}`;

// --- sidebar ------------------------------------------------------------------
// Pages listed in `order` come first, in that order; any other page in the
// folder follows alphabetically, so a new page is never left out.
function titleOf(file: string): string {
  const text = readFileSync(file, 'utf8');
  const heading = /^#\s+(.+)$/m.exec(text);
  return heading ? heading[1].replace(/`/g, '').trim() : path.basename(file, '.md');
}
function section(
  dir: string,
  text: string,
  order: string[] = [],
  opts: { collapsed?: boolean } = {},
): DefaultTheme.SidebarItem {
  const abs = path.join(docsDir, dir);
  const files = existsSync(abs)
    ? readdirSync(abs).filter((f) => f.endsWith('.md') && f !== 'index.md' && f !== 'README.md')
    : [];
  const names = files.map((f) => f.replace(/\.md$/, ''));
  const sorted = [
    ...order.filter((n) => names.includes(n)),
    ...names.filter((n) => !order.includes(n)).sort(),
  ];
  const items: DefaultTheme.SidebarItem[] = sorted.map((n) => ({
    text: titleOf(path.join(abs, `${n}.md`)),
    link: `/${dir}/${n}`,
  }));
  if (existsSync(path.join(abs, 'index.md')) || existsSync(path.join(abs, 'README.md')))
    items.unshift({ text: 'Overview', link: `/${dir}/` });
  return { text, items, collapsed: opts.collapsed ?? false };
}
function pages(text: string, files: string[], collapsed = true): DefaultTheme.SidebarItem {
  return {
    text,
    collapsed,
    items: files
      .filter((f) => existsSync(path.join(docsDir, `${f}.md`)))
      .map((f) => ({ text: titleOf(path.join(docsDir, `${f}.md`)), link: `/${f}` })),
  };
}

const tutorialOrder = [
  'first-campaign',
  'import-and-segment',
  'design-an-email',
  'sign-up-form',
  'welcome-automation',
  'faq',
  'glossary',
];
const userManualOrder = [
  'getting-started',
  'organisations-and-team',
  'audiences-and-contacts',
  'imports-and-exports',
  'segments',
  'email-builder',
  'templates-and-reusable-content',
  'brand-kits',
  'images',
  'campaigns',
  'test-emails-and-scheduling',
  'automations',
  'forms',
  'analytics',
  'deliverability',
  'integrations',
  'billing',
  'settings',
];
const technicalOrder = [
  'architecture',
  'technology-stack',
  'project-structure',
  'database',
  'api',
  'authentication',
  'authorisation',
  'multi-tenancy',
  'email-builder',
  'rendering',
  'campaigns',
  'queues',
  'automations',
  'delivery',
  'webhooks',
  'security',
  'performance',
  'logging-and-monitoring',
  'backup-and-recovery',
  'troubleshooting',
  'DESIGN_SYSTEM',
];
const campaignGuideOrder = [
  'sending-setup',
  'sending-domain',
  'audience-and-consent',
  'design-and-testing',
  'scheduling-and-monitoring',
  'bounces-and-unsubscribes',
  'improving-deliverability',
];

const deploymentOrder = [
  'single-vps',
  'environment',
  'email-and-dns',
  'operations',
  'scaling',
  'troubleshooting',
];

// --- links to files outside docs/ -------------------------------------------
// The Markdown links scripts and configuration by relative path, which works
// on GitHub; on the site those files do not exist, so point them at GitHub.
function repoLinks(md: MarkdownIt): void {
  const original = md.renderer.rules.link_open;
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const href = token.attrGet('href');
    const relativePath = (env as { relativePath?: string }).relativePath;
    if (href && relativePath && !/^[a-z]+:|^#|^\//i.test(href)) {
      const [target, hash = ''] = href.split('#');
      const resolved = path.resolve(path.dirname(path.join(docsDir, relativePath)), target);
      if (
        resolved.startsWith(docsDir + path.sep) &&
        /^README(\.md)?$/.test(path.basename(target))
      ) {
        // A folder's README.md is served as its index page (see `rewrites`);
        // the Markdown keeps README.md so the link also works on GitHub.
        const folder = path.posix.dirname(target);
        token.attrSet('href', `${folder === '.' ? '.' : folder}/${hash ? `#${hash}` : ''}`);
      } else if (!resolved.startsWith(docsDir + path.sep)) {
        const inRepo = path.relative(repoDir, resolved).split(path.sep).join('/');
        const kind = target.endsWith('/') || !path.extname(target) ? 'tree' : 'blob';
        token.attrSet('href', `${REPO_URL}/${kind}/main/${inRepo}${hash ? `#${hash}` : ''}`);
        token.attrSet('target', '_blank');
        token.attrSet('rel', 'noreferrer');
      }
    }
    return original
      ? original(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options);
  };
}

// --- Mermaid ------------------------------------------------------------------
// ```mermaid fences become placeholders that the theme renders in the browser
// (docs/.vitepress/theme/mermaid.ts), in light or dark to match the page.
function mermaidFences(md: MarkdownIt): void {
  const fence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    if (token.info.trim() === 'mermaid') {
      const source = md.utils.escapeHtml(token.content);
      return `<div v-pre class="mermaid-diagram" data-source="${encodeURIComponent(token.content)}"><pre class="mermaid-source">${source}</pre></div>`;
    }
    return fence ? fence(tokens, idx, options, env, self) : self.renderToken(tokens, idx, options);
  };
}

// --- literal {{ }} ----------------------------------------------------------------
// Vue reads {{ }} as a template expression. The docs use it literally (merge
// tags such as {{contact.first_name}}, Docker format strings), so escape it in
// inline code and text; fenced code blocks are already left alone.
function literalBraces(md: MarkdownIt): void {
  const escape = (html: string) =>
    html.replace(/\{\{/g, '&#123;&#123;').replace(/\}\}/g, '&#125;&#125;');
  for (const rule of ['code_inline', 'text'] as const) {
    const original = md.renderer.rules[rule];
    md.renderer.rules[rule] = (tokens, idx, options, env, self) =>
      escape(
        original
          ? original(tokens, idx, options, env, self)
          : md.utils.escapeHtml(tokens[idx].content),
      );
  }
}

export default defineConfig({
  title: 'Mailora',
  description: 'Mailora documentation: user manual, campaign guide, deployment and technical',
  lang: 'en-GB',
  cleanUrls: true,
  // A folder's README.md is its landing page, as on GitHub.
  rewrites: { 'deployment/README.md': 'deployment/index.md' },
  lastUpdated: false,
  head: [['meta', { name: 'theme-color', content: '#c93f0c' }]],
  markdown: {
    config: (md) => {
      repoLinks(md);
      mermaidFences(md);
      literalBraces(md);
    },
  },
  themeConfig: {
    nav: [
      { text: 'Tutorials', link: '/tutorials/' },
      { text: 'User manual', link: '/user-manual/' },
      { text: 'Campaign guide', link: '/campaign-guide/' },
      { text: 'Deployment', link: '/deployment/' },
      { text: 'Technical', link: '/technical/' },
      {
        text: versionLabel,
        items: [
          {
            text: `Version ${pkg.version}, commit ${commit}`,
            link: `${REPO_URL}/commit/${commit}`,
          },
          { text: `Built ${builtOn}`, link: `${REPO_URL}/commits/main` },
          { text: 'Project status', link: '/PROJECT_STATUS' },
        ],
      },
    ],
    sidebar: {
      '/tutorials/': [
        section('tutorials', 'Tutorials', tutorialOrder),
        section('user-manual', 'User manual', userManualOrder, { collapsed: true }),
      ],
      '/user-manual/': [
        section('user-manual', 'User manual', userManualOrder),
        section('tutorials', 'Tutorials', tutorialOrder, { collapsed: true }),
      ],
      '/campaign-guide/': [section('campaign-guide', 'Campaign setup guide', campaignGuideOrder)],
      '/deployment/': [section('deployment', 'Deployment', deploymentOrder)],
      '/performance/': [section('performance', 'Performance')],
      '/quality/': [
        section('quality', 'Quality', ['RELEASE_READINESS', 'SECURITY_TESTS', 'COVERAGE']),
      ],
      '/technical/': [
        section('technical', 'Technical', technicalOrder),
        section('adr', 'Architecture decisions', [], { collapsed: true }),
      ],
      '/adr/': [
        section('adr', 'Architecture decisions'),
        section('technical', 'Technical', technicalOrder, { collapsed: true }),
      ],
      '/': [
        pages('Project', [
          'PROJECT_OVERVIEW',
          'PROJECT_STATUS',
          'DEVELOPMENT_ROADMAP',
          'SOFTWARE_REQUIREMENTS_SPECIFICATION',
        ]),
        pages('Strategies', [
          'SYSTEM_ARCHITECTURE',
          'DATABASE_DESIGN',
          'SECURITY_STRATEGY',
          'PERFORMANCE_STRATEGY',
          'TESTING_STRATEGY',
          'DEPLOYMENT_STRATEGY',
          'CODE_REVIEW_STANDARDS',
        ]),
        pages('Quality records', [
          'quality/RELEASE_READINESS',
          'audits/CODEBASE_AUDIT',
          'CODE_REVIEW_LOG',
          'quality/SECURITY_TESTS',
          'quality/COVERAGE',
          'performance/LOAD_TESTS',
        ]),
      ],
    },
    outline: { level: [2, 3], label: 'On this page' },
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: REPO_URL }],
    footer: {
      message: `Mailora ${versionLabel} · documentation built ${builtOn}`,
    },
    docFooter: { prev: 'Previous', next: 'Next' },
  },
});
