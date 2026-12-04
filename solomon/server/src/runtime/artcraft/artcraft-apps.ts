// ARTCRAFT CRAFTING APPS — the seven open-source creative engines Solomon may drive, and where each is installed.
//
// ArtCraft's Crafting Apps (github.com/storytold, getartcraft.com/apps) are seven clean-room apps written in
// Rust, each licensed MIT OR Apache-2.0, each with a headless CLI, a JSON control channel and an MCP server.
// They are independent alternatives with Adobe-familiar workflows. They contain no Adobe code, and Adobe did
// not open-source anything. Solomon drives them as installed programs: nothing is vendored, linked or
// redistributed, and the ArtCraft names and logos are the ArtCraft Team's trademarks (not open source).
//
// Open source is an ally here. If a bug is found while driving an app, the fix goes upstream to its repo.
//
// The verdicts below are from the 2026-10-06 sandbox evaluation (docs/ARTCRAFT_EVALUATION_2026-10-06.md):
// each app was built from the pinned commit and run on the pipeline task named here, inside a network-denied
// OS sandbox. No working tool is replaced: every app is opt-in, reached only when the operator names it.
//
// Detection is filesystem only. Nothing is downloaded, built or installed by this module.

import { existsSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { getDataRoot } from '../../utils/runtime-paths.js';
import { sha256FileStreamed } from './artcraft-fs.js';

export const ARTCRAFT_APP_IDS = ['photocraft', 'vectorcraft', 'filmcraft', 'lightcraft', 'effectcraft', 'printcraft', 'designcraft'] as const;
export type ArtcraftAppId = typeof ARTCRAFT_APP_IDS[number];

/** USABLE_NOW: did the pipeline task as asked. USABLE_WITH_WORKAROUNDS: did it with a stated workaround.
 *  WATCH_LIST: not for real work yet; driven only on an explicit request, and Solomon says so. */
export type ArtcraftVerdict = 'USABLE_NOW' | 'USABLE_WITH_WORKAROUNDS' | 'WATCH_LIST';

export interface ArtcraftApp {
  id: ArtcraftAppId;
  name: string;
  /** The headless CLI binary name. */
  cli: string;
  repo: string;
  /** SPDX expression checked in the workspace Cargo.toml, both LICENSE files and NOTICE at the pinned commit. */
  licenseSpdx: 'MIT OR Apache-2.0';
  /** The commit and version the evaluation built and ran. */
  verifiedCommit: string;
  verifiedVersion: string;
  /** The upstream project's own label for itself at the pinned commit. */
  upstreamStatus: 'early alpha' | 'in development';
  /** The Ronin engine this app serves. */
  serves: string;
  /** The real pipeline task the evaluation ran. */
  pipelineTask: string;
  verdict: ArtcraftVerdict;
  verdictWhy: string;
  /** What Solomon says before running it, when the verdict is not USABLE_NOW. */
  caution: string | null;
  /** Every network path in the app, as read from its source. The CLI calls Solomon makes use none of them. */
  networkPaths: string;
}

export const ARTCRAFT_APPS: readonly ArtcraftApp[] = [
  {
    id: 'photocraft', name: 'PhotoCraft', cli: 'photocraft-cli', repo: 'https://github.com/storytold/photocraft',
    licenseSpdx: 'MIT OR Apache-2.0', verifiedCommit: '909efc0f6df0a684d270019384e355c850642e42', verifiedVersion: '0.2.0',
    upstreamStatus: 'early alpha', serves: 'Blog and Instagram visuals (Content Studio)',
    pipelineTask: 'Edit a carousel image: centre crop to 4:5, size to 1080×1350, auto tone, headline, JPEG.',
    verdict: 'USABLE_NOW',
    verdictWhy: 'The scripted edit ran in 0.6 s at a 131 MB peak and wrote a 1080×1350 JPEG that PhotoCraft and ffprobe both read back. Scripted edits only: generative fill and hands-on retouching were not tested.',
    caution: null,
    networkPaths: 'None in the CLI. The desktop app opens a loopback-only, token-authenticated control channel when asked.',
  },
  {
    id: 'vectorcraft', name: 'VectorCraft', cli: 'vectorcraft-cli', repo: 'https://github.com/storytold/vectorcraft',
    licenseSpdx: 'MIT OR Apache-2.0', verifiedCommit: 'aafd565b99f958ede843a357904ef3819df714da', verifiedVersion: '0.3.1',
    upstreamStatus: 'in development', serves: 'Thumbnails and cards',
    pipelineTask: 'Make a 1280×720 thumbnail card with a two-line headline, exported to PNG and SVG.',
    verdict: 'USABLE_NOW',
    verdictWhy: 'Drew the card (background, accent bar, two headline lines) and exported PNG and SVG in 0.2 s. New shapes get a black 1 px stroke by default, as in Illustrator, so the job sets the stroke to none.',
    caution: null,
    networkPaths: 'None in the CLI. The MCP server can connect to a running app on loopback.',
  },
  {
    id: 'filmcraft', name: 'FilmCraft', cli: 'filmcraft-cli', repo: 'https://github.com/storytold/filmcraft',
    licenseSpdx: 'MIT OR Apache-2.0', verifiedCommit: '771b614ad4c3fbefda5d668ce4384504b8c13f6d', verifiedVersion: '0.2.1',
    upstreamStatus: 'in development', serves: 'Ronin Clipper / Content Studio',
    pipelineTask: 'Cut a 15 s 1080×1920 reel from a longer clip with the Clipper transcript burned in as captions.',
    verdict: 'USABLE_WITH_WORKAROUNDS',
    verdictWhy: 'The reel came out right (1080×1920 H.264 + AAC, 15.03 s, captions on the transcript timing), but the software encode took about 50 s on an idle 4-core host (110 s while builds shared the CPU) at a 1.2 GB peak; the same cut through ffmpeg (no captions) took 5.5 s. Captions burn in only when the export asks for it (burnCaptions); the job does.',
    caution: 'FilmCraft\'s encoder is slow: a 15-second reel took about 50 seconds and 1.2 GB of memory in testing, so it waits for the heavy slot and runs in the background. The Clipper stays the default for reels.',
    networkPaths: 'Whisper model download (HTTPS to huggingface.co) only in builds with the optional `whisper` feature, and only on request. The default CLI build has no HTTP client.',
  },
  {
    id: 'lightcraft', name: 'LightCraft', cli: 'lightcraft-cli', repo: 'https://github.com/storytold/lightcraft',
    licenseSpdx: 'MIT OR Apache-2.0', verifiedCommit: '265248c86fa3267709aea45633d0d135331e180c', verifiedVersion: '0.2.1',
    upstreamStatus: 'in development', serves: 'Media library',
    pipelineTask: 'Ingest a photo folder into a library album and export web-size previews.',
    verdict: 'USABLE_NOW',
    verdictWhy: 'Imported a folder of 8 JPEG/PNG photos into a persistent library in 0.2 s, auto-developed and exported 1080 px JPEGs in 0.7 s; originals are never modified. RAW files were not tested (none on hand).',
    caution: null,
    networkPaths: 'None in the CLI. The desktop app can open an OpenStreetMap link in the browser.',
  },
  {
    id: 'effectcraft', name: 'EffectCraft', cli: 'effectcraft-cli', repo: 'https://github.com/storytold/effectcraft',
    licenseSpdx: 'MIT OR Apache-2.0', verifiedCommit: '2fadd14f09bb064cab8f1f8fe85af601a08b6e53', verifiedVersion: '0.3.1',
    upstreamStatus: 'in development', serves: 'Reel motion graphics',
    pipelineTask: 'Render a 3 s 1080×1920 title card with a fade-in for a reel.',
    verdict: 'USABLE_WITH_WORKAROUNDS',
    verdictWhy: 'An After Effects-style script built the card and EffectCraft rendered 3 s of 1080×1920 H.264 in 5.1 s at a 339 MB peak. AE scripts break lines with "\\r", which EffectCraft draws as a space; the job uses "\\n". Only a simple title card was tested.',
    caution: 'EffectCraft is young: simple title cards render cleanly in testing; richer motion work has not been tested.',
    networkPaths: 'Optional segmentation model downloads (MobileSAM, MediaPipe) through curl, only when the operator asks for one.',
  },
  {
    id: 'printcraft', name: 'PrintCraft', cli: 'printcraft-cli', repo: 'https://github.com/storytold/printcraft',
    licenseSpdx: 'MIT OR Apache-2.0', verifiedCommit: '55c581760ab389b88f08997ab235eecdf1a1b002', verifiedVersion: '0.2.1',
    upstreamStatus: 'early alpha', serves: 'PDF deliverables (thesis, proposals)',
    pipelineTask: 'Generate a proposal PDF from text, with title, author, a header and page numbers.',
    verdict: 'USABLE_WITH_WORKAROUNDS',
    verdictWhy: 'The PDF job ran in 0.03 s at a 15 MB peak; pdfinfo and pdftotext read the title, author, pages and footer. Characters outside WinAnsi (→, ✓) print as "?", so Solomon folds those to ASCII first. Plain-text layout only.',
    caution: 'PrintCraft lays out plain text only; designed proposals stay on the existing PDF pipeline.',
    networkPaths: 'None in the CLI. The desktop app checks GitHub for a new release only when Help ▸ Check for updates is clicked.',
  },
  {
    id: 'designcraft', name: 'DesignCraft', cli: 'designcraft-cli', repo: 'https://github.com/storytold/designcraft',
    licenseSpdx: 'MIT OR Apache-2.0', verifiedCommit: 'd582277cc79c4bc9cee174b25b13fb11e6957aa5', verifiedVersion: '0.2.1',
    upstreamStatus: 'in development', serves: 'One-pagers and proposals',
    pipelineTask: 'Lay out a Letter one-pager (headline band and body), exported to PDF with a PNG preview.',
    verdict: 'USABLE_WITH_WORKAROUNDS',
    verdictWhy: 'The scripted layout exported a one-page Letter PDF and PNG in 0.2 s. An unknown swatch name in a paragraph style is accepted silently and the text then vanishes from the PDF; the job uses the real "[Paper]" swatch and checks for overset text.',
    caution: 'DesignCraft is young: the one-pager template is tested, free-form layouts are not.',
    networkPaths: 'None in the CLI. The MCP server can connect to a running app on loopback.',
  },
];

export function artcraftApp(id: ArtcraftAppId): ArtcraftApp {
  const app = ARTCRAFT_APPS.find((a) => a.id === id);
  if (!app) throw new Error(`ARTCRAFT_UNKNOWN_APP: ${id}`);
  return app;
}

// ── Detection ───────────────────────────────────────────────────────────────────────────────────────

/** PIN_MISMATCH: SOLOMON_<APP>_CLI_SHA256 is set and the binary's bytes do not match it, so it is never run. */
export type ArtcraftInstallState = 'AVAILABLE' | 'NOT_INSTALLED' | 'PIN_MISMATCH';

export interface ArtcraftInstall {
  app: ArtcraftAppId;
  state: ArtcraftInstallState;
  ok: boolean;
  bin: string | null;
  source: 'env' | 'env-dir' | 'solomon-dir' | 'path' | null;
  /** True when SOLOMON_<APP>_CLI_SHA256 is set (the binary is hashed only then). */
  pinned: boolean;
  /** The binary's sha256 when pinned, else null. */
  sha256: string | null;
  reason: string;
  remediation: string;
}

export interface ArtcraftResolverHost {
  env: NodeJS.ProcessEnv;
  isFile: (path: string) => boolean;
  /** Solomon's own install folder for ArtCraft CLIs (default <data root>/artcraft/bin). */
  solomonBinDir: () => string | null;
  /** sha256 of a file's bytes (only asked when a pin is set). */
  sha256: (path: string) => string;
}

const LIVE_HOST: ArtcraftResolverHost = {
  env: process.env,
  isFile: (p) => { try { return existsSync(p) && statSync(p).isFile(); } catch { return false; } },
  solomonBinDir: () => { try { return join(getDataRoot(), 'artcraft', 'bin'); } catch { return null; } },
  sha256: (p) => sha256FileStreamed(p),
};

function envKey(app: ArtcraftAppId): string {
  return `SOLOMON_${app.toUpperCase()}_CLI`;
}

export function artcraftPinEnvKey(app: ArtcraftAppId): string {
  return `${envKey(app)}_SHA256`;
}

/** The operator's sha256 pin for an app's binary: null when unset, '' when set to something that is not a sha256. */
export function artcraftPin(app: ArtcraftAppId, env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = String(env[artcraftPinEnvKey(app)] ?? '').trim().toLowerCase();
  if (!raw) return null;
  return /^[0-9a-f]{64}$/.test(raw) ? raw : '';
}

/**
 * Where an app's CLI is. First hit wins: SOLOMON_<APP>_CLI (an absolute path to the binary) →
 * SOLOMON_ARTCRAFT_BIN_DIR/<cli> → <data root>/artcraft/bin/<cli> → <cli> on PATH. Filesystem only:
 * this never runs the binary, so AVAILABLE means "found", and only a run proves it works.
 * With SOLOMON_<APP>_CLI_SHA256 set, the found binary must hash to it, or it is PIN_MISMATCH and never run
 * (the engine checks the pin again against the bytes it hashes right before the run).
 */
export function resolveArtcraftApp(id: ArtcraftAppId, host: ArtcraftResolverHost = LIVE_HOST): ArtcraftInstall {
  const app = artcraftApp(id);
  const exe = process.platform === 'win32' ? `${app.cli}.exe` : app.cli;
  const remediation = `Build it with \`cargo build --release -p ${app.cli}\` in a clone of ${app.repo}, then put ${exe} in <data root>/artcraft/bin, or set SOLOMON_ARTCRAFT_BIN_DIR to its folder (or ${envKey(id)} to the binary).`;
  const pin = artcraftPin(id, host.env);
  const found = (bin: string, source: ArtcraftInstall['source']): ArtcraftInstall => {
    if (pin === null) return { app: id, state: 'AVAILABLE', ok: true, bin, source, pinned: false, sha256: null, reason: `${app.name} found at ${bin}.`, remediation: '' };
    const sha256 = host.sha256(bin);
    if (pin === sha256) return { app: id, state: 'AVAILABLE', ok: true, bin, source, pinned: true, sha256, reason: `${app.name} found at ${bin}; its sha256 matches the pin.`, remediation: '' };
    const why = pin === '' ? `${artcraftPinEnvKey(id)} is not a sha256 (64 hex characters)` : `${app.name} at ${bin} hashes to ${sha256.slice(0, 12)}…, not the pinned ${pin.slice(0, 12)}…`;
    return { app: id, state: 'PIN_MISMATCH', ok: false, bin, source, pinned: true, sha256, reason: `${why}, so it will not be run.`, remediation: `Rebuild ${app.cli} from ${app.verifiedCommit.slice(0, 7)} or set ${artcraftPinEnvKey(id)} to the new binary's sha256.` };
  };
  const explicit = String(host.env[envKey(id)] ?? '').trim();
  if (explicit) {
    if (isAbsolute(explicit) && host.isFile(explicit)) return found(explicit, 'env');
    return { app: id, state: 'NOT_INSTALLED', ok: false, bin: null, source: null, pinned: pin !== null, sha256: null, reason: `${envKey(id)} is set to ${explicit}, which is not an existing absolute file.`, remediation };
  }
  const dir = String(host.env.SOLOMON_ARTCRAFT_BIN_DIR ?? '').trim();
  if (dir && isAbsolute(dir) && host.isFile(join(dir, exe))) return found(join(dir, exe), 'env-dir');
  const own = host.solomonBinDir();
  if (own && host.isFile(join(own, exe))) return found(join(own, exe), 'solomon-dir');
  for (const part of String(host.env.PATH ?? '').split(delimiter)) {
    if (part && isAbsolute(part) && host.isFile(join(part, exe))) return found(join(part, exe), 'path');
  }
  return { app: id, state: 'NOT_INSTALLED', ok: false, bin: null, source: null, pinned: pin !== null, sha256: null, reason: `${app.name} (${exe}) is not installed on this computer.`, remediation };
}

/** Every app's install state, for the doctor route and the "ArtCraft status" answer. */
export function artcraftDoctor(host: ArtcraftResolverHost = LIVE_HOST): Array<ArtcraftInstall & { name: string; verdict: ArtcraftVerdict; serves: string }> {
  return ARTCRAFT_APPS.map((app) => ({ ...resolveArtcraftApp(app.id, host), name: app.name, verdict: app.verdict, serves: app.serves }));
}
