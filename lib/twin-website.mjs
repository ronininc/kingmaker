import { copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function buildTwinWebsite({ animation, directory, theme }) {
  const ronin = theme === 'ronin';
  const copy = ronin
    ? { brand: 'RONIN INC', label: 'Governed operational technology', title: 'Systems with discipline.', description: 'Local intelligence, accountable workflows, and software you can own.', chip: 'Ronin Inc · Kingmaker' }
    : { brand: 'HELIX STUDY', label: 'Staggered motion in two strands', title: 'Motion has structure.', description: 'A double strand in continuous rotation, built with the anime.js animation engine.', chip: 'npm install animejs' };
  const output = join(directory, 'index.html');
  for (const asset of ['helix.js', 'site.css']) {
    await copyFile(new URL('../assets/twin-website/' + asset, import.meta.url), join(directory, asset));
  }
  await copyFile(animation, join(directory, 'anime.esm.min.js'));
  await writeFile(output, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'">
<title>${copy.brand}</title><link rel="stylesheet" href="site.css"><script type="module" src="helix.js"></script></head>
<body data-ronin="${ronin}"><header><strong>${copy.brand}</strong><span>ANIMATION STUDY</span></header>
<main><article><div class="eyebrow">${copy.label}</div><h1>${copy.title}</h1><p>${copy.description}</p><code>${copy.chip}</code></article>
<canvas aria-label="Two illuminated strands rotating around a shared axis"></canvas></main><footer><span>DOUBLE HELIX</span><span>ANIME.JS V4</span></footer></body></html>\n`, { flag: 'wx' });
  return output;
}
