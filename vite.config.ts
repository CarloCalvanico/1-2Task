/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Plugin } from 'vite';

// Two build targets from one codebase:
//   --mode web       -> dist/ (installable PWA for Vercel)
//   --mode artifact  -> dist-artifact/index.html (single self-contained file for claude.ai)
// PWA tags for the hosted build only (the artifact page must not reference other files).
const pwaHead = {
  name: 'pwa-head',
  transformIndexHtml: () => [
    {
      tag: 'link',
      attrs: { rel: 'manifest', href: '/manifest.webmanifest' },
      injectTo: 'head' as const,
    },
    {
      tag: 'link',
      attrs: { rel: 'icon', href: '/icon.svg', type: 'image/svg+xml' },
      injectTo: 'head' as const,
    },
    {
      tag: 'link',
      attrs: { rel: 'apple-touch-icon', href: '/icon-192.png' },
      injectTo: 'head' as const,
    },
    { tag: 'meta', attrs: { name: 'theme-color', content: '#1d6a86' }, injectTo: 'head' as const },
  ],
};

/**
 * Writes this build's id and hashed asset list into dist/sw.js, so each deploy precaches exactly
 * the files its shell references (and the old cache is dropped). Fails if the placeholders are gone.
 */
function swPrecache(outDir: string): Plugin {
  let assets: string[] = [];
  return {
    name: 'sw-precache',
    apply: 'build',
    generateBundle(_opts, bundle) {
      assets = Object.keys(bundle)
        .filter((f) => f.startsWith('assets/') && !f.endsWith('.map'))
        .map((f) => `/${f}`)
        .sort();
    },
    closeBundle() {
      const swPath = join(outDir, 'sw.js');
      const sw = readFileSync(swPath, 'utf8');
      const hash = createHash('sha256').update(assets.join('\n'));
      for (const f of readdirSync('public').sort())
        hash.update(f).update(readFileSync(join('public', f)));
      const id = hash.digest('hex').slice(0, 12);
      const out = sw
        .replace("const BUILD_ID = 'dev';", `const BUILD_ID = '${id}';`)
        .replace('const PRECACHE = [];', `const PRECACHE = ${JSON.stringify(assets)};`);
      if (out === sw || !out.includes(id) || !assets.length)
        throw new Error('sw-precache: placeholders not found in sw.js or no assets');
      writeFileSync(swPath, out);
    },
  };
}

export default defineConfig(({ mode }) => {
  const isArtifact = mode === 'artifact';
  return {
    plugins: [
      react(),
      ...(isArtifact ? [viteSingleFile()] : [pwaHead, swPrecache(resolve('dist'))]),
    ],
    publicDir: isArtifact ? false : 'public',
    define: {
      __BUILD_TARGET__: JSON.stringify(isArtifact ? 'artifact' : 'web'),
      // The artifact never talks to Google directly; it uses the viewer's connectors.
      ...(isArtifact ? { 'import.meta.env.VITE_GOOGLE_CLIENT_ID': JSON.stringify('') } : {}),
    },
    build: {
      outDir: isArtifact ? 'dist-artifact' : 'dist',
      emptyOutDir: true,
      target: 'es2022',
      sourcemap: !isArtifact,
    },
    test: {
      environment: 'node',
      include: ['src/**/*.test.{ts,tsx}', 'tests/unit/**/*.test.{ts,tsx}'],
      setupFiles: ['./tests/setup.ts'],
      coverage: {
        provider: 'v8',
        include: ['src/domain/**', 'src/scheduler/**', 'src/sync/**'],
        exclude: ['**/*.test.ts', '**/*.test.tsx', '**/fixtures/**'],
        reporter: ['text-summary', 'text', 'json-summary'],
        // Spec §7: at least 80% line coverage on each of the three core folders.
        thresholds: {
          'src/domain/**': { lines: 80 },
          'src/scheduler/**': { lines: 80 },
          'src/sync/**': { lines: 80 },
        },
      },
    },
  };
});
