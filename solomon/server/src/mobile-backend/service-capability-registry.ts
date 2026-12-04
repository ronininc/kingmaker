export type ServiceFamily =
  | 'IDENTITY'
  | 'EMAIL'
  | 'CALENDAR'
  | 'CONTACTS'
  | 'SMS'
  | 'CRM'
  | 'PAYMENTS'
  | 'WEBSITE'
  | 'ECOMMERCE'
  | 'FILES'
  | 'DOCUMENTS'
  | 'PROJECT_MANAGEMENT'
  | 'DEVOPS'
  | 'ANALYTICS'
  | 'FORMS'
  | 'SUPPORT'
  | 'ACCOUNTING'
  | 'CUSTOM_API'
  | 'WEBHOOK'
  | 'MANUAL';

export type ServiceProvider =
  | 'GENERIC'
  | 'GOOGLE'
  | 'MICROSOFT'
  | 'GMAIL'
  | 'OUTLOOK'
  | 'SENDGRID'
  | 'MAILCHIMP'
  | 'TWILIO'
  | 'HUBSPOT'
  | 'SALESFORCE'
  | 'STRIPE'
  | 'SQUARE'
  | 'SHOPIFY'
  | 'ALIBABA'
  | 'SANMAR'
  | 'CJ_DROPSHIPPING'
  | 'PRINTFUL'
  | 'PRINTIFY'
  | 'CUSTOM_URL'
  | 'WOOCOMMERCE'
  | 'SQUARESPACE'
  | 'WORDPRESS'
  | 'WEBFLOW'
  | 'WIX'
  | 'GOOGLE_DRIVE'
  | 'DROPBOX'
  | 'NOTION'
  | 'GOOGLE_DOCS'
  | 'ASANA'
  | 'TRELLO'
  | 'MONDAY'
  | 'GITHUB'
  | 'GITLAB'
  | 'CLOUDFLARE'
  | 'VERCEL'
  | 'NETLIFY'
  | 'RAILWAY'
  | 'GOOGLE_ANALYTICS'
  | 'TYPEFORM'
  | 'ZENDESK'
  | 'QUICKBOOKS'
  | 'ZAPIER'
  | 'MAKE'
  | 'CUSTOM';

export type CapabilityRisk = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type CapabilityMode = 'DEFAULT' | 'OPTIONAL_TOGGLE' | 'MANUAL_ONLY';

export interface ServiceCapability {
  id: string;
  family: ServiceFamily;
  provider: ServiceProvider;
  method: string;
  label: string;
  description: string;
  defaultEnabled: boolean;
  mode: CapabilityMode;
  externalAction: boolean;
  approvalRequired: boolean;
  authorityRequired: 'OBSERVE' | 'DRAFT' | 'BUILD' | 'DEPLOY' | 'SPEND' | 'AUTONOMOUS_BUDGET';
  risk: CapabilityRisk;
  requiredEnv?: string[];
}

function cap(input: Omit<ServiceCapability, 'id'>): ServiceCapability {
  return {
    ...input,
    id: `${input.family}.${input.provider}.${input.method}`,
  };
}

