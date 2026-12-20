import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Vite builds the web app into dist/; Wrangler serves it next to the Worker.
// For development, run `npm run dev`: the Worker on :8787 and Vite on :5173 (which forwards /api to it).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy: { '/api': 'http://127.0.0.1:8787', '/a/': 'http://127.0.0.1:8787' } },
});
