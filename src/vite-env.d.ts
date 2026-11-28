/// <reference types="vite/client" />

declare const __BUILD_TARGET__: 'web' | 'artifact';

interface ImportMetaEnv {
  readonly VITE_GOOGLE_CLIENT_ID?: string;
}
