/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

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

export default defineConfig(({ mode }) => {
  const isArtifact = mode === 'artifact';
  return {
    plugins: [react(), ...(isArtifact ? [viteSingleFile()] : [pwaHead])],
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
