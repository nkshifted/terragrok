// The quest game (games/quest/, outside this folder) at /geoquest/: on the dev server straight from its
// folder, and in the build as pages of the site.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const VIEWER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const QUEST_DIR = path.resolve(VIEWER_DIR, '../games/quest');
const BASE = '/geoquest/';
/** Where the build keeps a copy of the game's folder while it runs: Vite builds only pages inside the viewer. */
export const STAGED_DIR = path.join(VIEWER_DIR, 'geoquest');

/** The file an address under /geoquest/ stands for, there or not; null for any other address. */
export function questFile(url) {
  let asked;
  try {
    asked = decodeURIComponent(url.split(/[?#]/)[0]);
  } catch {
    return null;
  }
  if (!asked.startsWith(BASE)) return null;
  const file = path.join(QUEST_DIR, asked.slice(BASE.length) || 'index.html');
  return file.startsWith(QUEST_DIR + path.sep) ? file : null;
}

export function gamePagesPlugin() {
  return {
    name: 'game-pages',
    apply: 'serve',
    enforce: 'pre', // ahead of Vite's own reading of /geoquest/… as a path inside the viewer
    config: () => ({
      // Naming a folder drops the default one, so the viewer's is named too
      server: { fs: { allow: [VIEWER_DIR, QUEST_DIR] } },
      // The game's folder has no node_modules: its three is the viewer's, the same copy
      resolve: { dedupe: ['three'] },
    }),
    /** The game's scripts and styles, which then go through Vite's transforms like the viewer's. */
    resolveId(id) {
      const file = questFile(id);
      if (!file || !fs.existsSync(file)) return null;
      const query = id.indexOf('?');
      return query < 0 ? file : file + id.slice(query);
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url || '';
        if (url.split('?')[0] === '/geoquest') {
          res.writeHead(302, { location: BASE + url.slice('/geoquest'.length) });
          res.end();
          return;
        }
        const file = questFile(url);
        if (!file?.endsWith('.html')) return next();
        // Not left to Vite, which would answer with the explorer's own page
        if (!fs.existsSync(file)) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          res.end(`There is no ${path.basename(file)} in games/quest/`);
          return;
        }
        try {
          const page = `${BASE}${path.relative(QUEST_DIR, file)}`;
          const html = await server.transformIndexHtml(page, fs.readFileSync(file, 'utf8'), url);
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
          res.end(html);
        } catch (err) {
          next(err);
        }
      });
    },
  };
}

/** The game's pages, by the name the build knows each by. */
export function questPages(dir = QUEST_DIR) {
  const pages = fs.readdirSync(dir).filter((name) => name.endsWith('.html'));
  return Object.fromEntries(pages.map((name) => [`geoquest-${path.basename(name, '.html')}`, path.join(STAGED_DIR, name)]));
}

/**
 * The game in the build: its pages come out under geoquest/ in the output. Vite names a built page by
 * where it is inside the viewer, so the game's folder is copied in for the length of the build, without
 * its tests.
 */
export function gameBuildPlugin() {
  return {
    name: 'game-build',
    apply: 'build',
    config() {
      fs.rmSync(STAGED_DIR, { recursive: true, force: true });
      fs.cpSync(QUEST_DIR, STAGED_DIR, { recursive: true, filter: (src) => path.basename(src) !== 'tests' });
      return { build: { rollupOptions: { input: questPages() } } };
    },
    closeBundle() {
      fs.rmSync(STAGED_DIR, { recursive: true, force: true });
    },
  };
}
