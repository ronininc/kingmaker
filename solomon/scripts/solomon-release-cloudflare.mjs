import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'fs';
import { execSync } from 'child_process';
import { join, resolve } from 'path';
import os from 'node:os';
import { createHash } from 'node:crypto';

function fail(message) {
  throw new Error(`[release-cloudflare] ${message}`);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderNotice(notice) {
  return `
      <article class="notice">
        <div class="notice-date">${escapeHtml(notice.publicationDate)}</div>
        <h3>${escapeHtml(notice.title)}</h3>
        <dl>
          <dt>Summary</dt>
          <dd>${escapeHtml(notice.summary)}</dd>
          <dt>Evidence</dt>
          <dd>${escapeHtml(notice.evidence)}</dd>
          <dt>Potential Benefits</dt>
          <dd>${escapeHtml(notice.potentialBenefits)}</dd>
          <dt>Potential Risks</dt>
          <dd>${escapeHtml(notice.potentialRisks)}</dd>
          <dt>Open Questions</dt>
          <dd>${escapeHtml(notice.openQuestions)}</dd>
          <dt>Publication Date</dt>
          <dd>${escapeHtml(notice.publicationDate)}</dd>
        </dl>
      </article>`;
}

const metadataPath = join(process.cwd(), 'solomon-release-metadata.json');
const buildInfoPath = join(process.cwd(), 'solomon-build.json');
const installerPath = join(process.cwd(), 'desktop', 'dist', 'Solomon-Setup-1.0.0.exe');
const tempDir = join(process.cwd(), 'temp-cloudflare');
const indexHtmlPath = join(tempDir, 'index.html');
const releaseNotesPath = join(tempDir, 'release-notes.html');
const manifestPath = join(tempDir, 'manifest.json');
const headersPath = join(tempDir, '_headers');
const redirectsPath = join(tempDir, '_redirects');
const zipPath = resolve(process.cwd(), 'ronininc_solomon_FINAL_cloudflare_deploy.zip');

console.log('[release-cloudflare] Generating Cloudflare deploy zip...');

function readJsonIfPresent(filePath) {
  if (!existsSync(filePath)) return {};
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    fail(`Unable to read JSON from ${filePath}: ${error.message}`);
  }
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

const priorMetadata = readJsonIfPresent(metadataPath);
const buildInfo = readJsonIfPresent(buildInfoPath);
if (!existsSync(installerPath)) {
  fail(`Fresh installer missing: ${installerPath}. Run npm run package:test first.`);
}

const version = String(buildInfo.version || priorMetadata.version || '1.0.0');
const sha256 = sha256File(installerPath);
const buildId = String(buildInfo.buildId || priorMetadata.buildId || '');
const builtAt = String(buildInfo.builtAt || priorMetadata.builtAt || 'unknown');
const metadata = { version, sha256, buildId, builtAt };
writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
console.log(`[release-cloudflare] Release metadata synced from current installer: build=${buildId} sha256=${sha256}`);
if (typeof version !== 'string' || version.length === 0) {
  fail('Release metadata version is missing or invalid.');
}
if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
  fail('Release metadata sha256 is missing or invalid.');
}
if (typeof buildId !== 'string' || buildId.length === 0) {
  fail('Release metadata buildId is missing or invalid.');
}

