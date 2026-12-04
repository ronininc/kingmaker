import { createHash } from 'node:crypto';
import { describeSpec, stripSpecDirectives, type SitePalette, type SiteSpec } from './codegen-site-spec.js';
import type { BuildStartPlan } from '../intelligence/requirement-elicitation.js';

type SiteArchetype = 'precision' | 'commerce' | 'technology' | 'professional' | 'creative';

interface PremiumSiteBrief {
  projectName: string;
  archetype: SiteArchetype;
  audience: string;
  positioning: string;
  primaryAction: string;
  voice: string[];
  sections: string[];
  requiredBeforeLaunch: string[];
}

const palettes = {
  precision: { bg: '#0b0d0f', surface: '#14181b', ink: '#f4f0e8', muted: '#aeb4b4', accent: '#e6b65c', accent2: '#91a9a8' },
  commerce: { bg: '#0c0d13', surface: '#151722', ink: '#fff9f0', muted: '#b7b2b9', accent: '#ff8f6b', accent2: '#8da8ff' },
  technology: { bg: '#061116', surface: '#0c1b22', ink: '#ebfbff', muted: '#9eb7c0', accent: '#5de4c7', accent2: '#74a7ff' },
  professional: { bg: '#0e1118', surface: '#171c27', ink: '#f7f6f1', muted: '#abb2c1', accent: '#cbb47a', accent2: '#8fa8ce' },
  creative: { bg: '#100d13', surface: '#1a151e', ink: '#fff8f1', muted: '#bdafb9', accent: '#f0a6ca', accent2: '#9bded5' },
} as const;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character] ?? character));
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'premium-site';
}

function sentence(value: string, max = 190): string {
  const clean = value.replace(/\s+/g, ' ').trim().replace(/^(build|create|make|design)\s+/i, '');
  const bounded = clean.slice(0, max).replace(/[,;:\s]+$/, '');
  return bounded ? `${bounded.charAt(0).toUpperCase()}${bounded.slice(1)}${/[.!?]$/.test(bounded) ? '' : '.'}` : '';
}

function archetypeFor(prompt: string): SiteArchetype {
  if (/manufactur|precision|industrial|engineer|fabricat|architect|construction/i.test(prompt)) return 'precision';
  if (/shop|commerce|product|retail|fashion|restaurant|hospitality|store/i.test(prompt)) return 'commerce';
  if (/software|technology|platform|saas|ai\b|developer|cyber/i.test(prompt)) return 'technology';
  if (/agency|studio|film|creative|artist|portfolio|media|brand/i.test(prompt)) return 'creative';
  return 'professional';
}

function briefFor(projectName: string, prompt: string): PremiumSiteBrief {
  const archetype = archetypeFor(prompt);
  const positioning = sentence(prompt) || `${projectName} presents a clear, credible path from first conversation to finished work.`;
  const audience = archetype === 'precision' ? 'Teams commissioning exacting, high-consequence work'
    : archetype === 'commerce' ? 'Customers comparing quality, fit, and confidence before purchase'
      : archetype === 'technology' ? 'Operators evaluating a modern technical partner'
        : archetype === 'creative' ? 'Clients seeking distinctive work with a disciplined process'
          : 'Decision-makers seeking a trusted specialist';
  const primaryAction = archetype === 'commerce' ? 'Explore the collection' : 'Start a project';
  return {
    projectName, archetype, audience, positioning, primaryAction,
    voice: ['confident', 'specific', 'restrained', 'human'],
    sections: ['hero', 'principles', 'capabilities', 'featured engagement', 'process', 'contact'],
    requiredBeforeLaunch: [
      'Replace the preview contact action with a verified inbox, CRM, or scheduling route.',
      'Replace illustrative capability copy with approved, evidence-backed business claims.',
      'Keep the cinematic walkthrough hidden until Titan or another governed renderer supplies verified media and the experience manifest is activated.',
      'Add final legal/privacy text and consent behavior appropriate to the deployment jurisdiction.',
      'Run browser screenshot, accessibility-tree, contrast, performance, and cross-browser audits.',
    ],
  };
}

function premiumValidatorTool(): string {
  return `import { existsSync, readFileSync } from 'node:fs';

const required = ['index.html','styles.css','script.js','brand-mark.svg','content/site-brief.json','experience/walkthrough.json','design-system.md','README.md','launch.bat','launch.ps1','tools/serve-static.mjs','tools/preview-smoke.mjs','deploy/cloudflare-pages.md','.env.example'];
const failures = [];
const check = (name, condition) => { if (!condition) failures.push(name); };
check('required files', required.every((file) => existsSync(file)));
if (failures.length) { console.error('Premium static quality failed:', failures.join(', ')); process.exit(1); }

const html = readFileSync('index.html', 'utf8');
const css = readFileSync('styles.css', 'utf8');
const js = readFileSync('script.js', 'utf8');
const brief = JSON.parse(readFileSync('content/site-brief.json', 'utf8'));
const experience = JSON.parse(readFileSync('experience/walkthrough.json', 'utf8'));

check('document shell', /<!doctype html>/i.test(html) && /<html[^>]+lang=/i.test(html));
check('metadata', /name="description"/i.test(html) && /property="og:title"/i.test(html) && /name="theme-color"/i.test(html));
check('semantic landmarks', /<header/i.test(html) && /<nav/i.test(html) && /<main/i.test(html) && /<footer/i.test(html));
check('single h1', (html.match(/<h1[\\s>]/gi) || []).length === 1);
check('skip navigation', /class="skip-link"[^>]+href="#main-content"/i.test(html));
check('accessible menu', /aria-controls="site-menu"/i.test(html) && /aria-expanded="false"/i.test(html));
check('validated contact form', /<form[^>]+data-contact-form/i.test(html) && /type="email"/i.test(html) && /required/i.test(html) && /aria-live="polite"/i.test(html));
check('structured content', ['services','work','process','contact'].every((id) => html.includes('id="' + id + '"')));
check('no empty links', !/<a[^>]+href=["']#["']/i.test(html));
check('responsive contract', /@media\\s*\\(max-width:\s*760px\\)/i.test(css) && /clamp\\(/i.test(css));
check('motion preference', /prefers-reduced-motion:\s*reduce/i.test(css));
check('keyboard focus', /:focus-visible/i.test(css));
check('design tokens', /--space-1:/i.test(css) && /--radius-lg:/i.test(css));
check('safe client script', !/\\beval\\s*\\(|new Function|document\\.write/i.test(js));
check('progressive interaction', /aria-expanded/.test(js) && /IntersectionObserver/.test(js));
check('handoff brief', brief && Array.isArray(brief.requiredBeforeLaunch) && brief.requiredBeforeLaunch.length >= 5);
check('cinematic contract', experience.schemaVersion === 'solomon-cinematic-walkthrough-v1' && experience.output?.width === 3840 && experience.output?.height === 2160);
check('walkthrough controls', ['pause','resume','seek','inspect','branch'].every((control) => experience.controls?.includes(control)));
check('walkthrough truth gate', experience.status === 'ASSET_REQUIRED' && experience.activation?.requiresVerifiedArtifact === true && /data-cinematic-experience[^>]+hidden/i.test(html));

for (const match of html.matchAll(/href="#([a-z0-9_-]+)"/gi)) {
  check('internal target ' + match[1], html.includes('id="' + match[1] + '"'));
}

if (failures.length) {
  console.error('Premium static quality failed:', failures.join(', '));
  process.exit(1);
}
console.log('PREMIUM_STATIC_QUALITY_PASS');
`;
}

