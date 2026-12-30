import { resolve } from 'path';
import { defineConfig } from 'vite';
import { copyPublicPlugin } from './build/copyPublic.js';
import { devSuggestionsPlugin } from './build/devSuggestions.js';
import { gameBuildPlugin, gamePagesPlugin } from './build/gamePages.js';

export default defineConfig({
  resolve: {
    // The names a game imports the Earth and the Kit by. Whole names only: one starts with the other
    alias: [
      { find: /^terragrok\/kit$/, replacement: resolve(__dirname, 'src/kit/index.js') },
      { find: /^terragrok$/, replacement: resolve(__dirname, 'src/earth/index.js') },
    ],
  },
  server: {
    proxy: {
      '/api': {
        // The terrain server: STAGE2_PORT as scripts/dev.sh sets it
        target: `http://127.0.0.1:${process.env.STAGE2_PORT || 8765}`,
        changeOrigin: true,
      },
    },
  },
  plugins: [copyPublicPlugin(), devSuggestionsPlugin(), gamePagesPlugin(), gameBuildPlugin()],
  build: {
    copyPublicDir: false,
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        planet: resolve(__dirname, 'planet.html'),
        earthDemo: resolve(__dirname, 'earth-demo.html'),
      },
    },
  },
});
