// PRODUCT SHOWCASE — a merchant's items, rendered.
//
// The ask: a page that shows a merchant's best items moving, the way a good
// product reel does. Titan can render now (see titan-media-production), so the
// missing piece was never the renderer — it was the road from "these are the
// items" to "here is a scene spec worth rendering".
//
// ── WHAT THE MERCHANT DATA ACTUALLY CONTAINS ────────────────────────────────
//
// CloverMenuItemSnapshot carries `label`, `itemId` and `modifierGroups`. There
// is NO price and NO image. That is the single most important fact about this
// lane, and it decides the whole design: a Clover-sourced showcase knows what
// the items are CALLED and nothing about what they LOOK like.
//
// So there are two honest tiers, and they are labelled differently because they
// ARE different:
//
//   PHOTOGRAPHIC  the operator supplied real imagery of the real item. This is
//                 the only tier that shows a customer their actual product.
//   TYPOGRAPHIC   only a name is known. A designed card carrying the item's
//                 name — real information, presented well.
//
// ── WHAT THIS WILL NOT DO ───────────────────────────────────────────────────
//
// It will not fetch a stock photo of "a burger" and present it as the merchant's
// burger. That is the whole temptation of this feature and it is the one thing
// that turns a showcase into a lie: a customer orders what they saw. CC0 imagery
// is permitted as BACKDROP and never as the product, and every rendered item
// records which tier produced it so nobody downstream can conflate them.
//
// A merchant with no photos gets a typographic showcase that looks deliberate,
// plus a truthful note that photographs would make it a product reel. That is a
// better outcome than a beautiful page selling food they do not serve.

import type { SceneSpec } from './media-production-orchestrator.js';

export type ShowcaseTier = 'PHOTOGRAPHIC' | 'TYPOGRAPHIC';

export interface ShowcaseItem {
  /** What the merchant calls it. The one field Clover reliably gives us. */
  label: string;
  itemId?: string;
  /** Only when the operator supplied real imagery OF THIS ITEM. */
  imagePath?: string;
  /** Optional, and never invented — an absent price is simply not shown. */
  priceText?: string;
  /** Short selling line, if the operator wrote one. */
  blurb?: string;
}

export interface ShowcaseScene {
  item: ShowcaseItem;
  tier: ShowcaseTier;
  spec: SceneSpec;
  /** Why this tier — shown to the operator, not buried. */
  tierReason: string;
}

export interface ShowcasePlan {
  merchantName: string;
  scenes: ShowcaseScene[];
  photographic: number;
  typographic: number;
  /** Plain sentence for the operator about what this will actually look like. */
  summary: string;
  /** What would make it better, stated concretely rather than as a nag. */
  toImprove: string[];
}

/** A stable, readable id for an item's scene. */
function sceneId(item: ShowcaseItem, index: number): string {
  const base = String(item.itemId || item.label || `item-${index + 1}`)
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return base || `item-${index + 1}`;
}

/**
 * Build the scene for one item.
 *
 * The spec's provenance map is the mechanism that keeps this honest: every value
 * is marked SPOKEN (the operator gave it), DERIVED (computed from what they
 * gave) or DEFAULT (ours). A downstream reader can therefore tell the merchant's
 * own words from our staging without asking.
 */