// `extraImgOrigin` — when a reconstruction references a REAL remote logo, its origin is added to the
// generated server's img-src so the header/footer logo actually renders under the artifact's own CSP
// (otherwise `img-src 'self' data:` blocks it and, since the markup no longer points at brand-mark.svg,
// no logo shows at all). The value is a bare scheme+host(+port) origin (no spaces/semicolons), so it
// cannot break out of the CSP directive.
/** The bare http(s) origin (scheme://host[:port]) of a URL, or '' if it isn't a web URL. Used to
 *  widen the generated CSP img-src to a reconstruction's real logo host — nothing else. */
function httpOriginOf(url: string): string {
  try {
    const u = new URL(String(url ?? '').trim());
    return /^https?:$/i.test(u.protocol) ? u.origin : '';
  } catch {
    return '';
  }
}

function staticServerTool(extraImgOrigin?: string): string {
  const imgSrc = `'self' data:${extraImgOrigin ? ` ${extraImgOrigin}` : ''}`;
  return `import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const modulePath = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(modulePath), '..');
const types = new Map([['.html','text/html; charset=utf-8'],['.css','text/css; charset=utf-8'],['.js','text/javascript; charset=utf-8'],['.svg','image/svg+xml; charset=utf-8'],['.json','application/json; charset=utf-8'],['.mp4','video/mp4'],['.webm','video/webm'],['.glb','model/gltf-binary']]);

export function createStaticServer(root = projectRoot) {
  const safeRoot = resolve(root);
  return createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\\/+/, '');
      const filePath = resolve(safeRoot, requested);
      if ((!filePath.startsWith(safeRoot + sep) && filePath !== safeRoot) || !existsSync(filePath)) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, {
        'content-type': types.get(extname(filePath)) || 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'content-security-policy': "default-src 'self'; img-src ${imgSrc}; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
      });
      res.end(readFileSync(filePath));
    } catch { res.writeHead(400); res.end('Bad request'); }
  });
}

export async function startStaticServer(options = {}) {
  const server = createStaticServer(options.root || projectRoot);
  await new Promise((resolveStart, reject) => { server.once('error', reject); server.listen(Number(options.port ?? process.env.PORT ?? 4173), '127.0.0.1', resolveStart); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('static preview address unavailable');
  return { server, url: 'http://127.0.0.1:' + address.port };
}

let isEntrypoint = false;
try { isEntrypoint = Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(modulePath); } catch {}
if (isEntrypoint) startStaticServer().then(({ url }) => console.log('Premium static preview listening at ' + url));
`;
}

function previewSmokeTool(): string {
  return `import { startStaticServer } from './serve-static.mjs';

const running = await startStaticServer({ port: 0 });
try {
  const [page, css, script, mark, walkthrough] = await Promise.all([
    fetch(running.url + '/'), fetch(running.url + '/styles.css'), fetch(running.url + '/script.js'), fetch(running.url + '/brand-mark.svg'), fetch(running.url + '/experience/walkthrough.json'),
  ]);
  const html = await page.text();
  if (![page, css, script, mark, walkthrough].every((response) => response.ok) || !html.includes('data-premium-static-site="true"')) {
    throw new Error('preview did not serve the complete premium artifact');
  }
  console.log('PREMIUM_STATIC_PREVIEW_PASS');
} finally {
  await new Promise((resolveClose) => running.server.close(resolveClose));
}
`;
}

