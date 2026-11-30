/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL?: string; // backend base URL, e.g. http://localhost:4000
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
