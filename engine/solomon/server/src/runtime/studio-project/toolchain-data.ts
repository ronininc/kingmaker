// STUDIO TOOLCHAIN RECORDS — the data half of the studio-project lane. The engine (runner.ts) knows nothing
// about games, Blender or Adobe: it plans from these records. A new app is a new record (plus a recipe in
// recipes.ts when Solomon can drive it headless); a new kind of goal is a new domain below.
//
// Every record says where it came from and when it was checked, so "I found these tools" is grounded in a
// source the operator can open, never a guess. Verified 2026-10-07:
//   • Homebrew cask registry (brew info --cask --json=v2): versions and download hosts for the casks below.
//   • GitHub (storytold/*): the seven ArtCraft apps, their LICENSE-MIT + LICENSE-APACHE files, and the
//     prebuilt macOS command-line zips on each latest release (sizes as published).
// Licences are SPDX ids from each project's own licence file.

export type StudioRole = '3d' | 'raster' | 'vector' | 'photo' | 'video' | 'compositing' | 'motion' | 'audio' | 'engine' | 'pdf' | 'layout';

export type StudioInstall =
  | { kind: 'brew-cask'; cask: string; downloadHost: string; sizeMb: number | null }
  | { kind: 'github-cli-zip'; repo: string; version: string; asset: string; sizeMb: number; binary: string }
  | { kind: 'none' };

export interface StudioToolRecord {
  id: string;
  name: string;
  role: StudioRole;
  /** The closed tool it stands in for, in the operator's words ("open source Adobe tools"). */
  standsInFor: string;
  license: string;
  source: string;
  maturity: 'stable' | 'alpha';
  install: StudioInstall;
  /** Where it lives on a Mac once installed: app bundles and command-line binaries. */
  detect: { apps: string[]; bins: string[] };
  /** The recipe id in recipes.ts that drives it headless, or null when Solomon cannot drive it yet. */
  driver: string | null;
  /** RAM budgeted while it runs headless (MB); the heavy-job admission uses it. */
  peakMb: number;
  /** Words in a goal that ask for this tool by name. */
  names: string[];
  note?: string;
  verified: { at: string; from: string };
}

const HB = { at: '2026-10-07', from: 'Homebrew cask registry (brew info --cask --json=v2)' };
const GH = { at: '2026-10-07', from: 'GitHub storytold/* repository, licence files and latest release' };

const artcraft = (id: string, name: string, role: StudioRole, standsInFor: string, version: string, sizeMb: number, driver: string | null): StudioToolRecord => ({
  id, name, role, standsInFor,
  license: 'MIT OR Apache-2.0',
  source: `https://github.com/storytold/${id}`,
  maturity: 'alpha',
  install: { kind: 'github-cli-zip', repo: `storytold/${id}`, version, asset: `${id}-cli-${version}-macos-universal.zip`, sizeMb, binary: `${id}-cli` },
  detect: { apps: [`/Applications/${name}.app`], bins: [] },
  driver,
  peakMb: 400,
  names: [id, name.toLowerCase(), 'artcraft'],
  note: 'ArtCraft, a clean-room open-source suite in pure Rust (alpha). Headless CLI, JSON control channel and an MCP server; driven through Solomon\'s ArtCraft adapter (runtime/artcraft, evaluated 2026-10-06). For complex jobs as it matures; never swapped in for a working tool.',
  verified: GH,
});

