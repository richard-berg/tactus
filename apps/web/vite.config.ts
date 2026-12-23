import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defaultClientConditions, defineConfig } from 'vite';
import { pseudoMessages } from './pseudo-plugin.ts';

const API_ORIGIN = process.env['TACTUS_API_ORIGIN'] ?? 'http://127.0.0.1:8080';
const proxy = { '/api': API_ORIGIN };

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    pseudoMessages(process.env['VITE_TACTUS_PSEUDO_LOCALE'] === 'true'),
  ],
  // Workspace packages resolve from src/, without building them first.
  resolve: { conditions: ['@tactus/source', ...defaultClientConditions] },
  envPrefix: 'VITE_TACTUS_',
  build: { assetsInlineLimit: 0, sourcemap: 'hidden' },
  server: { proxy },
  preview: { proxy },
});