export const DEFAULT_SERVICE_CAPABILITIES: ServiceCapability[] = [
  cap({ family: 'EMAIL', provider: 'GMAIL', method: 'CREATE_DRAFT', label: 'Create Gmail Draft', description: 'Stage an email draft for user review.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'MEDIUM', requiredEnv: ['GMAIL_ACCESS'] }),
  cap({ family: 'EMAIL', provider: 'GMAIL', method: 'SEND_EMAIL', label: 'Send Gmail Email', description: 'Send an approved email.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['GMAIL_ACCESS'] }),
  cap({ family: 'EMAIL', provider: 'GMAIL', method: 'SEARCH_THREADS', label: 'Search Gmail Threads', description: 'Search inbox and message threads for evidence or workflow context.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['GMAIL_ACCESS'] }),

  cap({ family: 'CALENDAR', provider: 'GOOGLE', method: 'CREATE_EVENT', label: 'Create Calendar Event', description: 'Create approved calendar events and meeting blocks.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'MEDIUM', requiredEnv: ['GOOGLE_CALENDAR_ACCESS'] }),
  cap({ family: 'CALENDAR', provider: 'GOOGLE', method: 'UPDATE_EVENT', label: 'Update Calendar Event', description: 'Update approved calendar events.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'MEDIUM', requiredEnv: ['GOOGLE_CALENDAR_ACCESS'] }),
  cap({ family: 'CALENDAR', provider: 'GOOGLE', method: 'CREATE_MEETING_LINK', label: 'Create Meeting Link', description: 'Attach a meeting link to a scheduled event.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'MEDIUM', requiredEnv: ['GOOGLE_CALENDAR_ACCESS'] }),

  cap({ family: 'CONTACTS', provider: 'GOOGLE', method: 'RESOLVE_CONTACT', label: 'Resolve Contact', description: 'Resolve people, phone numbers, and emails from connected contacts.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['GOOGLE_CONTACTS_ACCESS'] }),

  cap({ family: 'SMS', provider: 'TWILIO', method: 'SEND_SMS', label: 'Send SMS', description: 'Send an approved SMS through configured provider.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['SMS_PROVIDER', 'SMS_API_KEY'] }),

  cap({ family: 'CRM', provider: 'GENERIC', method: 'SEGMENT_CUSTOMERS', label: 'Segment Customers', description: 'Build customer segments for campaigns and follow-up.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'BUILD', risk: 'MEDIUM' }),
  cap({ family: 'CRM', provider: 'GENERIC', method: 'FILTER_BY_CONSENT', label: 'Filter By Consent', description: 'Filter customers by communication consent before campaigns.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'BUILD', risk: 'HIGH' }),
  cap({ family: 'CRM', provider: 'GENERIC', method: 'LOG_OUTCOME', label: 'Log CRM Outcome', description: 'Record campaign or contact outcomes.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'BUILD', risk: 'LOW' }),

  cap({ family: 'PAYMENTS', provider: 'STRIPE', method: 'CREATE_PAYMENT_LINK', label: 'Create Payment Link', description: 'Create approved payment links for products or invoices.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'SPEND', risk: 'CRITICAL', requiredEnv: ['STRIPE_ACCESS'] }),
  cap({ family: 'PAYMENTS', provider: 'SQUARE', method: 'CREATE_INVOICE', label: 'Create Invoice', description: 'Create approved invoices.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'SPEND', risk: 'CRITICAL', requiredEnv: ['SQUARE_ACCESS'] }),

  cap({ family: 'WEBSITE', provider: 'GENERIC', method: 'CREATE_PAGE', label: 'Create Website Page', description: 'Create a staged website page.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['WEBSITE_DEPLOY_ACCESS'] }),
  cap({ family: 'WEBSITE', provider: 'GENERIC', method: 'INSERT_LINK', label: 'Insert Website Link', description: 'Insert a link, CTA, nav item, or merch hook into the website.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['WEBSITE_DEPLOY_ACCESS'] }),
  cap({ family: 'WEBSITE', provider: 'GENERIC', method: 'ROLLBACK_PAGE', label: 'Rollback Website Page', description: 'Rollback a website change.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['WEBSITE_DEPLOY_ACCESS'] }),

  cap({ family: 'ECOMMERCE', provider: 'SHOPIFY', method: 'CREATE_PRODUCT', label: 'Create Shopify Product', description: 'Create a staged Shopify product.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'SHOPIFY', method: 'CREATE_COLLECTION', label: 'Create Shopify Collection', description: 'Create or update a Shopify product collection.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'SHOPIFY', method: 'PUBLISH_STORE', label: 'Publish Shopify Store', description: 'Publish approved e-commerce store changes.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'CRITICAL', requiredEnv: ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'SHOPIFY', method: 'READ_SHOP', label: 'Read Shopify Shop', description: 'Probe the connected Shopify shop without mutation.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'LOW', requiredEnv: ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'SHOPIFY', method: 'READ_PUBLICATIONS', label: 'Read Shopify Publications', description: 'Read bounded Shopify sales-channel publication identifiers before an approved product publish.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'SHOPIFY', method: 'READ_PRODUCTS', label: 'Read Shopify Products', description: 'Read tenant-targeted Shopify product state.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'SHOPIFY', method: 'READ_ORDERS', label: 'Read Shopify Orders', description: 'Read bounded order state without returning customer PII in adapter proof.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'HIGH', requiredEnv: ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN'] }),

  cap({ family: 'ECOMMERCE', provider: 'CJ_DROPSHIPPING', method: 'SEARCH_PRODUCTS', label: 'Search CJ Dropshipping Products', description: 'Search the current CJ product catalog.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['CJ_ACCESS_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'CJ_DROPSHIPPING', method: 'READ_PRODUCT', label: 'Read CJ Dropshipping Product', description: 'Read current product and variant facts from CJ.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['CJ_ACCESS_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'CJ_DROPSHIPPING', method: 'READ_INVENTORY', label: 'Read CJ Dropshipping Inventory', description: 'Read current CJ inventory before listing or ordering.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['CJ_ACCESS_TOKEN'] }),

  cap({ family: 'ECOMMERCE', provider: 'PRINTFUL', method: 'READ_CATALOG', label: 'Read Printful Catalog', description: 'Read the current Printful catalog.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['PRINTFUL_ACCESS_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'PRINTFUL', method: 'READ_ORDERS', label: 'Read Printful Orders', description: 'Read bounded Printful order state without customer PII in proof.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'HIGH', requiredEnv: ['PRINTFUL_ACCESS_TOKEN'] }),

  cap({ family: 'ECOMMERCE', provider: 'PRINTIFY', method: 'READ_SHOPS', label: 'Read Printify Shops', description: 'Read isolated Printify shop identifiers and channels.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['PRINTIFY_ACCESS_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'PRINTIFY', method: 'READ_CATALOG', label: 'Read Printify Catalog', description: 'Read the current Printify blueprint catalog.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['PRINTIFY_ACCESS_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'PRINTIFY', method: 'READ_PRODUCTS', label: 'Read Printify Products', description: 'Read products for one explicitly selected Printify shop.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['PRINTIFY_ACCESS_TOKEN'] }),
  cap({ family: 'ECOMMERCE', provider: 'PRINTIFY', method: 'READ_ORDERS', label: 'Read Printify Orders', description: 'Read bounded order state for one explicitly selected Printify shop.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'HIGH', requiredEnv: ['PRINTIFY_ACCESS_TOKEN'] }),

  cap({ family: 'ECOMMERCE', provider: 'SANMAR', method: 'READ_CATALOG', label: 'Read SanMar Catalog', description: 'Stage SanMar catalog integration until customer API access and an approved service profile are configured.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['SANMAR_API_USERNAME', 'SANMAR_API_PASSWORD'] }),
  cap({ family: 'ECOMMERCE', provider: 'SANMAR', method: 'READ_INVENTORY', label: 'Read SanMar Inventory', description: 'Stage real-time SanMar inventory integration pending customer API approval.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['SANMAR_API_USERNAME', 'SANMAR_API_PASSWORD'] }),
  cap({ family: 'ECOMMERCE', provider: 'ALIBABA', method: 'SEARCH_PRODUCTS', label: 'Search Alibaba Products', description: 'Stage Alibaba buyer sourcing until an approved Open Platform app and permissions are configured.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['ALIBABA_APP_KEY', 'ALIBABA_APP_SECRET', 'ALIBABA_ACCESS_TOKEN'] }),

  cap({ family: 'WEBSITE', provider: 'CUSTOM_URL', method: 'UPDATE_SITE', label: 'Update Custom Website', description: 'Send an approved, idempotent website-update package to a registered HTTPS endpoint.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'CRITICAL' }),
  cap({ family: 'WEBSITE', provider: 'CUSTOM_URL', method: 'VERIFY_SITE', label: 'Verify Custom Website', description: 'Verify a registered website endpoint without mutation.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM' }),

  cap({ family: 'DEVOPS', provider: 'GITHUB', method: 'CREATE_REPO', label: 'Create Repository', description: 'Create or initialize a repository.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['GITHUB_ACCESS'] }),
  cap({ family: 'DEVOPS', provider: 'GITHUB', method: 'COMMIT_CODE', label: 'Commit Code', description: 'Commit generated or modified code to a repository.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['GITHUB_ACCESS'] }),
  cap({ family: 'DEVOPS', provider: 'CLOUDFLARE', method: 'DEPLOY_WORKER', label: 'Deploy Cloudflare Worker', description: 'Deploy approved worker or application package.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'CRITICAL', requiredEnv: ['CLOUDFLARE_ACCESS'] }),
  cap({ family: 'DEVOPS', provider: 'VERCEL', method: 'DEPLOY_APP', label: 'Deploy Vercel App', description: 'Deploy approved web app package.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'CRITICAL', requiredEnv: ['VERCEL_ACCESS'] }),

  cap({ family: 'FILES', provider: 'GOOGLE_DRIVE', method: 'READ_FILE', label: 'Read File', description: 'Read connected file context.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['GOOGLE_DRIVE_ACCESS'] }),
  cap({ family: 'DOCUMENTS', provider: 'GOOGLE_DOCS', method: 'CREATE_DOCUMENT', label: 'Create Document', description: 'Create a staged document.', defaultEnabled: true, mode: 'DEFAULT', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'MEDIUM', requiredEnv: ['GOOGLE_DOCS_ACCESS'] }),

  cap({ family: 'ANALYTICS', provider: 'GOOGLE_ANALYTICS', method: 'READ_REPORT', label: 'Read Analytics Report', description: 'Read analytics evidence for performance decisions.', defaultEnabled: true, mode: 'DEFAULT', externalAction: false, approvalRequired: false, authorityRequired: 'OBSERVE', risk: 'MEDIUM', requiredEnv: ['GOOGLE_ANALYTICS_ACCESS'] }),

  cap({ family: 'CUSTOM_API', provider: 'CUSTOM', method: 'CALL_ENDPOINT', label: 'Custom API Endpoint', description: 'Optional long-tail connector endpoint.', defaultEnabled: false, mode: 'OPTIONAL_TOGGLE', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'CRITICAL', requiredEnv: ['CUSTOM_API_ACCESS'] }),
  cap({ family: 'WEBHOOK', provider: 'ZAPIER', method: 'TRIGGER_ZAP', label: 'Trigger Zapier Webhook', description: 'Optional webhook bridge for smaller company tools.', defaultEnabled: false, mode: 'OPTIONAL_TOGGLE', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['ZAPIER_WEBHOOK_ACCESS'] }),
  cap({ family: 'WEBHOOK', provider: 'MAKE', method: 'TRIGGER_SCENARIO', label: 'Trigger Make Scenario', description: 'Optional Make.com automation bridge.', defaultEnabled: false, mode: 'OPTIONAL_TOGGLE', externalAction: true, approvalRequired: true, authorityRequired: 'DEPLOY', risk: 'HIGH', requiredEnv: ['MAKE_WEBHOOK_ACCESS'] }),
  cap({ family: 'MANUAL', provider: 'GENERIC', method: 'PREPARE_MANUAL_ACTION', label: 'Prepare Manual Action', description: 'Prepare instructions for manual-only services such as Instagram DMs or calls.', defaultEnabled: true, mode: 'MANUAL_ONLY', externalAction: false, approvalRequired: true, authorityRequired: 'DRAFT', risk: 'LOW' }),
];

export function listServiceCapabilities(params?: {
  family?: ServiceFamily;
  provider?: ServiceProvider;
  includeOptional?: boolean;
}): ServiceCapability[] {
  return DEFAULT_SERVICE_CAPABILITIES.filter((capability) => {
    if (params?.family && capability.family !== params.family) return false;
    if (params?.provider && capability.provider !== params.provider) return false;
    if (!params?.includeOptional && capability.mode === 'OPTIONAL_TOGGLE') return false;
    return true;
  });
}

export function capabilitiesForObjectiveText(objectiveText: string): ServiceCapability[] {
  const lower = objectiveText.toLowerCase();
  const families = new Set<ServiceFamily>();

  if (/email|gmail|newsletter|campaign|invite|follow/.test(lower)) families.add('EMAIL');
  if (/calendar|meeting|call|schedule|invite/.test(lower)) families.add('CALENDAR');
  if (/contact|person|recipient|phone|email/.test(lower)) families.add('CONTACTS');
  if (/sms|text message|phone/.test(lower)) families.add('SMS');
  if (/customer|crm|lead|merchant|retention|reactivation/.test(lower)) families.add('CRM');
  if (/payment|invoice|checkout|stripe|square|charge/.test(lower)) families.add('PAYMENTS');
  if (/website|site|landing page|link|hook|nav|cta/.test(lower)) families.add('WEBSITE');
  if (/shopify|store|merch|product|collection|catalog|inventory|drop\s*ship|wholesale|supplier|alibaba|sanmar|printful|printify/.test(lower)) families.add('ECOMMERCE');
  if (/file|drive|dropbox|asset|upload/.test(lower)) families.add('FILES');
  if (/document|doc|proposal|contract/.test(lower)) families.add('DOCUMENTS');
  if (/deploy|repo|github|app|code|worker|vercel|cloudflare|netlify/.test(lower)) families.add('DEVOPS');
  if (/analytics|metric|performance|report|traffic/.test(lower)) families.add('ANALYTICS');
  if (/ticket|support|zendesk/.test(lower)) families.add('SUPPORT');
  if (/accounting|quickbooks|bookkeep/.test(lower)) families.add('ACCOUNTING');
  if (/instagram|manual/.test(lower)) families.add('MANUAL');

  return DEFAULT_SERVICE_CAPABILITIES.filter((capability) => capability.defaultEnabled && families.has(capability.family));
}

export function providerReadiness(capability: ServiceCapability, env: Record<string, unknown> = {}): 'READY' | 'CONFIG_REQUIRED' | 'OPTIONAL_DISABLED' | 'MANUAL_ONLY' {
  if (capability.mode === 'OPTIONAL_TOGGLE' && !capability.defaultEnabled) return 'OPTIONAL_DISABLED';
  if (capability.mode === 'MANUAL_ONLY') return 'MANUAL_ONLY';
  const missing = (capability.requiredEnv ?? []).filter((key) => !env[key]);
  return missing.length ? 'CONFIG_REQUIRED' : 'READY';
}