export const STUDIO_TOOLCHAIN: readonly StudioToolRecord[] = [
  {
    id: 'blender', name: 'Blender', role: '3d', standsInFor: 'Maya, 3ds Max and Substance (model, texture, render)',
    license: 'GPL-2.0-or-later', source: 'https://www.blender.org', maturity: 'stable',
    install: { kind: 'brew-cask', cask: 'blender', downloadHost: 'download.blender.org', sizeMb: null },
    detect: { apps: ['/Applications/Blender.app'], bins: ['/opt/homebrew/bin/blender', '/Applications/Blender.app/Contents/MacOS/Blender'] },
    driver: 'blender-game-prop', peakMb: 900, names: ['blender', '3d', 'modeling', 'modelling'], verified: HB,
  },
  {
    id: 'gimp', name: 'GIMP', role: 'raster', standsInFor: 'Photoshop (image editing, textures)',
    license: 'GPL-3.0-or-later', source: 'https://www.gimp.org', maturity: 'stable',
    install: { kind: 'brew-cask', cask: 'gimp', downloadHost: 'download.gimp.org', sizeMb: 177 },
    detect: { apps: ['/Applications/GIMP.app'], bins: ['/Applications/GIMP.app/Contents/MacOS/gimp-console', '/Applications/GIMP.app/Contents/MacOS/gimp'] },
    driver: 'gimp-texture', peakMb: 600, names: ['gimp', 'photoshop'], verified: HB,
  },
  {
    id: 'krita', name: 'Krita', role: 'raster', standsInFor: 'Photoshop (digital painting)',
    license: 'GPL-3.0-or-later', source: 'https://krita.org', maturity: 'stable',
    install: { kind: 'brew-cask', cask: 'krita', downloadHost: 'download.kde.org', sizeMb: 374 },
    detect: { apps: ['/Applications/krita.app'], bins: ['/Applications/krita.app/Contents/MacOS/krita'] },
    driver: null, peakMb: 900, names: ['krita'], note: 'Painting is hand work; Solomon has no headless recipe for it yet.', verified: HB,
  },
  {
    id: 'inkscape', name: 'Inkscape', role: 'vector', standsInFor: 'Illustrator',
    license: 'GPL-2.0-or-later', source: 'https://inkscape.org', maturity: 'stable',
    install: { kind: 'brew-cask', cask: 'inkscape', downloadHost: 'media.inkscape.org', sizeMb: 150 },
    detect: { apps: ['/Applications/Inkscape.app'], bins: ['/Applications/Inkscape.app/Contents/MacOS/inkscape', '/opt/homebrew/bin/inkscape'] },
    driver: 'inkscape-hud', peakMb: 350, names: ['inkscape', 'illustrator'], verified: HB,
  },
  {
    id: 'darktable', name: 'darktable', role: 'photo', standsInFor: 'Lightroom',
    license: 'GPL-3.0-or-later', source: 'https://www.darktable.org', maturity: 'stable',
    install: { kind: 'brew-cask', cask: 'darktable', downloadHost: 'github.com/darktable-org', sizeMb: null },
    detect: { apps: ['/Applications/darktable.app'], bins: ['/Applications/darktable.app/Contents/MacOS/darktable-cli'] },
    driver: null, peakMb: 800, names: ['darktable', 'lightroom'], verified: HB,
  },
  {
    id: 'kdenlive', name: 'Kdenlive', role: 'video', standsInFor: 'Premiere Pro',
    license: 'GPL-3.0-or-later', source: 'https://kdenlive.org', maturity: 'stable',
    install: { kind: 'brew-cask', cask: 'kdenlive', downloadHost: 'cdn.download.kde.org', sizeMb: null },
    detect: { apps: ['/Applications/kdenlive.app'], bins: ['/Applications/kdenlive.app/Contents/MacOS/kdenlive'] },
    driver: null, peakMb: 1200, names: ['kdenlive', 'premiere'], verified: HB,
  },
  {
    id: 'natron', name: 'Natron', role: 'compositing', standsInFor: 'After Effects (node compositing)',
    license: 'GPL-2.0-or-later', source: 'https://natrongithub.github.io', maturity: 'stable',
    install: { kind: 'brew-cask', cask: 'natron', downloadHost: 'github.com/NatronGitHub', sizeMb: null },
    detect: { apps: ['/Applications/Natron.app'], bins: ['/Applications/Natron.app/Contents/MacOS/NatronRenderer'] },
    driver: null, peakMb: 1500, names: ['natron', 'after effects'],
    note: 'Only an Intel build exists (2.5.0, x86_64): on Apple silicon it runs under Rosetta, which costs extra heat and memory.', verified: HB,
  },
  {
    id: 'audacity', name: 'Audacity', role: 'audio', standsInFor: 'Audition',
    license: 'GPL-3.0-or-later', source: 'https://www.audacityteam.org', maturity: 'stable',
    install: { kind: 'brew-cask', cask: 'audacity', downloadHost: 'github.com/audacity', sizeMb: null },
    detect: { apps: ['/Applications/Audacity.app'], bins: [] },
    driver: null, peakMb: 400, names: ['audacity', 'audition'], note: 'No headless command line: driving it means its window.', verified: HB,
  },
  {
    id: 'godot', name: 'Godot', role: 'engine', standsInFor: 'Unity and Unreal (game engine)',
    license: 'MIT', source: 'https://godotengine.org', maturity: 'stable',
    install: { kind: 'brew-cask', cask: 'godot', downloadHost: 'github.com/godotengine', sizeMb: null },
    detect: { apps: ['/Applications/Godot.app'], bins: ['/opt/homebrew/bin/godot'] },
    driver: null, peakMb: 1800, names: ['godot', 'unity', 'unreal', 'game engine'], verified: HB,
  },
  artcraft('vectorcraft', 'VectorCraft', 'vector', 'Illustrator', '0.3.1', 40, 'vectorcraft-card'),
  artcraft('photocraft', 'PhotoCraft', 'raster', 'Photoshop', '0.2.0', 19, null),
  artcraft('filmcraft', 'FilmCraft', 'video', 'Premiere Pro', '0.2.1', 23, null),
  artcraft('lightcraft', 'LightCraft', 'photo', 'Lightroom', '0.2.1', 46, null),
  artcraft('effectcraft', 'EffectCraft', 'motion', 'After Effects', '0.3.1', 52, null),
  artcraft('printcraft', 'PrintCraft', 'pdf', 'Acrobat', '0.2.1', 31, null),
  artcraft('designcraft', 'DesignCraft', 'layout', 'InDesign', '0.2.1', 37, null),
];