export function buildPremiumStaticSiteFiles(
  projectName: string,
  prompt: string,
  researchSummary: string | undefined,
  uploadedContextNote: string,
  // The operator's stated specification, and/or measurements from a site they
  // asked Solomon to mimic. Optional so every existing caller is unchanged: with
  // no spec the archetype defaults apply exactly as before.
  spec?: SiteSpec,
  // A fresh website build's facts (requirement-elicitation buildStartPlan): what the site is for is the operator's
  // confirmed answer, or — unknown — its visible [TO CONFIRM: …] marker, never a sentence lifted from the request.
  buildStart?: Pick<BuildStartPlan, 'known' | 'placeholders'>,
): Record<string, string> {
  // The directives have been consumed into the spec, so they must not also be
  // printed on the page as the site's own copy.
  const copyPrompt = spec ? stripSpecDirectives(prompt) : prompt;
  // A mimicked site's REAL name wins over the caller's placeholder, and it must do
  // so BEFORE the brief is derived, so positioning, schema and copy are all built
  // around the merchant's brand rather than a throwaway project id.
  const effectiveName = spec?.brandName?.trim() || projectName;
  const brief = briefFor(effectiveName, copyPrompt || prompt);
  const purpose = buildStart?.known.find((k) => k.id === 'purpose')?.value.trim()
    || buildStart?.placeholders.find((p) => p.id === 'purpose')?.marker;
  if (purpose) brief.positioning = purpose;
  // A specified value ALWAYS wins over the archetype default. Anything the spec
  // is silent about falls back, so a partial specification is honoured in part
  // rather than being discarded whole.
  const palette: SitePalette = { ...palettes[brief.archetype], ...(spec?.palette ?? {}) };
  if (spec?.sections?.length) brief.sections = spec.sections;
  if (spec?.primaryAction) brief.primaryAction = spec.primaryAction;
  if (spec?.tone?.length) brief.voice = spec.tone;
  // A mimicked site's REAL name/headline/logo win over the archetype default, so a
  // reconstruction reads as the merchant's brand rather than a generic template.
  const name = escapeHtml(effectiveName);
  const description = escapeHtml(brief.positioning);
  const action = escapeHtml(brief.primaryAction);
  const slug = slugify(effectiveName);
  // The real logo, referenced by URL. Only http(s) is allowed into the src — a
  // javascript:/data: value from a fetched page must never reach the markup.
  const logoUrl = /^https?:\/\//i.test(String(spec?.logoUrl ?? '')) ? escapeHtml(spec!.logoUrl!) : '';
  const brandMarkSrc = logoUrl || './brand-mark.svg';
  // The remote logo's origin (scheme+host+port only), added to the generated server CSP so the logo
  // renders. Parsed from the RAW url (pre-escape) and re-validated as http(s) — never a raw fetched value.
  const logoImgOrigin = logoUrl ? httpOriginOf(String(spec?.logoUrl ?? '')) : '';
  // The site's real tagline for the hero, measured from the source — falls back to
  // the template line when the source stated none, since Solomon invents no copy.
  const heroHeadline = spec?.heroHeadline?.trim()
    ? escapeHtml(spec.heroHeadline.trim())
    : 'Make the difficult feel <em>inevitable.</em>';
  // The fonts the operator named, or those measured from the reference site.
  // Quoted and with a fallback stack, so a missing webfont degrades rather than
  // breaking the page.
  const specifiedFonts = (spec?.fontFamilies ?? []).map((f) => (/\s/.test(f) ? `"${f}"` : f)).join(', ');
  const interfaceFont = specifiedFonts
    ? `${specifiedFonts}, Inter, "Avenir Next", "Helvetica Neue", sans-serif`
    : 'Inter, "Avenir Next", "Helvetica Neue", sans-serif';
  const briefJson = JSON.stringify({
    ...brief,
    // The honest account of which parts of this site came from the operator's
    // instruction, which were measured from a reference, and which are defaults.
    specificationHonoured: spec ? describeSpec(spec) : 'No specification was given; the whole site uses template defaults.',
    governedResearch: researchSummary ?? null,
    validatedUploadContext: uploadedContextNote || null,
    generatedAt: 'GENERATED_BY_SOLOMON_RUNTIME',
  }, null, 2);
  const walkthroughJson = JSON.stringify({
    schemaVersion: 'solomon-cinematic-walkthrough-v1',
    status: 'ASSET_REQUIRED',
    title: `${effectiveName} cinematic walkthrough`,
    output: { width: 3840, height: 2160, fps: 24, format: 'mp4' },
    sourceKinds: ['GENERATED_VIDEO', 'TITAN_SCENE', 'LICENSED_UPLOAD'],
    modes: ['CINEMATIC_PATH', 'PAUSABLE_INSPECTION', 'SPATIAL_EXPLORATION'],
    controls: ['pause', 'resume', 'seek', 'inspect', 'branch'],
    activation: {
      requiresVerifiedArtifact: true,
      videoAsset: null,
      spatialAsset: null,
      artifactSha256: null,
      rendererProofId: null,
    },
    inspectionPoints: [],
    truthBoundary: 'The player remains hidden until a verified MP4 is registered. A generated video is not an explorable 3D world unless a separately verified spatial artifact is also registered.',
  }, null, 2);
  const schema = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Organization', name: effectiveName, description: brief.positioning }).replace(/</g, '\\u003c');
  const fingerprint = createHash('sha256').update(`${effectiveName}\0${prompt}`).digest('hex').slice(0, 8);

  // Requested pages become REAL files. Parsing a page list and then shipping a
  // single index.html would be reading the specification and ignoring it, which
  // is the exact failure this work exists to remove.
  const extraPages = (spec?.pages ?? []).filter((page) => page.slug !== 'home' && page.slug !== 'index');
  const extraNavLinks = extraPages.map((page) => `<a href="${page.slug}.html">${escapeHtml(page.title)}</a>`).join('');

  const pageFiles: Record<string, string> = {};
  for (const page of extraPages) {
    const pageTitle = escapeHtml(page.title);
    pageFiles[`${page.slug}.html`] = `<!doctype html>
<html lang="en" data-premium-static-site="true">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="${pageTitle} — ${description}">
  <meta name="theme-color" content="${palette.bg}">
  <title>${pageTitle} · ${name}</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to content</a>
  <div class="page-grain" aria-hidden="true"></div>
  <header class="site-header">
    <a class="brand" href="index.html"><img src="${brandMarkSrc}" alt="" width="28" height="28">${name}</a>
    <button class="menu-toggle" type="button" aria-controls="site-menu" aria-expanded="false">Menu</button>
    <nav id="site-menu" aria-label="Primary navigation">
      <a href="index.html">Home</a>${extraNavLinks}<a class="nav-cta" href="index.html#contact">${action}</a>
    </nav>
  </header>
  <main id="main-content">
    <section class="section" data-reveal>
      <p class="section-label"><span>${pageTitle}</span><span>${name}</span></p>
      <h1>${pageTitle}</h1>
      <p class="lede">This page was created because "${pageTitle}" was named in the brief. Its content is
      still to be written — this generator does not invent copy, prices or claims to fill a page.</p>
      <p class="hero-actions"><a class="button button-primary" href="index.html#contact">${action}</a></p>
    </section>
  </main>
  <footer class="site-footer">
    <span>${name}</span><span>Build ${fingerprint}</span>
  </footer>
  <script src="script.js"></script>
</body>
</html>
`;
  }

  return {
    ...pageFiles,
    'index.html': `<!doctype html>
<html lang="en" data-premium-static-site="true">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="description" content="${description}">
  <meta name="theme-color" content="${palette.bg}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${name}">
  <meta property="og:description" content="${description}">${logoUrl ? `\n  <meta property="og:image" content="${logoUrl}">` : ''}
  <title>${name} — considered work, clearly delivered</title>
  <link rel="icon" href="./brand-mark.svg" type="image/svg+xml">
  <link rel="stylesheet" href="./styles.css">
  <script type="application/ld+json">${schema}</script>
</head>
<body>
  <a class="skip-link" href="#main-content">Skip to content</a>
  <div class="page-grain" aria-hidden="true"></div>
  <header class="site-header" data-header>
    <a class="brand" href="#top" aria-label="${name} home"><img src="${brandMarkSrc}" alt="" width="34" height="34"><span>${name}</span></a>
    <button class="menu-toggle" type="button" aria-expanded="false" aria-controls="site-menu"><span>Menu</span><i aria-hidden="true"></i></button>
    <nav id="site-menu" aria-label="Primary navigation">
      <a href="#services">Capabilities</a><a href="#work">Approach</a><a href="#process">Process</a>${extraNavLinks}<a class="nav-cta" href="#contact">${action}</a>
    </nav>
  </header>

  <main id="main-content">
    <section class="hero" id="top" aria-labelledby="hero-title">
      <div class="hero-copy" data-reveal>
        <p class="eyebrow">Independent ${escapeHtml(brief.archetype)} practice <span>·</span> Built with intent</p>
        <h1 id="hero-title">${heroHeadline}</h1>
        <p class="lede">${description}</p>
        <div class="hero-actions"><a class="button button-primary" href="#contact">${action}<span aria-hidden="true">↗</span></a><a class="text-link" href="#work">See how the work comes together <span aria-hidden="true">↓</span></a></div>
      </div>
      <div class="hero-art" aria-label="Abstract composition representing clarity emerging from complexity" role="img" data-reveal>
        <div class="orbit orbit-one"></div><div class="orbit orbit-two"></div><div class="monolith"><span>Strategy</span><strong>${fingerprint}</strong><span>Execution</span></div>
      </div>
      <div class="hero-note"><span>01</span><p>Designed to establish confidence before asking for attention.</p></div>
    </section>

    <section class="principles section" aria-labelledby="principles-title">
      <div class="section-label"><span>What guides the work</span><span>02 — 04</span></div>
      <h2 id="principles-title" data-reveal>Premium is not decoration.<br>It is disciplined reduction.</h2>
      <div class="principle-grid">
        <article data-reveal><span>01</span><h3>Clarity first</h3><p>Every surface earns its place by helping a real person understand, decide, or act.</p></article>
        <article data-reveal><span>02</span><h3>Proof over posture</h3><p>Claims stay specific and supportable. Presentation amplifies substance; it never replaces it.</p></article>
        <article data-reveal><span>03</span><h3>Finish matters</h3><p>Responsive behavior, keyboard access, motion preferences, and handoff quality are part of the design.</p></article>
      </div>
    </section>

    <section class="services section" id="services" aria-labelledby="services-title">
      <div class="section-label"><span>Capabilities</span><span>Selected scope</span></div>
      <div class="split-heading"><h2 id="services-title" data-reveal>A complete path from ambiguity to a confident public presence.</h2><p data-reveal>Built for ${escapeHtml(brief.audience.toLowerCase())}. The system is intentionally modular, so content and capabilities can deepen without redesigning the foundation.</p></div>
      <div class="service-list">
        <article data-reveal><span class="service-index">01</span><div><h3>Positioning &amp; narrative</h3><p>A concise story, information hierarchy, and action path shaped around the customer’s decision.</p></div><span aria-hidden="true">↗</span></article>
        <article data-reveal><span class="service-index">02</span><div><h3>Interface direction</h3><p>A restrained visual language with responsive components, deliberate typography, and useful motion.</p></div><span aria-hidden="true">↗</span></article>
        <article data-reveal><span class="service-index">03</span><div><h3>Production foundation</h3><p>Semantic markup, design tokens, accessibility affordances, SEO metadata, local proof, and deployment handoff.</p></div><span aria-hidden="true">↗</span></article>
      </div>
    </section>

    <section class="work section" id="work" aria-labelledby="work-title">
      <div class="work-visual" data-reveal><div class="work-frame"><span>Featured engagement</span><div class="work-lines" aria-hidden="true"></div><strong>From scattered requirements<br>to one coherent system.</strong></div></div>
      <div class="work-copy" data-reveal><div class="section-label"><span>Approach</span><span>No fabricated case study</span></div><h2 id="work-title">Show the method before inventing the proof.</h2><p>This generated foundation does not manufacture client logos, testimonials, or performance claims. Replace this engagement story only with evidence your business can stand behind.</p><ul><li>Editorial content architecture</li><li>Distinctive responsive art direction</li><li>Measured launch-readiness handoff</li></ul></div>
    </section>

    <section class="cinematic-experience section" data-cinematic-experience hidden aria-labelledby="experience-title">
      <div class="section-label"><span>Cinematic walkthrough</span><span data-experience-quality>Verified artifact</span></div>
      <h2 id="experience-title">Pause the story.<br>Step inside the path.</h2>
      <div class="experience-frame">
        <video data-cinematic-video playsinline preload="metadata" aria-describedby="experience-description"></video>
        <div class="experience-controls" aria-label="Walkthrough controls">
          <button type="button" data-experience-toggle>Pause</button>
          <input type="range" min="0" max="1000" value="0" aria-label="Walkthrough position" data-experience-seek>
          <button type="button" data-experience-inspect>Inspect scene</button>
        </div>
      </div>
      <p id="experience-description" class="experience-status" role="status" aria-live="polite"></p>
    </section>

    <section class="process section" id="process" aria-labelledby="process-title">
      <div class="section-label"><span>Process</span><span>Four deliberate moves</span></div><h2 id="process-title" data-reveal>Fast enough to move.<br>Rigorous enough to keep.</h2>
      <ol class="process-list"><li data-reveal><span>01</span><div><h3>Discover</h3><p>Audience, goals, constraints, proof, and the action the site must make easier.</p></div></li><li data-reveal><span>02</span><div><h3>Direct</h3><p>One strong narrative and visual direction before multiplying components.</p></div></li><li data-reveal><span>03</span><div><h3>Build</h3><p>Responsive production code, progressive enhancement, and bounded integrations.</p></div></li><li data-reveal><span>04</span><div><h3>Prove</h3><p>Executed local tests now; browser, accessibility, performance, and deployment evidence before launch.</p></div></li></ol>
    </section>

    <section class="contact section" id="contact" aria-labelledby="contact-title" data-reveal>
      <p class="eyebrow">Ready when the brief is.</p><h2 id="contact-title">Let’s make the next version unmistakably yours.</h2><p>This preview validates the inquiry locally. Connect a verified inbox, CRM, or scheduling route before public launch.</p>
      <form class="contact-form" data-contact-form novalidate>
        <label>Name<input name="name" autocomplete="name" required></label>
        <label>Email<input name="email" type="email" autocomplete="email" required></label>
        <label class="contact-message">What should we build?<textarea name="message" rows="4" required></textarea></label>
        <button class="button button-light" type="submit">${action}<span aria-hidden="true">↗</span></button>
      </form><p class="contact-status" role="status" aria-live="polite"></p>
    </section>
  </main>

  <footer class="site-footer"><a class="brand" href="#top"><img src="${brandMarkSrc}" alt="" width="30" height="30"><span>${name}</span></a><p>Premium static foundation · <span data-year></span></p><a href="#top">Back to top ↑</a></footer>
  <script src="./script.js"></script>
</body>
</html>
`,
    'styles.css': `:root{color-scheme:dark;--bg:${palette.bg};--surface:${palette.surface};--ink:${palette.ink};--muted:${palette.muted};--accent:${palette.accent};--accent-2:${palette.accent2};--line:color-mix(in srgb,var(--ink) 15%,transparent);--space-1:.5rem;--space-2:clamp(2rem,5vw,4.5rem);--space-3:clamp(4.5rem,10vw,9rem);--radius-sm:14px;--radius-lg:32px;--max:1280px;--ease:cubic-bezier(.22,1,.36,1)}
*{box-sizing:border-box}html{scroll-behavior:smooth;background:var(--bg)}body{margin:0;background:var(--bg);color:var(--ink);font-family:${interfaceFont};font-size:16px;line-height:1.6;overflow-x:hidden}body::before{content:"";position:fixed;inset:0;pointer-events:none;background:radial-gradient(circle at 76% 8%,color-mix(in srgb,var(--accent-2) 15%,transparent),transparent 30%),radial-gradient(circle at 12% 42%,color-mix(in srgb,var(--accent) 8%,transparent),transparent 34%);z-index:-1}.page-grain{position:fixed;inset:0;opacity:.045;pointer-events:none;z-index:10;background-image:url("data:image/svg+xml,%3Csvg viewBox='0 0 180 180' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.55'/%3E%3C/svg%3E")}.skip-link{position:fixed;left:1rem;top:1rem;transform:translateY(-160%);z-index:100;background:var(--ink);color:var(--bg);padding:.7rem 1rem;border-radius:999px}.skip-link:focus{transform:none}a{color:inherit;text-decoration:none}button{font:inherit}.site-header,.site-footer,main{width:min(var(--max),calc(100% - 48px));margin-inline:auto}.site-header{height:92px;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);position:relative;z-index:20}.brand{display:inline-flex;align-items:center;gap:.75rem;font-size:.82rem;font-weight:720;letter-spacing:.08em;text-transform:uppercase}.brand img{filter:drop-shadow(0 0 16px color-mix(in srgb,var(--accent) 35%,transparent))}.site-header nav{display:flex;align-items:center;gap:clamp(1rem,2.5vw,2.4rem);font-size:.82rem;color:var(--muted)}.site-header nav a{transition:color .25s ease}.site-header nav a:hover{color:var(--ink)}.nav-cta{border:1px solid var(--line);border-radius:999px;padding:.7rem 1rem;color:var(--ink)!important}.menu-toggle{display:none;background:none;border:0;color:var(--ink);cursor:pointer}.hero{min-height:calc(100vh - 92px);display:grid;grid-template-columns:minmax(0,1.15fr) minmax(320px,.85fr);grid-template-rows:1fr auto;gap:var(--space-2);align-items:center;padding:var(--space-2) 0}.eyebrow,.section-label{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;text-transform:uppercase;letter-spacing:.14em;font-size:.68rem;color:var(--accent)}.eyebrow span{color:var(--muted);margin:0 .4rem}.hero h1,.section h2{font-family:Iowan Old Style,Baskerville,Times New Roman,serif;font-weight:400;letter-spacing:-.045em;line-height:.96}.hero h1{font-size:clamp(4rem,9.5vw,9rem);margin:1.5rem 0;max-width:920px}.hero h1 em{color:var(--accent);font-weight:400}.lede{font-size:clamp(1.05rem,1.6vw,1.35rem);color:var(--muted);max-width:680px}.hero-actions{display:flex;align-items:center;gap:1.5rem;margin-top:2.2rem;flex-wrap:wrap}.button{min-height:50px;display:inline-flex;align-items:center;justify-content:center;gap:1.2rem;border-radius:999px;padding:.75rem 1.2rem;border:1px solid transparent;font-weight:720;cursor:pointer}.button-primary{background:var(--accent);color:#111}.text-link{border-bottom:1px solid var(--line);font-size:.86rem}.hero-art{width:min(100%,480px);aspect-ratio:4/5;justify-self:end;position:relative;display:grid;place-items:center;border:1px solid var(--line);border-radius:var(--radius-lg);overflow:hidden;background:linear-gradient(145deg,color-mix(in srgb,var(--surface) 90%,var(--accent-2)),var(--surface))}.hero-art::before{content:"";position:absolute;inset:8%;border:1px solid var(--line);border-radius:50%}.orbit{position:absolute;border:1px solid color-mix(in srgb,var(--accent) 45%,transparent);border-radius:50%;animation:spin 18s linear infinite}.orbit::after{content:"";position:absolute;width:8px;height:8px;border-radius:50%;background:var(--accent);top:15%;left:15%;box-shadow:0 0 28px var(--accent)}.orbit-one{width:75%;height:75%}.orbit-two{width:48%;height:48%;animation-direction:reverse;animation-duration:12s}.monolith{width:42%;height:58%;padding:1rem;position:relative;z-index:2;display:flex;flex-direction:column;justify-content:space-between;background:color-mix(in srgb,var(--bg) 80%,transparent);border:1px solid var(--line);box-shadow:0 30px 90px #0008;transform:rotate(7deg)}.monolith span{font-size:.6rem;letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}.monolith strong{font-family:ui-monospace,monospace;font-size:.75rem;color:var(--accent)}.hero-note{grid-column:1/-1;border-top:1px solid var(--line);padding-top:1rem;display:flex;gap:1rem;color:var(--muted);font-size:.8rem}.hero-note p{margin:0}.section{padding:var(--space-3) 0;border-top:1px solid var(--line)}.section-label{display:flex;justify-content:space-between;color:var(--muted);margin-bottom:var(--space-2)}.section h2{font-size:clamp(3rem,7vw,7rem);margin:0 0 var(--space-2)}.principle-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:1px;background:var(--line);border:1px solid var(--line)}.principle-grid article{background:var(--bg);padding:clamp(1.5rem,3vw,3rem);min-height:280px}.principle-grid article>span,.service-index{font-family:ui-monospace,monospace;color:var(--accent);font-size:.7rem}.principle-grid h3{margin:5rem 0 .75rem;font-size:1.4rem}.principle-grid p,.split-heading p,.work-copy p,.process-list p,.contact>p{color:var(--muted)}.split-heading{display:grid;grid-template-columns:1.4fr .6fr;gap:var(--space-2);align-items:end}.split-heading h2{font-size:clamp(3rem,6vw,6rem)}.service-list{margin-top:var(--space-2);border-top:1px solid var(--line)}.service-list article{display:grid;grid-template-columns:70px 1fr auto;gap:1rem;align-items:center;padding:1.7rem 0;border-bottom:1px solid var(--line);transition:padding .3s var(--ease),color .3s ease}.service-list article:hover{padding-left:1rem;color:var(--accent)}.service-list h3{font-size:clamp(1.3rem,2vw,2rem);margin:0}.service-list p{color:var(--muted);margin:.25rem 0 0}.work{display:grid;grid-template-columns:1.15fr .85fr;gap:var(--space-2);align-items:center}.work-visual{min-height:680px;display:grid;place-items:center;background:linear-gradient(145deg,color-mix(in srgb,var(--accent-2) 22%,var(--surface)),var(--surface));border-radius:var(--radius-lg);padding:8%}.work-frame{width:100%;aspect-ratio:4/5;border:1px solid var(--line);padding:1.5rem;display:flex;flex-direction:column;justify-content:space-between;background:color-mix(in srgb,var(--bg) 70%,transparent);box-shadow:0 40px 100px #0007}.work-frame>span{font-size:.65rem;letter-spacing:.14em;text-transform:uppercase;color:var(--accent)}.work-frame strong{font-family:Iowan Old Style,serif;font-size:clamp(2rem,4vw,4rem);line-height:1}.work-lines{height:45%;background:repeating-linear-gradient(90deg,transparent 0 17%,var(--line) 17% calc(17% + 1px));border-block:1px solid var(--line)}.work-copy h2{font-size:clamp(3rem,5vw,5rem)}.work-copy ul{list-style:none;padding:0;margin:2rem 0 0}.work-copy li{padding:.8rem 0;border-bottom:1px solid var(--line)}.process-list{list-style:none;padding:0;margin:0}.process-list li{display:grid;grid-template-columns:100px 1fr;padding:2rem 0;border-top:1px solid var(--line)}.process-list li>span{color:var(--accent);font-family:ui-monospace,monospace}.process-list h3{font-size:clamp(2rem,4vw,4rem);margin:0}.process-list p{max-width:560px}.contact{text-align:center;background:var(--accent);color:#111;border:0;border-radius:var(--radius-lg);padding:clamp(3rem,8vw,8rem);margin-block:var(--space-3)}.contact .eyebrow,.contact>p{color:#26211a}.contact h2{font-size:clamp(3rem,7vw,7rem)}.button-light{background:#111;color:#fff}.contact-status{min-height:1.6em;margin-top:1rem}.site-footer{min-height:130px;border-top:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;color:var(--muted);font-size:.75rem}[data-reveal]{opacity:0;transform:translateY(28px);transition:opacity .8s var(--ease),transform .8s var(--ease)}[data-reveal].is-visible{opacity:1;transform:none}@keyframes spin{to{transform:rotate(360deg)}}
.contact-form{display:grid;grid-template-columns:1fr 1fr;gap:1rem;text-align:left;margin:2rem auto 0;max-width:760px}.contact-form label{display:grid;gap:.45rem;font-size:.78rem;font-weight:720}.contact-form input,.contact-form textarea{width:100%;border:1px solid #1115;border-radius:12px;background:#fff;color:#111;padding:.9rem 1rem}.contact-message,.contact-form .button{grid-column:1/-1}
.cinematic-experience[hidden]{display:none}.experience-frame{position:relative;overflow:hidden;border:1px solid var(--line);border-radius:var(--radius-lg);background:#020304;box-shadow:0 40px 120px #0008}.experience-frame video{display:block;width:100%;aspect-ratio:16/9;object-fit:cover}.experience-controls{position:absolute;left:1rem;right:1rem;bottom:1rem;display:grid;grid-template-columns:auto 1fr auto;align-items:center;gap:1rem;padding:.8rem 1rem;border:1px solid #ffffff26;border-radius:999px;background:#05070bd9;backdrop-filter:blur(18px)}.experience-controls button{border:0;background:transparent;color:#fff;cursor:pointer}.experience-controls input{accent-color:var(--accent)}.experience-status{color:var(--muted)}
:focus-visible{outline:3px solid var(--accent);outline-offset:4px}@media(max-width:960px){.hero,.work,.split-heading{grid-template-columns:1fr}.hero-art{justify-self:center;width:min(80vw,500px)}.work-visual{min-height:560px}.principle-grid{grid-template-columns:1fr}.principle-grid article{min-height:220px}.principle-grid h3{margin-top:3rem}}
@media(max-width:760px){.site-header,.site-footer,main{width:min(100% - 28px,var(--max))}.site-header{height:76px}.menu-toggle{display:flex;align-items:center;gap:.6rem}.menu-toggle i,.menu-toggle i::before{display:block;width:18px;height:1px;background:currentColor;transition:transform .2s}.menu-toggle i::before{content:"";transform:translateY(6px)}.menu-toggle[aria-expanded="true"] i{transform:rotate(45deg)}.menu-toggle[aria-expanded="true"] i::before{transform:rotate(90deg)}.site-header nav{position:absolute;top:76px;left:0;right:0;display:none;flex-direction:column;align-items:stretch;padding:1.2rem;background:var(--surface);border:1px solid var(--line);border-radius:0 0 var(--radius-sm) var(--radius-sm)}.site-header nav[data-open="true"]{display:flex}.hero{min-height:auto;padding:4rem 0}.hero h1{font-size:clamp(3.5rem,18vw,6rem)}.hero-art{width:100%}.hero-note{display:none}.section h2{font-size:clamp(2.8rem,14vw,4.5rem)}.service-list article{grid-template-columns:44px 1fr}.service-list article>span:last-child{display:none}.work-visual{min-height:440px}.process-list li{grid-template-columns:54px 1fr}.experience-controls{grid-template-columns:auto 1fr;border-radius:var(--radius-sm)}.experience-controls [data-experience-inspect]{grid-column:1/-1}.site-footer{padding:2rem 0;align-items:flex-start;flex-direction:column;gap:1rem}}
@media(max-width:520px){.contact-form{grid-template-columns:1fr}.contact-form label,.contact-message,.contact-form .button{grid-column:1}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}[data-reveal]{opacity:1;transform:none}}
`,
    'script.js': `const menuButton=document.querySelector('.menu-toggle');const menu=document.querySelector('#site-menu');menuButton?.addEventListener('click',()=>{const open=menuButton.getAttribute('aria-expanded')==='true';menuButton.setAttribute('aria-expanded',String(!open));menu?.setAttribute('data-open',String(!open))});menu?.querySelectorAll('a').forEach((link)=>link.addEventListener('click',()=>{menuButton?.setAttribute('aria-expanded','false');menu?.setAttribute('data-open','false')}));const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches;const reveals=[...document.querySelectorAll('[data-reveal]')];if(reduced||!('IntersectionObserver'in window)){reveals.forEach((node)=>node.classList.add('is-visible'))}else{const observer=new IntersectionObserver((entries)=>entries.forEach((entry)=>{if(entry.isIntersecting){entry.target.classList.add('is-visible');observer.unobserve(entry.target)}}),{threshold:.14});reveals.forEach((node)=>observer.observe(node))}const yearNode=document.querySelector('[data-year]');if(yearNode)yearNode.textContent=String(new Date().getFullYear());const contactForm=document.querySelector('[data-contact-form]');const contactStatus=document.querySelector('.contact-status');contactForm?.addEventListener('invalid',()=>{if(contactStatus)contactStatus.textContent='Please complete every field with a valid email address.'},true);contactForm?.addEventListener('submit',(event)=>{event.preventDefault();if(!contactForm.checkValidity()){if(contactStatus)contactStatus.textContent='Please complete every field with a valid email address.';contactForm.reportValidity();return}if(contactStatus)contactStatus.textContent='Local preview validated. No message was sent.';contactForm.reset()});

const experienceRoot=document.querySelector('[data-cinematic-experience]');const experienceVideo=document.querySelector('[data-cinematic-video]');const experienceToggle=document.querySelector('[data-experience-toggle]');const experienceSeek=document.querySelector('[data-experience-seek]');const experienceStatus=document.querySelector('.experience-status');async function activateExperience(){try{const response=await fetch('./experience/walkthrough.json',{cache:'no-store'});if(!response.ok)return;const manifest=await response.json();const asset=manifest?.activation?.videoAsset;const verified=manifest?.status==='ACTIVE'&&manifest?.activation?.requiresVerifiedArtifact===true&&typeof manifest?.activation?.artifactSha256==='string'&&manifest.activation.artifactSha256.length===64;if(!asset||!verified||!experienceRoot||!experienceVideo)return;experienceVideo.src=asset;experienceRoot.hidden=false;if(experienceStatus)experienceStatus.textContent='Cinematic path ready. Pause at any point to inspect the registered scene.'}catch{/* Optional progressive experience stays hidden when no verified asset exists. */}}experienceToggle?.addEventListener('click',()=>{if(!experienceVideo)return;if(experienceVideo.paused){void experienceVideo.play();experienceToggle.textContent='Pause'}else{experienceVideo.pause();experienceToggle.textContent='Resume'}});experienceVideo?.addEventListener('timeupdate',()=>{if(experienceSeek&&experienceVideo.duration)experienceSeek.value=String(Math.round(experienceVideo.currentTime/experienceVideo.duration*1000))});experienceSeek?.addEventListener('input',()=>{if(experienceVideo?.duration)experienceVideo.currentTime=Number(experienceSeek.value)/1000*experienceVideo.duration});document.querySelector('[data-experience-inspect]')?.addEventListener('click',()=>{experienceVideo?.pause();if(experienceToggle)experienceToggle.textContent='Resume';if(experienceStatus)experienceStatus.textContent='Inspection paused at '+(experienceVideo?.currentTime??0).toFixed(1)+' seconds. Spatial branching activates only when a verified GLB scene is registered.'});void activateExperience();`,
    'brand-mark.svg': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${name} mark"><rect width="64" height="64" rx="18" fill="${palette.surface}"/><path d="M16 42 32 12l16 30-16 10Z" fill="none" stroke="${palette.accent}" stroke-width="3"/><circle cx="32" cy="32" r="5" fill="${palette.accent2}"/></svg>`,
    'content/site-brief.json': `${briefJson}\n`,
    'experience/walkthrough.json': `${walkthroughJson}\n`,
    'design-system.md': `# ${effectiveName} design system\n\n## Direction\n${brief.voice.join(' · ')}\n\n## Tokens\n- Background: ${palette.bg}\n- Surface: ${palette.surface}\n- Ink: ${palette.ink}\n- Accent: ${palette.accent}\n- Secondary accent: ${palette.accent2}\n- Display type: Iowan Old Style / Baskerville / Times New Roman\n- Interface type: ${interfaceFont}\n\n## Principles\n1. One primary action per section.\n2. Never invent social proof, client logos, testimonials, or performance numbers.\n3. Motion explains hierarchy and respects reduced-motion preferences.\n4. All interactive elements remain keyboard-visible with usable touch targets.\n5. The cinematic tier is asset-gated: 4K video may activate pause, seek, and inspection; explorable spatial branching additionally requires a verified GLB scene.\n`,
    'package.json': `${JSON.stringify({ name: slug, version: '1.0.0', type: 'module', private: true, scripts: { dev: 'node ./tools/serve-static.mjs', build: 'node ./tools/validate-static.mjs', test: 'node ./tools/validate-static.mjs', smoke: 'node ./tools/preview-smoke.mjs' } }, null, 2)}\n`,
    '.env.example': `PORT=4173\n# This premium static artifact contains no production credential.\n`,
    'tools/serve-static.mjs': staticServerTool(logoImgOrigin),
    'tools/validate-static.mjs': premiumValidatorTool(),
    'tools/preview-smoke.mjs': previewSmokeTool(),
    'deploy/cloudflare-pages.md': `# Cloudflare Pages handoff\n\nDeployment was not performed by Solomon.\n\n- Build command: npm run build\n- Output directory: .\n- Preview proof: npm run smoke\n\nBefore public deployment, complete every item in content/site-brief.json requiredBeforeLaunch and run browser accessibility, screenshot, performance, and cross-browser QA.\n`,
    'validation-report.md': `# Validation report\n\nStatus is derived from executed checks in solomon-codegen-proof.json.\n\nExecuted locally:\n- Premium semantic/SEO structure contract.\n- Static accessibility affordance contract.\n- Responsive and reduced-motion CSS contract.\n- JavaScript syntax and unsafe-primitive scan.\n- Local HTTP preview of HTML, CSS, JavaScript, and SVG assets.\n- Isolated mobile Chromium proof that the site opens and the menu opens, exposes clickable links, and closes after navigation.\n- Isolated Chromium proof that the inquiry form rejects empty and malformed-email input, accepts valid local input, and sends no external request.\n- Asset-gated 4K cinematic/spatial experience contract.\n\nStill required before production:\n- Human creative review and final content approval.\n- Cross-browser screenshots and rendering checks.\n- Full accessibility-tree, contrast, keyboard, and performance audits.\n- Verified media artifacts for any activated cinematic or spatial experience.\n- Real contact/CRM connection and production deployment.\n`,
    'README.md': `# ${projectName}\n\nPremium static website foundation generated by Solomon CodeGen.\n\n## Run and prove\n- npm test\n- npm run smoke\n- npm run dev\n- Windows: launch-dev.bat\n- PowerShell: ./launch-dev.ps1\n\n## Handoff\n- Creative and launch brief: content/site-brief.json\n- Asset-gated 4K cinematic/spatial contract: experience/walkthrough.json\n- Design direction and tokens: design-system.md\n- Deployment guide: deploy/cloudflare-pages.md\n- Cryptographic artifact proof: solomon-codegen-proof.json\n\nThe artifact is not represented as publicly deployed. Complete the required-before-launch list and browser QA before production. The cinematic section stays hidden until a verified 4K MP4 is registered; a generated video never becomes an explorable world without a separately verified spatial artifact.\n`,
    'launch.bat': `@echo off\nstart "" "%~dp0index.html"\n`,
    'launch.ps1': `Start-Process -FilePath (Join-Path $PSScriptRoot "index.html")\n`,
  };
}
