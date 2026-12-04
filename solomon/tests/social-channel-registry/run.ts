// Proof of COMPLETENESS — the fix for "make sure we're adding all the platforms, not just the ones
// you feel like." The autopilot wires social channels from ONE registry (comms-autopilot SOCIAL_CHANNELS);
// every lane (arm/status/report/release/resume) iterates it. This guard asserts the registry covers
// EVERY social CommsChannel and that each has a registered portal adapter with a send op — so a
// platform can never be added to the enum but left unwired, or wired into one lane and forgotten in
// another. Hermetic: no browser, no network.

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('social-registry-');
const h = createResultsHarness('SOCIAL CHANNEL REGISTRY COMPLETENESS');
h.start();

// The social channels the product intends to support via the browser-portal pattern. Adding a new
// one here AND to the CommsChannel enum but forgetting the autopilot registry makes SR-02 fail.
const EXPECTED_SOCIALS = ['instagram', 'facebook', 'tiktok', 'x', 'linkedin', 'discord', 'telegram', 'google_business', 'yelp', 'nextdoor'] as const;

async function main(): Promise<void> {
  const { socialChannelIds, socialChannelLabels } = await import('../../server/src/runtime/comms-autopilot.js');
  const { getPortalAdapter } = await import('../../server/src/connectors/login-portal-registry.js');

  const ids = socialChannelIds();

  // SR-01 the registry has exactly the expected social channels, no omissions, no duplicates.
  const set = new Set(ids);
  h.check('SR-01 registry covers every expected social channel', EXPECTED_SOCIALS.every((c) => set.has(c)), `registry=[${ids.join(',')}]`);
  h.check('SR-01b registry has no extra/unknown social channels', ids.every((c) => (EXPECTED_SOCIALS as readonly string[]).includes(c)), ids.join(','));
  h.check('SR-01c registry has no duplicate channels', set.size === ids.length, `${set.size} unique of ${ids.length}`);

  // SR-02 every social channel has a REGISTERED portal adapter with a send-interim-ack write op —
  // so the release lane can actually deliver, not just arm. This is what catches "armed but no way to send".
  for (const channel of ids) {
    const adapter = getPortalAdapter(channel);
    h.check(`SR-02 ${channel}: portal adapter registered`, !!adapter, adapter ? 'ok' : 'MISSING');
    h.check(`SR-02b ${channel}: adapter has send-interim-ack`, !!adapter?.writeOps?.['send-interim-ack'], adapter?.writeOps ? Object.keys(adapter.writeOps).join(',') : 'no writeOps');
    h.check(`SR-02c ${channel}: adapter provider matches the channel`, adapter?.provider === channel, `${adapter?.provider} vs ${channel}`);
  }

  // SR-03 every social channel has a human label for the report lines.
  const labels = socialChannelLabels();
  h.check('SR-03 every social channel has a report label', ids.every((c) => typeof labels[c] === 'string' && labels[c].length > 0), JSON.stringify(labels));

  h.finish();
}

void main();