const safeVersion = escapeHtml(version);
const safeBuildId = escapeHtml(buildId);
const safeBuiltAt = escapeHtml(builtAt || 'unknown');
const downloadUrl = `https://github.com/ronininc/solomon-releases/releases/download/SOLOMON_v1_CONTROLLED_RELEASE/Solomon-Setup-${encodeURIComponent(version)}.exe`;
const releaseNotesUrl = '/release-notes.html';
const mission = 'Return technological sovereignty to individuals by building governed software, engineering systems, and local-first infrastructure that maximize human capability rather than platform dependence.';
const publicNotices = [
  {
    title: 'Controlled Customer-Test Release Posture',
    summary: 'Solomon is prepared for controlled Windows customer-test validation, not public mass-market SaaS operation.',
    evidence: 'Local release proofs verify clean install, package smoke, customer runtime, governed voice/text, source-backed internet synthesis, data leakage guard, and RELEASE_GATE_READY. REAL_APPROVED_INTERNET_FETCH_PROVEN and ONLINE_VALIDATION_PROOF_PASS are verified; EXTERNAL_PROVIDER_REASONING_CONFIG_HOLD remains until provider keys are configured.',
    potentialBenefits: 'Pilot customers can inspect governed decisions, Truth Envelopes, auditability, uploaded context, Project Twins, CodeGen proof artifacts, and local-first behavior without hidden network claims.',
    potentialRisks: 'The installer may be unsigned, production deployment must be synced and cache-purged by an operator, and external provider reasoning remains unavailable unless configured.',
    openQuestions: 'When will the operator complete production sync, cache purge, signing decision, and provider-key configuration decision for the August 2 pilot?',
    publicationDate: '2026-06-28',
  },
  {
    title: 'Operator-Mediated Trial Activation',
    summary: 'Controlled customer-test access uses a Ronin-issued 90-day trial activation token after coupon verification; the coupon itself is not embedded in the installer or public artifact.',
    evidence: 'The desktop runtime exposes device activation by request code and activation token. DEV validation licenses are time-limited to 90 days and keep high-risk execution blocked.',
    potentialBenefits: 'Customers can activate a temporary business rollout without exposing licensing keys, private coupon codes, or public self-serve entitlement automation.',
    potentialRisks: 'A customer cannot complete activation until Ronin issues the matching token for that install request code.',
    openQuestions: 'Should the first pilot remain operator-mediated, or should a later release add a governed coupon service after payment and entitlement boundaries are proven?',
    publicationDate: '2026-06-28',
  },
  {
    title: 'Project Twin Scaffolding Notice',
    summary: 'CodeGen and Fabrication produce local, deterministic Project Twin and Build Tree state for inspection.',
    evidence: 'Local snapshots include progress state, dependency map, missing requirements, audit linkage, and platform-neutral visual placeholders.',
    potentialBenefits: 'Customers can restart Solomon and inspect persisted project/build state without relying on external visualization services.',
    potentialRisks: 'Project Twins are not CAD, manufacturing certification, deployment proof, or video generation output.',
    openQuestions: 'Which pilot workflow should receive the first manual restart and restore demonstration?',
    publicationDate: '2026-06-28',
  },
];

const htmlContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="description" content="Ronin Inc. public release page for Solomon governed local-first software infrastructure.">
  <link rel="manifest" href="/manifest.json">
  <title>Ronin Inc. | Governed Software Infrastructure</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #07090f;
      --panel: #10131c;
      --ink: #f1f4f8;
      --muted: #a1abb8;
      --line: #262d3a;
      --accent: #d7b66d;
      --good: #7fd69f;
      --warn: #e6c36f;
      --hold: #ff907c;
    }
    * { box-sizing: border-box; }
    html { scroll-behavior: smooth; }
    body {
      margin: 0;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.6;
    }
    a { color: inherit; }
    .nav {
      position: sticky;
      top: 0;
      z-index: 10;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 24px;
      padding: 18px clamp(18px, 4vw, 56px);
      background: rgba(7, 9, 15, 0.94);
      border-bottom: 1px solid var(--line);
      backdrop-filter: blur(14px);
    }
    .brand { font-weight: 900; letter-spacing: 0.12em; text-transform: uppercase; }
    .nav-links { display: flex; flex-wrap: wrap; gap: 14px; color: var(--muted); font-size: 14px; }
    .nav-links a { text-decoration: none; }
    main { display: grid; gap: 0; }
    section { padding: 72px clamp(18px, 5vw, 72px); border-bottom: 1px solid var(--line); }
    .hero {
      min-height: 86vh;
      display: grid;
      align-content: center;
      gap: 28px;
      background: #07090f;
    }
    .eyebrow { color: var(--accent); font-size: 13px; font-weight: 800; letter-spacing: 0.16em; text-transform: uppercase; }
    h1, h2, h3 { margin: 0; line-height: 1.05; letter-spacing: 0; }
    h1 { max-width: 920px; font-size: clamp(44px, 7vw, 92px); }
    h2 { font-size: clamp(28px, 4vw, 48px); }
    h3 { font-size: 22px; }
    p { margin: 0; color: var(--muted); max-width: 860px; }
    .mission-line { color: var(--ink); font-size: clamp(19px, 2vw, 26px); max-width: 980px; }
    .hero-actions { display: flex; gap: 14px; flex-wrap: wrap; }
    .button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 0 18px;
      border-radius: 6px;
      border: 1px solid var(--line);
      text-decoration: none;
      font-weight: 800;
      color: var(--ink);
    }
    .button.primary { background: var(--accent); border-color: var(--accent); color: #07090f; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; margin-top: 28px; }
    .card, .notice, .download-box {
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--panel);
      padding: 20px;
    }
    .card p { margin-top: 10px; }
    .status { display: inline-flex; margin-bottom: 14px; padding: 4px 8px; border-radius: 6px; font-size: 12px; font-weight: 900; letter-spacing: 0.10em; text-transform: uppercase; border: 1px solid var(--line); }
    .available { color: var(--good); }
    .development { color: var(--warn); }
    .future { color: var(--hold); }
    .roadmap { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 18px; margin-top: 28px; }
    ul { margin: 12px 0 0; padding-left: 19px; color: var(--muted); }
    li + li { margin-top: 8px; }
    dl { margin: 18px 0 0; display: grid; gap: 10px; }
    dt { color: var(--accent); font-weight: 900; }
    dd { margin: 0; color: var(--muted); }
    .notice-date { color: var(--muted); font-size: 12px; letter-spacing: 0.12em; text-transform: uppercase; margin-bottom: 8px; }
    .download-box { max-width: 820px; }
    .checksum { margin-top: 14px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
    .warning { color: var(--warn); margin-top: 14px; }
    footer { padding: 28px clamp(18px, 5vw, 72px); color: var(--muted); }
    @media (max-width: 720px) {
      .nav { position: static; align-items: flex-start; flex-direction: column; }
      section { padding-block: 48px; }
      .hero { min-height: 78vh; }
    }
  </style>
</head>
<body>
  <header class="nav">
    <div class="brand">Ronin Inc.</div>
    <nav class="nav-links" aria-label="Public site navigation">
      <a href="/#home">Home</a>
      <a href="/#mission">Mission</a>
      <a href="/#projects">Projects</a>
      <a href="/#roadmap">Roadmap</a>
      <a href="/public-notices">Public Notices</a>
      <a href="/documentation">Documentation</a>
      <a href="/downloads">Downloads</a>
    </nav>
  </header>
  <main>
    <section id="home" class="hero">
      <div class="eyebrow">Governed local-first infrastructure</div>
      <h1>Ronin Inc.</h1>
      <p class="mission-line">${mission}</p>
      <p>Solomon is the current controlled validation product. It is built for governed decisions, source-backed truth metadata, auditability, CRM/context workflows, Project Twins, CodeGen proof artifacts, and local-first operation. Ronin Inc. also conducts private sovereign computing research.</p>
      <div class="hero-actions">
        <a class="button primary" href="/downloads">Download Solomon</a>
        <a class="button" href="/public-notices">Read Notices</a>
      </div>
    </section>

    <section id="mission">
      <div class="eyebrow">Mission</div>
      <h2>Human capability without platform dependence.</h2>
      <p class="mission-line">${mission}</p>
    </section>

    <section id="projects">
      <div class="eyebrow">Projects</div>
      <h2>Ronin platform nodes</h2>
      <div class="grid">
        <article class="card"><span class="status available">Available today</span><h3>Solomon</h3><p>Governed decision and execution engine for local validation, Truth Envelopes, audit trails, voice-first question intake, uploaded context, and controlled workflow routing.</p></article>
        <article class="card"><span class="status development">In development</span><h3>CodeGen</h3><p>Solomon node for governed artifact generation with Project Twin, Build Tree, dependency map, missing requirements, and proof metadata.</p></article>
        <article class="card"><span class="status development">In development</span><h3>Fabrication</h3><p>Solomon node for planning-only product and build workflows. It does not claim CAD, rendering, manufacturing, or fabrication readiness without proof.</p></article>
        <article class="card"><span class="status development">In development</span><h3>CRM</h3><p>Governed customer workflow surfaces for intake, records, queueing, uploaded context, and approval-aware communication.</p></article>
        <article class="card"><span class="status development">In development</span><h3>Digital Twins</h3><p>Local Project Twin and Build Tree scaffolds for deterministic progress visibility, dependency state, and audit linkage.</p></article>
        <article class="card"><span class="status future">Future research</span><h3>Titan (future)</h3><p>Future separate entertainment node doctrine only. Titan is not implemented, not active runtime, and not part of this release candidate.</p></article>
      </div>
    </section>

    <section id="roadmap">
      <div class="eyebrow">Roadmap</div>
      <h2>Truthful release state</h2>
      <div class="roadmap">
        <article class="card">
          <span class="status available">Available today</span>
          <ul>
            <li>Solomon desktop controlled Windows customer-test runtime</li>
            <li>Governed voice and typed question path</li>
            <li>Truth Envelope, confidence, unknowns, source state, and audit display</li>
            <li>Approved source-backed internet synthesis with local proof</li>
            <li>Local Project Twin and Build Tree persistence</li>
          </ul>
        </article>
        <article class="card">
          <span class="status development">In development</span>
          <ul>
            <li>Installer signing and public release hardening</li>
            <li>Production Cloudflare release synchronization</li>
            <li>Operator-mediated 90-day pilot activation workflow</li>
            <li>Customer onboarding and pilot documentation</li>
          </ul>
        </article>
        <article class="card">
          <span class="status future">Future research</span>
          <ul>
            <li>Titan as a separate future entertainment node</li>
            <li>Video, visualization, CAD, and manufacturing adapters</li>
            <li>Public SaaS deployment after boundary proofs</li>
            <li>Autonomous execution only after explicit governance design</li>
          </ul>
        </article>
      </div>
    </section>

    <section id="public-notices">
      <div class="eyebrow">Public Notices</div>
      <h2>Governed public information system</h2>
      <p>This is not a blog. Notices are structured so claims, evidence, benefits, risks, open questions, and publication dates stay visible together.</p>
      <div class="grid">
        ${publicNotices.map(renderNotice).join('')}
      </div>
    </section>

    <section id="documentation">
      <div class="eyebrow">Documentation</div>
      <h2>What Solomon does and does not claim</h2>
      <div class="grid">
        <article class="card"><h3>Governance</h3><p>Risky workflows require confirmation. Unknowns trigger clarifying questions. Advice must disclose source mode, assumptions, limitations, and proof requirements.</p></article>
        <article class="card"><h3>Voice and context</h3><p>Voice transcripts are editable before submit. Uploaded CRM/business context is disclosed when used and never treated as fake memory.</p></article>
        <article class="card"><h3>Source-backed answers</h3><p>Solomon may use governed internet retrieval only after approval and only when source evidence is attached. Native internet retrieval and local governed reasoning are separate from optional provider-key configuration.</p></article>
        <article class="card"><h3>CodeGen proof path</h3><p>CodeGen artifacts include local proof metadata, launcher files, Project Twin state, Build Tree state, and missing-requirement disclosure.</p></article>
        <article class="card"><h3>Fabrication boundary</h3><p>Fabrication is planning-only unless verified CAD, render, manufacturing, and artifact proof exists. This site makes no manufacturing-readiness claim.</p></article>
      </div>
    </section>

    <section id="downloads">
      <div class="eyebrow">Downloads</div>
      <h2>Solomon Windows installer</h2>
      <div class="download-box">
        <p>Controlled Windows customer-test release. Version ${safeVersion}. Build ID ${safeBuildId}. Built ${safeBuiltAt}. Verify the checksum before installation.</p>
        <p class="warning">Unsigned installer warning: signing is not yet proven for public self-serve distribution. Windows may show an unknown-publisher warning.</p>
        <p class="warning">Trial activation: pilot coupon holders receive a Ronin-issued 90-day trial activation token after operator verification. Paste that token into Device Activation inside Solomon; the coupon itself is not embedded in this public artifact.</p>
        <div class="hero-actions" style="margin-top: 18px;">
          <a class="button primary" href="${downloadUrl}">Download Windows Installer</a>
          <a class="button" href="${releaseNotesUrl}">Release Notes</a>
        </div>
        <div class="checksum">SHA256: ${sha256}</div>
      </div>
    </section>
  </main>
  <footer>Ronin Inc. - governed software, engineering systems, and local-first infrastructure.</footer>
</body>
</html>`;

const releaseNotesContent = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Solomon Release Notes | Ronin Inc.</title>
  <style>
    body { margin: 0; font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #07090f; color: #f1f4f8; line-height: 1.6; padding: clamp(24px, 5vw, 72px); }
    main { max-width: 880px; }
    a { color: #d7b66d; }
    h1, h2 { line-height: 1.1; letter-spacing: 0; }
    p, li { color: #a1abb8; }
    code { color: #f1f4f8; overflow-wrap: anywhere; }
  </style>
</head>
<body>
  <main>
    <p><a href="/">Back to Ronin Inc.</a></p>
    <h1>Solomon Controlled Windows Customer-Test Release</h1>
    <p>Version ${safeVersion}. Build ID ${safeBuildId}. SHA256 <code>${sha256}</code>.</p>
    <h2>Verified locally</h2>
    <ul>
      <li>Clean install, package smoke, customer runtime, deployment runtime, voice governance, data leakage, UI visual QA, live internet validation, and readiness proof.</li>
      <li>REAL_APPROVED_INTERNET_FETCH_PROVEN for governed source retrieval.</li>
      <li>ONLINE_VALIDATION_PROOF_PASS with Native Internet Retrieval and Local Governed Reasoning passing independently of provider keys.</li>
      <li>CodeGen proof path and deterministic Project Twin/Build Tree scaffolding.</li>
    </ul>
    <h2>Known holds</h2>
    <ul>
      <li>EXTERNAL_PROVIDER_REASONING_CONFIG_HOLD until provider keys and external provider unlock are configured.</li>
      <li>Installer signing is not yet proven for public self-serve release.</li>
      <li>Public SaaS boundaries, payment automation, autonomous execution, Titan, video adapters, CAD/render/manufacturing readiness are not included.</li>
    </ul>
  </main>
</body>
</html>`;

const manifestContent = `${JSON.stringify({
  name: 'Ronin Inc. Solomon',
  short_name: 'Solomon',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#07090f',
  theme_color: '#07090f',
  description: 'Solomon controlled Windows customer-test release page.',
  version,
  buildId,
}, null, 2)}\n`;

const headersContent = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Cache-Control: no-store, no-cache, must-revalidate, max-age=0

/manifest.json
  Content-Type: application/manifest+json; charset=utf-8
  Cache-Control: no-store, no-cache, must-revalidate, max-age=0

/release-notes.html
  Cache-Control: no-store, no-cache, must-revalidate, max-age=0
`;

const redirectsContent = `/downloads /index.html 200
/public-notices /index.html 200
/documentation /index.html 200
/mission /index.html 200
/projects /index.html 200
/roadmap /index.html 200
`;

mkdirSync(tempDir, { recursive: true });
rmSync(tempDir, { recursive: true, force: true });
mkdirSync(tempDir, { recursive: true });
writeFileSync(indexHtmlPath, htmlContent, 'utf8');
writeFileSync(releaseNotesPath, releaseNotesContent, 'utf8');
writeFileSync(manifestPath, manifestContent, 'utf8');
writeFileSync(headersPath, headersContent, 'utf8');
writeFileSync(redirectsPath, redirectsContent, 'utf8');

console.log('[release-cloudflare] Validating generated HTML content...');
const hashMatches = [...htmlContent.matchAll(/\b[a-f0-9]{64}\b/g)].map((match) => match[0]);
if (hashMatches.length !== 1) {
  fail(`Expected exactly 1 SHA256 hash entry in generated HTML, found ${hashMatches.length}.`);
}
if (hashMatches[0] !== sha256) {
  fail('Generated HTML hash does not match release metadata sha256.');
}

const exeLinkMatches = [...htmlContent.matchAll(/href="([^"]+\.exe)"/g)].map((match) => match[1]);
if (exeLinkMatches.length !== 1) {
  fail(`Expected exactly 1 executable download link, found ${exeLinkMatches.length}.`);
}
if (exeLinkMatches[0] !== downloadUrl) {
  fail(`Download URL mismatch. Expected ${downloadUrl} but found ${exeLinkMatches[0]}.`);
}

const releaseLinkRegex = /https:\/\/github\.com\/ronininc\/solomon-releases\/releases\/download\/[^"']+\/Solomon-Setup-[^"']+\.exe/g;
const releaseLinks = [...htmlContent.matchAll(releaseLinkRegex)].map((match) => match[0]);
if (releaseLinks.length !== 1) {
  fail(`Expected exactly 1 release URL in generated HTML, found ${releaseLinks.length}.`);
}
if (releaseLinks[0] !== downloadUrl) {
  fail(`Release URL mismatch. Expected ${downloadUrl} but found ${releaseLinks[0]}.`);
}

if (htmlContent.includes('example.com')) {
  fail('Generated HTML contains forbidden example.com text.');
}
if (/Kingmaker/i.test(htmlContent)) {
  fail('Generated HTML must not expose Kingmaker by name.');
}
if (/REAL_APPROVED_INTERNET_FETCH_UNPROVEN/i.test(htmlContent)) {
  fail('Generated HTML contains stale internet-proof hold text.');
}
if (/ONLINE_VALIDATION_PROOF_UNPROVEN/i.test(htmlContent)) {
  fail('Generated HTML contains stale provider-key-as-online-validation hold text.');
}
if (/index-CH0HgECa\.js/i.test(htmlContent)) {
  fail('Generated HTML contains stale Vite asset reference.');
}

console.log('[release-cloudflare] Creating zip...');
if (os.platform() === 'win32') {
  execSync(`powershell -NoProfile -Command "Compress-Archive -Path '${tempDir}\\*' -DestinationPath '${zipPath}' -Force"`, { stdio: 'inherit' });
} else {
  execSync(`cd "${tempDir}" && zip -r "${zipPath}" .`, { stdio: 'inherit' });
}

console.log(`[release-cloudflare] Zip created at ${zipPath}`);
