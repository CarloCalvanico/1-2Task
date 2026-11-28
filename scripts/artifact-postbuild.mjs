/**
 * Turns dist-artifact/index.html (a full single-file document from vite-plugin-singlefile) into the
 * artifact page form: no doctype/html/head/body of our own (claude.ai wraps the page in its own
 * skeleton), a <title> and the viewport-fit meta first, then styles, the root element and scripts.
 * Also checks that the page makes no external requests (no src/href to http(s) resources).
 */
import { readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2] ?? 'dist-artifact/index.html';
const html = readFileSync(file, 'utf8');

const head = /<head[^>]*>([\s\S]*?)<\/head>/i.exec(html)?.[1] ?? '';
const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? '';
const title = /<title>([\s\S]*?)<\/title>/i.exec(head)?.[1]?.trim() ?? '1-2Task';
const styles = [...head.matchAll(/<style[^>]*>[\s\S]*?<\/style>/gi)].map((m) => m[0]);
const scripts = [...(head + body).matchAll(/<script[^>]*>[\s\S]*?<\/script>/gi)].map((m) =>
  m[0].replace(/\s+crossorigin(=("[^"]*"|'[^']*'))?/i, ''),
);
const bodyWithoutScripts = body.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '').trim();

const out = [
  `<title>${title}</title>`,
  '<meta name="claude:viewport-fit-sides" content="cover">',
  // claude.ai's skeleton adds a viewport meta too; this one keeps the file usable standalone.
  '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
  '<meta name="color-scheme" content="light dark">',
  ...styles,
  bodyWithoutScripts,
  ...scripts,
  '',
].join('\n');

// No external resources: scripts, styles and images must all be inline.
const external = [
  ...out.matchAll(/<(script|link|img|iframe)\b[^>]*\b(src|href)\s*=\s*["']?(https?:)?\/\//gi),
];
if (external.length) {
  console.error(
    'artifact-postbuild: external resources found:',
    external.map((m) => m[0]).slice(0, 5),
  );
  process.exit(1);
}
writeFileSync(file, out);
console.log(
  `artifact-postbuild: ${file} (${(out.length / 1024).toFixed(1)} kB, ${scripts.length} script, ${styles.length} style)`,
);
