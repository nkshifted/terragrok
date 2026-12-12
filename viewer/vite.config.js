import { resolve } from 'path';
import { defineConfig } from 'vite';
import { copyPublicPlugin } from './build/copyPublic.js';

export default defineConfig({
  server: {
    proxy: {
      '/api': {
        // The terrain server: STAGE2_PORT as scripts/dev.sh sets it
        target: `http://127.0.0.1:${process.env.STAGE2_PORT || 8765}`,
        changeOrigin: true,
      },
    },
  },
  plugins: [copyPublicPlugin()],
  build: {
    copyPublicDir: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        planet: resolve(__dirname, 'planet.html'),
      },
    },
  },
});
