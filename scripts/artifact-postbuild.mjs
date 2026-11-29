/**
 * Turns dist-artifact/index.html (a full single-file document from vite-plugin-singlefile) into the
 * artifact page form: no doctype/html/head/body of our own (claude.ai wraps the page in its own
 * skeleton), a <title> and the viewport-fit meta first, then styles, the root element and scripts.
 *
 * Fails the build unless the input has exactly one inline script and one inline style, and if
 * anything would load from the network (tag attributes, srcset, CSS url()/@import).
 */
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2] ?? 'dist-artifact/index.html';
const html = readFileSync(file, 'utf8');
const fail = (msg) => {
  console.error(`artifact-postbuild: ${msg}`);
  process.exit(1);
};

// Split the document by its inline <script>/<style> elements first, so markup-looking text inside
// the bundled code (e.g. "</head>") can't confuse the parsing of the surrounding document.
const scripts = [];
const styles = [];
const shell = html
  .replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (_m, attrs, code) => {
    if (/\bsrc\s*=/.test(attrs)) fail(`external script: <script${attrs}>`);
    // Drop `crossorigin` from the opening tag only (never touch the code).
    scripts.push(
      `<script${attrs.replace(/\s+crossorigin(=("[^"]*"|'[^']*'|\S+))?/i, '')}>${code}</script>`,
    );
    return '';
  })
  .replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs, css) => {
    styles.push(`<style>${css}</style>`);
    return '';
  });
if (scripts.length !== 1 || styles.length !== 1)
  fail(`expected 1 inline script and 1 inline style, found ${scripts.length} and ${styles.length}`);

const head = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(shell)?.[1] ?? '';
const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(shell)?.[1]?.trim() ?? '';
const title = /<title>([\s\S]*?)<\/title>/i.exec(head)?.[1]?.trim() ?? '1-2Task';
const externalLink = /<link\b[^>]*\bhref\s*=\s*["']?(https?:)?\/\//i.exec(head);
if (externalLink) fail(`external link in head: ${externalLink[0]}`);
if (!/<div id="root"><\/div>/.test(body)) fail('root element missing from body');

const out = [
  '<meta charset="utf-8">',
  `<title>${title}</title>`,
  '<meta name="claude:viewport-fit-sides" content="cover">',
  // claude.ai's skeleton adds a viewport meta too; this one keeps the file usable standalone.
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  '<meta name="color-scheme" content="light dark">',
  ...styles,
  body,
  ...scripts,
  '',
].join('\n');

// No external resources in markup or CSS (the e2e test also fails on any network request).
const markup = out.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
const checks = [
  /<(script|link|img|iframe|source|object|embed|video|audio)\b[^>]*\b(src|href|data|poster)\s*=\s*["']?(https?:)?\/\//gi,
  /\bsrcset\s*=\s*["'][^"']*(https?:)?\/\//gi,
  /url\(\s*["']?(https?:)?\/\//gi,
  /@import\s+(url\()?\s*["']?(https?:)?\/\//gi,
];
const external = checks.flatMap((re) => [...markup.matchAll(re)].map((m) => m[0]));
if (external.length) fail(`external resources found: ${external.slice(0, 5).join(' | ')}`);

writeFileSync(file, out);
console.log(
  `artifact-postbuild: ${file} (${(out.length / 1024).toFixed(1)} kB, 1 script, 1 style)`,
);