export function sceneForItem(item: ShowcaseItem, index = 0): ShowcaseScene {
  const label = String(item.label || '').trim();
  const hasPhoto = Boolean(String(item.imagePath || '').trim());
  const tier: ShowcaseTier = hasPhoto ? 'PHOTOGRAPHIC' : 'TYPOGRAPHIC';

  const provenance: SceneSpec['provenance'] = {
    title: 'SPOKEN',
    // The camera move, lighting and timing are ours. Marking them DEFAULT stops
    // a later reader treating our staging as the merchant's art direction.
    camera_distance: 'DEFAULT',
    key_intensity: 'DEFAULT',
    surface: 'DEFAULT',
  };
  if (item.blurb) provenance.logline = 'SPOKEN';
  if (hasPhoto) provenance.product_image = 'SPOKEN';
  if (item.priceText) provenance.price = 'SPOKEN';

  const parameters: SceneSpec['parameters'] = [
    { id: 'camera_distance', label: 'Camera distance', kind: 'number', value: hasPhoto ? 6.5 : 9 } as never,
    { id: 'key_intensity', label: 'Key light', kind: 'number', value: 1400 } as never,
    { id: 'surface', label: 'Surface', kind: 'text', value: 'dry concrete' } as never,
    { id: 'rim_colour', label: 'Rim colour', kind: 'text', value: '#f0c468' } as never,
  ];
  // The name goes in either way. It is the one piece of the merchant's own data
  // that is always present, and a product shot with nothing naming it is a
  // photograph rather than a listing — the first render of this tier came back
  // showing the food and the price with no idea what the dish was called.
  parameters.push({ id: 'headline', label: 'Headline', kind: 'text', value: label } as never);
  if (hasPhoto) {
    // With a photograph the name captions the product. Without one it IS the
    // subject, which is what makes the typographic tier a deliberate design
    // rather than an empty frame.
    parameters.push({ id: 'product_image', label: 'Product image', kind: 'text', value: item.imagePath } as never);
  }
  if (item.priceText) parameters.push({ id: 'price', label: 'Price', kind: 'text', value: item.priceText } as never);

  return {
    item,
    tier,
    tierReason: hasPhoto
      ? 'A photograph of this item was supplied, so the render shows the real product.'
      : 'No photograph was supplied, so this is a designed card carrying the name. It will NOT show a stand-in product.',
    spec: {
      title: label || `Item ${index + 1}`,
      logline: item.blurb?.trim() || (hasPhoto ? `${label}, shown close.` : `${label}.`),
      beats: hasPhoto
        ? ['Hold on the product', 'Slow orbit', 'Settle on the hero angle']
        : ['Name rises', 'Hold', 'Settle'],
      parameters,
      provenance,
    },
  };
}

export interface ShowcaseInput {
  merchantName: string;
  items: ShowcaseItem[];
  /** Cap so a 300-item menu does not become a 300-render job by accident. */
  maxItems?: number;
}

/**
 * Plan a showcase from whatever the merchant data actually contains.
 *
 * Returns a PLAN rather than rendering, because rendering is minutes of GPU and
 * the operator should see what they are about to get — particularly the tier
 * split — before it runs.
 */
export function planShowcase(input: ShowcaseInput): ShowcasePlan {
  // Unnamed is said as unnamed: a placeholder name ("This business") reads as if the subject were known.
  const merchantName = String(input.merchantName || '').trim() || 'an unnamed business';
  const cap = Math.max(1, Math.min(input.maxItems ?? 8, 24));
  const items = (input.items ?? [])
    .filter((i) => String(i?.label || '').trim())
    .slice(0, cap);

  const scenes = items.map((item, i) => sceneForItem(item, i));
  const photographic = scenes.filter((s) => s.tier === 'PHOTOGRAPHIC').length;
  const typographic = scenes.length - photographic;

  const toImprove: string[] = [];
  if (typographic > 0) {
    toImprove.push(
      `${typographic} item${typographic === 1 ? ' has' : 's have'} no photograph. Supply images and ${typographic === 1 ? 'it becomes' : 'they become'} a real product reel instead of a name card.`,
    );
  }
  if (scenes.every((s) => !s.item.priceText)) {
    toImprove.push('No prices were supplied, so none are shown. Clover\'s menu snapshot does not carry price, so these have to come from you or a connector that reads it.');
  }
  if (items.length === 0) {
    toImprove.push('No items were supplied, so there is nothing to show.');
  }

  return {
    merchantName,
    scenes,
    photographic,
    typographic,
    summary: scenes.length === 0
      ? `Nothing to show for ${merchantName} — no items were supplied.`
      : photographic === scenes.length
        ? `${scenes.length} item${scenes.length === 1 ? '' : 's'} for ${merchantName}, all with real photographs.`
        : photographic === 0
          ? `${scenes.length} item${scenes.length === 1 ? '' : 's'} for ${merchantName}, all name-only — no photographs were supplied, so none will show a product.`
          : `${scenes.length} items for ${merchantName}: ${photographic} with real photographs, ${typographic} name-only.`,
    toImprove,
  };
}

