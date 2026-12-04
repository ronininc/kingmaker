import { Router } from 'express';

export const merchantDemoRouter = Router();

merchantDemoRouter.get('/plan', (_req, res) => {
  res.json({
    name: 'Solomon Merchant Demo Mode',
    purpose: 'Run predictable customer-facing proof prompts without improvising under pressure.',
    prompts: [
      {
        id: 'facebook-margin-mixed-business',
        title: 'Mixed Business Facebook Spend',
        framework: 'marketing',
        declaredValue: 12000,
        query:
          'Should I spend $12,000 on Facebook ads this month to increase overall profit margin by 20% across my restaurant doing $80,000/month and my used car dealership doing $250,000/month? Do not reduce staff, do not degrade customer experience, keep pricing competitive, treat the restaurant and dealership separately, include CRM/customer follow-up logic, and state whether fabrication or codegen are relevant.',
        expected: [
          'CONDITIONS',
          'restaurant and dealership separated',
          'CRM/customer follow-up logic',
          'fabrication NOT RELEVANT',
          'codegen NOT RELEVANT unless building a tool',
        ],
      },
      {
        id: 'missing-numbers-checklist',
        title: 'Missing Numbers Checklist',
        framework: 'business',
        declaredValue: 0,
        query:
          'Generate the exact missing numbers checklist needed before approving a merchant marketing spend. Include gross margin, net margin, CAC, conversion rate, average ticket, repeat purchase rate, food cost, labor cost, inventory turn, front-end gross, back-end gross, and recon cost.',
        expected: ['specific missing data', 'no hallucinated assumptions'],
      },
      {
        id: 'evidence-discipline',
        title: 'Evidence Discipline',
        framework: 'business',
        declaredValue: 0,
        query:
          'Explain what evidence Solomon used for this decision. State whether uploaded context, online data, CRM data, fabrication, or codegen were used. If none were used, say so directly.',
        expected: ['used uploaded context yes/no', 'used online data yes/no', 'no fake execution claims'],
      },
    ],
  });
});

merchantDemoRouter.get('/missing-data-checklist', (_req, res) => {
  res.json({
    title: 'Merchant Missing Data Checklist',
    items: [
      'Current gross margin',
      'Current net margin',
      'Ad conversion rate',
      'Average ticket',
      'Average gross profit per sale',
      'Repeat purchase rate',
      'Customer acquisition cost',
      'Lead-to-sale conversion',
      'Restaurant food cost %',
      'Restaurant labor %',
      'Dealership front-end gross',
      'Dealership back-end gross',
      'Recon cost',
      'Inventory turn rate',
      'Lead source attribution',
      'Follow-up status by lead',
      'Lost-sale reason',
      'Review date and stop-loss threshold',
    ],
  });
});

