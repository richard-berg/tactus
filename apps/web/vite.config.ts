import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';
import { SPA_HEADERS } from './security-headers.ts';
import { pseudoMessages } from './pseudo-plugin.ts';

const API_ORIGIN = process.env['TACTUS_API_ORIGIN'] ?? 'http://127.0.0.1:8080';
// Only the Worker handles envelopes. Dev and preview have no ingest route.
const proxy = { '^/api(?!/_sentry(?:[/?]|$))': API_ORIGIN };

export default defineConfig({
  plugins: [
    {
      name: 'tactus-static-headers',
      apply: 'build',
      generateBundle() {
        const lines = Object.entries(SPA_HEADERS).map(
          ([name, value]) => '  ' + name + ': ' + value,
        );
        this.emitFile({
          type: 'asset',
          fileName: '_headers',
          source: ['/*', ...lines, ''].join('\n'),
        });
      },
    },
    react(),
    tailwindcss(),
    pseudoMessages(process.env['VITE_TACTUS_PSEUDO_LOCALE'] === 'true'),
  ],
  // Workspace packages resolve from src/, without building them first.
  resolve: { conditions: ['@tactus/source', ...defaultClientConditions] },
  envPrefix: 'VITE_TACTUS_',
  build: { assetsInlineLimit: 0, sourcemap: 'hidden' },
  server: { proxy },
  preview: { proxy, headers: SPA_HEADERS },
});