export interface ShowcaseRender {
  item: ShowcaseItem;
  tier: ShowcaseTier;
  rendered: boolean;
  artifactPath?: string;
  /** Verbatim from the renderer when it refused. Never flattened to "failed". */
  reason?: string;
}

export interface ShowcaseResult {
  plan: ShowcasePlan;
  renders: ShowcaseRender[];
  produced: number;
  failed: number;
  /** What the operator is actually holding when this returns. */
  summary: string;
}

/**
 * Run the plan.
 *
 * Renders one item at a time on purpose: each is minutes of GPU, and a partial
 * result the operator can look at beats an all-or-nothing batch that reports
 * nothing until the last frame. A failure on one item does not abandon the rest,
 * and every failure carries the renderer's own reason rather than a summary of
 * it — "the image at X could not be read" tells the operator what to fix, and
 * "failed" does not.
 */
export async function renderShowcase(
  input: ShowcaseInput,
  produce: (request: { mediaKind: string; scene: SceneSpec; frames: number; width: number; height: number }) => Promise<{
    productionStatus: string;
    artifact?: { artifactPath: string } | null;
    failureReason?: string;
  }>,
  options: { frames?: number; width?: number; height?: number; onItem?: (r: ShowcaseRender) => void } = {},
): Promise<ShowcaseResult> {
  const plan = planShowcase(input);
  const renders: ShowcaseRender[] = [];

  for (const scene of plan.scenes) {
    let render: ShowcaseRender;
    try {
      const result = await produce({
        mediaKind: 'animation_sequence',
        scene: scene.spec,
        frames: options.frames ?? 90,
        width: options.width ?? 1280,
        height: options.height ?? 720,
      });
      render = result.artifact?.artifactPath
        ? { item: scene.item, tier: scene.tier, rendered: true, artifactPath: result.artifact.artifactPath }
        : { item: scene.item, tier: scene.tier, rendered: false, reason: String(result.failureReason ?? result.productionStatus) };
    } catch (error) {
      render = { item: scene.item, tier: scene.tier, rendered: false, reason: (error as Error)?.message ?? String(error) };
    }
    renders.push(render);
    // The console shows these as they land; a showcase of twenty items should
    // not look like a hang for the first nineteen.
    if (options.onItem) { try { options.onItem(render); } catch { /* a display fault must not lose a render */ } }
  }

  const produced = renders.filter((r) => r.rendered).length;
  const failed = renders.length - produced;
  return {
    plan,
    renders,
    produced,
    failed,
    summary: renders.length === 0
      ? plan.summary
      : failed === 0
        ? `${produced} item${produced === 1 ? '' : 's'} rendered for ${plan.merchantName}.`
        : `${produced} of ${renders.length} rendered for ${plan.merchantName}; ${failed} did not: ${renders.filter((r) => !r.rendered).map((r) => `${r.item.label} (${r.reason})`).join('; ')}`,
  };
}

/**
 * Items from a Clover menu snapshot.
 *
 * Deliberately lossy in the honest direction: the snapshot has label and
 * modifier groups, so that is what comes out. No price and no image are
 * fabricated to fill the shape.
 */
export function itemsFromCloverSnapshot(snapshot: { items?: Array<{ label?: string; itemId?: string }> } | null | undefined): ShowcaseItem[] {
  return (snapshot?.items ?? [])
    .map((i) => ({ label: String(i?.label || '').trim(), itemId: i?.itemId }))
    .filter((i) => i.label);
}
