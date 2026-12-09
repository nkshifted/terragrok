// Pages takes the build output, and the Earth tiles (13 GB) live on R2, so the build copies
// viewer/public without its worlds folder.
import fs from 'node:fs';
import path from 'node:path';

/** `relPath` is relative to viewer/public. Segment match, so `worldsmith.txt` is kept. */
export function shouldCopy(relPath) {
  const first = relPath.split(/[\\/]/)[0];
  return first !== 'worlds';
}

export function copyPublicPlugin() {
  let publicDir;
  let outDir;
  return {
    name: 'copy-public-without-worlds',
    apply: 'build',
    configResolved(config) {
      publicDir = config.publicDir;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    writeBundle() {
      if (!publicDir || !fs.existsSync(publicDir)) return;
      fs.cpSync(publicDir, outDir, {
        recursive: true,
        filter: (src) => shouldCopy(path.relative(publicDir, src)),
      });
    },
  };
}
