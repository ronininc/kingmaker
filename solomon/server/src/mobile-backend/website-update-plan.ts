import { CARD_DATA_BOUNDARY } from './dropshipping-mission.js';
import { websiteSetupInstructions } from './website-targets.js';
import type { WebsiteTargetRecord } from './schema.js';

export function matchWebsiteTarget(prompt: string, targets: WebsiteTargetRecord[]): WebsiteTargetRecord | undefined {
  const lower = prompt.toLowerCase();
  return targets.find((target) => {
    const hostname = new URL(target.url).hostname.toLowerCase();
    return lower.includes(hostname) || lower.includes(target.id.toLowerCase()) || lower.includes(target.label.toLowerCase());
  });
}

export function buildWebsiteUpdatePlan(input: {
  tenantId: string;
  target: WebsiteTargetRecord;
  changeRequest: string;
  services?: string[];
}) {
  const changeRequest = input.changeRequest.trim();
  if (!changeRequest) throw new Error('A website change description is required.');
  const services = [...new Set((input.services ?? []).map((service) => service.trim()).filter(Boolean))].slice(0, 25);
  return {
    planType: 'GOVERNED_WEBSITE_UPDATE',
    tenantId: input.tenantId,
    targetId: input.target.id,
    targetLabel: input.target.label,
    targetUrl: input.target.url,
    changeRequest,
    requestedServices: services,
    externalActionTaken: false,
    approvalRequiredForPublish: true,
    cardBoundary: CARD_DATA_BOUNDARY,
    operatorSteps: websiteSetupInstructions(input.target),
    solomonSteps: [
      'Convert the description into acceptance criteria, routes/components, data contracts, connector scopes, migration needs, and rollback conditions.',
      'Use CodeGen to build a bounded change package and run its repository tests without publishing.',
      'Explain any provider-side account, webhook, OAuth, DNS, billing, or marketplace setup the operator must perform manually.',
      'After the operator returns, probe each credentialed connector and keep failed or unproven connectors CONFIG_REQUIRED.',
      'Stage the package against the registered target URL with its target-specific credential reference.',
      'Show the diff, test receipts, expected external effects, and rollback method before requesting approval.',
      'Publish only with approval bound to the exact capability and idempotency key, then verify the returned revision.',
    ],
    requiredEvidence: [
      'Target registration and HTTPS verification receipt',
      'Acceptance criteria and generated change artifact',
      'Build/test receipt',
      'Connector health and scope receipts',
      'Approval bound to WEBSITE.CUSTOM_URL.UPDATE_SITE and the update idempotency key',
      'Provider revision/deployment receipt and post-update verification',
    ],
    nextAction: input.target.authMode === 'NONE'
      ? 'Configure authenticated provider-side update handling and a runtime secret reference; unauthenticated production writes are blocked.'
      : 'Complete the target setup instructions, then ask Solomon to verify the target and stage this change package.',
  };
}