/** A kind of goal: which roles it needs, in the order a starter pipeline should run them. */
export interface StudioDomain {
  id: string;
  /** Words in a goal that mean this domain. */
  words: RegExp;
  roles: StudioRole[];
  /** What the starter pipeline proves for this domain, said in the plan. */
  starter: string;
}

export const STUDIO_DOMAINS: readonly StudioDomain[] = [
  {
    id: 'game', words: /\b(?:games?|gaming|aaa|rockstar|level|levels|characters?|props?|game ?assets?)\b/i,
    roles: ['3d', 'raster', 'vector', 'engine', 'audio', 'video', 'compositing', 'photo', 'motion'],
    starter: 'a game prop modelled in 3D, a tileable texture for it, and the game logo as vector art',
  },
  {
    id: 'brand', words: /\b(?:brand(?:ing)?|logos?|posters?|flyers?|print|merch|identity|brand ?kit)\b/i,
    roles: ['vector', 'raster', 'layout', 'pdf', 'photo'],
    starter: 'the mark as vector art, a textured backdrop, and print-ready exports',
  },
  {
    id: 'film', words: /\b(?:films?|movies?|shorts?|videos?|reels?|trailers?|animation|animated|cinematic)\b/i,
    roles: ['3d', 'video', 'compositing', 'motion', 'audio', 'raster', 'vector'],
    starter: 'a rendered 3D shot, a texture plate, and a title card as vector art',
  },
];

/** The fallback when a goal names no domain: a general creative pipeline. */
export const STUDIO_GENERAL_DOMAIN: StudioDomain = {
  id: 'general', words: /$^/, roles: ['3d', 'raster', 'vector', 'photo', 'video', 'audio'], starter: 'one real file from each tool Solomon can drive',
};
