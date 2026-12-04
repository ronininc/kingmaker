// lib/merch-catalog.mjs — K Office: the merch launch set (marketplace-engines spec §3; program
// items 32 + 33). The product definitions for the POD line and the crafted tier, as DATA: every
// record names its locked-art source (spec §3.2 — designs come from locked original art only,
// never generated substitutes), its product line, and its tier. Prices and base costs are null:
// pricing is the owner's dial, and this catalog invents no numbers. Functional claims ride their
// records with verificationRef null — the honest pending state (supplier verification is a build
// step, spec §3.4): the honesty gate in lib/merch.mjs refuses to print them until a reference
// lands, so a seeded draft can be catalogued but cannot be listed with unverified cloth claims.
//
// Locked art named here (paths from the record, files as they exist in Robbie's workspace):
//   RONIN_CREST      content-engine/kingmaker-brand/ronin-logo-cut-hires.png — the canonical
//                    Ronin crest, named the canonical logo source 2026-10-24.
//   HOID_SHEET       your_files/hoid-dismas-content-set-2026-10-24/character-sheet-final.webp —
//                    the locked Hoid character sheet (faceted split mask, crested leather).
//   SOLOMON_ORB      ronininc-site-deploy/assets/solomon-logo.png — the Solomon orb mark as named
//                    in the record from Robbie's site checkout. The file does NOT live in this
//                    workspace; copying it into the design registry is an open stub (see
//                    build report) — the record names the source, it does not pretend to hold it.

export const LOCKED_ART = Object.freeze({
  roninCrest: 'content-engine/kingmaker-brand/ronin-logo-cut-hires.png',
  hoidCharacterSheet: 'your_files/hoid-dismas-content-set-2026-10-24/character-sheet-final.webp',
  solomonOrb: 'ronininc-site-deploy/assets/solomon-logo.png',
});

const SIZES = ['S', 'M', 'L', 'XL', 'XXL'].map((name) => ({ id: `size-${name.toLowerCase()}`, name }));
const SHOE_SIZES = ['8', '9', '10', '11', '12', '13'].map((name) => ({ id: `us-${name}`, name: `US ${name}` }));
const ONE_SIZE = [{ id: 'one-size', name: 'One size' }];

/** The launch set: POD first (the zero-labor tier), then the crafted tier. All drafts. */
export const LAUNCH_PRODUCTS = Object.freeze([
  // ── Item 32 — POD line (spec §3.3) ──────────────────────────────────────────────────────────
  {
    id: 'kingmaker-logo-tee',
    title: 'Kingmaker Logo Tee',
    line: 'kingmaker',
    tier: 'pod',
    art: { files: [LOCKED_ART.roninCrest], note: 'Kingmaker logo print with RONIN INC named on the garment, from the canonical crest file' },
    design: { placement: 'chest print', garment: 'tee' },
    variants: SIZES,
    claims: [],
    price: null,
    baseCost: null,
  },
  {
    id: 'kingmaker-hoodie',
    title: 'Kingmaker Hoodie',
    line: 'kingmaker',
    tier: 'pod',
    art: { files: [LOCKED_ART.roninCrest], note: 'Kingmaker logo print with RONIN INC named on the garment, from the canonical crest file' },
    design: { placement: 'chest print', garment: 'hoodie' },
    variants: SIZES,
    claims: [],
    price: null,
    baseCost: null,
  },
  {
    id: 'solomon-orb-hat',
    title: 'Solomon Orb Hat',
    line: 'solomon',
    tier: 'pod',
    art: { files: [LOCKED_ART.solomonOrb], note: 'Solomon orb mark. Solomon line: closed/paid product rules — this record is its own line, never bundled into Kingmaker-free surfaces (spec §3.1)' },
    design: { placement: 'front panel', garment: 'hat' },
    variants: ONE_SIZE,
    claims: [],
    price: null,
    baseCost: null,
  },
  {
    id: 'slogan-tee-sudo',
    title: 'Slogan Tee — "~sudo deez nuts"',
    line: 'hoid-dismas',
    tier: 'pod',
    art: { files: [LOCKED_ART.roninCrest], note: 'Slogan pairing composed from locked art (spec §3.2): the slogan set in house type with a small crest hit; the slogan is Robbie\'s example verbatim' },
    design: { placement: 'chest print', garment: 'tee', slogan: '~sudo deez nuts' },
    variants: SIZES,
    claims: [],
    price: null,
    baseCost: null,
  },

  // ── Item 33 — crafted tier (spec §3.4): made-to-order, never stocked ───────────────────────
  {
    id: 'kingmaker-crested-leather-jacket',
    title: 'Kingmaker Crested Leather Jacket',
    line: 'kingmaker',
    tier: 'crafted',
    art: {
      files: [LOCKED_ART.roninCrest, LOCKED_ART.hoidCharacterSheet],
      note: 'Embroidery digitized from the canonical crest and proofed against the locked character sheet — the jacket the character wears (spec §3.2). Physical sample is show-first before the line opens',
    },
    design: { garment: 'crested leather jacket' },
    embroidery: {
      chest: 'Embroidered Ronin crest on the chest',
      back: 'RONIN INC lettering with the crest across the back',
      proofGate: 'embroidery proof against the locked sheets + physical sample show-first (spec §3.2)',
    },
    variants: SIZES,
    claims: [],
    price: null,
    baseCost: null,
  },
  {
    id: 'kingmaker-heated-tech-garment',
    title: 'Kingmaker Heated Tech Garment',
    line: 'kingmaker',
    tier: 'crafted',
    art: { files: [LOCKED_ART.roninCrest], note: 'Crest hit from the canonical crest file' },
    design: { garment: 'tech garment, heating elements fitted' },
    variants: SIZES,
    claims: [
      { id: 'heating', kind: 'heating', text: 'Heated lining — wattage and runtime figures print only once verified', verificationRef: null },
    ],
    price: null,
    baseCost: null,
  },
  {
    id: 'kingmaker-faraday-hoodie',
    title: 'Kingmaker Faraday Hoodie',
    line: 'kingmaker',
    tier: 'crafted',
    art: { files: [LOCKED_ART.roninCrest], note: 'Crest hit from the canonical crest file' },
    design: { garment: 'hoodie with Faraday-fabric pocket and lining' },
    variants: SIZES,
    claims: [
      { id: 'faraday-attenuation', kind: 'faraday-attenuation', text: 'Faraday-fabric pocket lining — attenuation (dB per band) prints only once verified', verificationRef: null },
      { id: 'anti-tracking', kind: 'anti-tracking', text: 'Anti-tracking lining — shielding behavior prints only once verified', verificationRef: null },
    ],
    price: null,
    baseCost: null,
  },
  {
    id: 'silent-step-shoes',
    title: 'Silent-Step Shoes',
    line: 'kingmaker',
    tier: 'crafted',
    art: { files: [LOCKED_ART.roninCrest], note: 'Crest hit from the canonical crest file' },
    design: { garment: 'footwear, sound-dampening soles' },
    variants: SHOE_SIZES,
    claims: [
      { id: 'silence', kind: 'silence', text: 'Sound-dampening soles — measured dB reduction prints only once verified', verificationRef: null },
    ],
    price: null,
    baseCost: null,
  },
  {
    id: 'anti-flock-overshirt',
    title: 'Anti-Flock Overshirt',
    line: 'kingmaker',
    tier: 'crafted',
    art: { files: [LOCKED_ART.roninCrest], note: 'Crest hit from the canonical crest file' },
    design: { garment: 'overshirt, camera-defeating pattern class aimed at the ALPR era' },
    gates: {
      // Spec §3.4 build step: a naming + trademark check on the line name BEFORE it is ever
      // listed — the name itself is a legal surface. The listing writer refuses until this gate
      // carries a passed check with a reference.
      namingTrademarkCheck: { status: 'required-pending', ref: null },
    },
    variants: SIZES,
    claims: [
      { id: 'anti-surveillance', kind: 'anti-surveillance', text: 'Camera-defeating pattern class — effectiveness prints only once verified', verificationRef: null },
    ],
    price: null,
    baseCost: null,
  },
  {
    id: 'covert-aramid-lined-jacket',
    title: 'Covert Aramid-Lined Jacket',
    line: 'kingmaker',
    tier: 'crafted',
    art: { files: [LOCKED_ART.roninCrest], note: 'Crest hit from the canonical crest file' },
    design: { garment: 'jacket with covert aramid lining — cut/slash-resistant workwear class (motorcycle/workwear lane, spec §3.4)' },
    variants: SIZES,
    claims: [
      { id: 'cut-resistance', kind: 'cut-resistance', text: 'Cut/slash-resistant aramid lining — the standard and level print only once verified', verificationRef: null },
    ],
    price: null,
    baseCost: null,
  },
]);
