/**
 * Industry Labels — industry-neutral CRM vocabulary with optional per-industry overlays.
 *
 * The CRM data model uses neutral primitives (customer, queue entry, group size,
 * item ready, appointment ready). The user-facing LABEL for those primitives is
 * chosen from an industry profile so a restaurant sees "Waitlist / Party Size /
 * Table Ready", a car dealership sees "Service Queue / Vehicle Count / Ready
 * for Pickup", and a generic business sees "Queue / Group Size / Ready".
 *
 * Changing profile never changes the data model — only the display labels and
 * the canned message bodies.
 */
import type { CrmLabelSet, CrmMessageTemplateType, IndustryProfile } from '../../../contracts/types.js';

export const INDUSTRY_PROFILES: IndustryProfile[] = [
  'general',
  'restaurant',
  'automotive',
  'retail',
  'services',
];

/** Re-export under the historical module-local name so existing imports keep working. */
export type IndustryLabelSet = CrmLabelSet;

const GENERAL: IndustryLabelSet = {
  profileLabel:      'General Business',
  customerTerm:      'Customer',
  queueTerm:         'Queue',
  queuePluralTerm:   'Active Queue',
  groupSizeTerm:     'Group Size',
  groupSizeHint:     'Number of people or items in this request (set to 1 if unused).',
  statusWaiting:     'Waiting',
  statusReady:       'Ready',
  statusCompleted:   'Completed',
  statusCancelled:   'Cancelled',
  completeAction:    'Mark Completed',
  addToQueueAction:  'Add To Queue',
  templateLabels: {
    WELCOME:           'Welcome',
    ITEM_READY:        'Ready For Pickup',
    APPOINTMENT_READY: 'Appointment Ready',
    FOLLOW_UP:         'Follow Up',
    REVIEW_REQUEST:    'Review Request',
  },
  setupCategories: [
    'Products Or Catalog',
    'Pricing Sheets',
    'Storefront Or Location Photos',
    'Brand Or Logo Assets',
  ],
};

const RESTAURANT: IndustryLabelSet = {
  profileLabel:      'Restaurant',
  customerTerm:      'Guest',
  queueTerm:         'Waitlist',
  queuePluralTerm:   'Active Waitlist',
  groupSizeTerm:     'Party Size',
  groupSizeHint:     'How many guests are in the party.',
  statusWaiting:     'Waiting',
  statusReady:       'Table Ready',
  statusCompleted:   'Seated',
  statusCancelled:   'Cancelled',
  completeAction:    'Mark Seated',
  addToQueueAction:  'Add To Waitlist',
  templateLabels: {
    WELCOME:           'Welcome',
    ITEM_READY:        'Menu Delivery',
    APPOINTMENT_READY: 'Table Ready',
    FOLLOW_UP:         'Follow Up',
    REVIEW_REQUEST:    'Review Request',
  },
  setupCategories: [
    'Menus Or Catalogs',
    'Menu Boards Or Signage',
    'Price Boards',
    'Storefront Photos',
  ],
};

const AUTOMOTIVE: IndustryLabelSet = {
  profileLabel:      'Car Dealership Or Auto Service',
  customerTerm:      'Customer',
  queueTerm:         'Service Queue',
  queuePluralTerm:   'Active Appointments',
  groupSizeTerm:     'Vehicle Count',
  groupSizeHint:     'Number of vehicles involved in this visit.',
  statusWaiting:     'Waiting',
  statusReady:       'Ready For Pickup',
  statusCompleted:   'Delivered',
  statusCancelled:   'Cancelled',
  completeAction:    'Mark Delivered',
  addToQueueAction:  'Add To Service Queue',
  templateLabels: {
    WELCOME:           'Welcome',
    ITEM_READY:        'Vehicle Ready',
    APPOINTMENT_READY: 'Service Appointment Ready',
    FOLLOW_UP:         'Follow Up',
    REVIEW_REQUEST:    'Review Request',
  },
  setupCategories: [
    'Vehicle Inventory List',
    'Vehicle Photos',
    'Service Price Sheets',
    'Showroom Or Lot Photos',
  ],
};

const RETAIL: IndustryLabelSet = {
  profileLabel:      'Retail',
  customerTerm:      'Customer',
  queueTerm:         'Order Queue',
  queuePluralTerm:   'Open Orders',
  groupSizeTerm:     'Item Count',
  groupSizeHint:     'Number of items in this order.',
  statusWaiting:     'In Progress',
  statusReady:       'Ready For Pickup',
  statusCompleted:   'Picked Up',
  statusCancelled:   'Cancelled',
  completeAction:    'Mark Picked Up',
  addToQueueAction:  'Add To Order Queue',
  templateLabels: {
    WELCOME:           'Welcome',
    ITEM_READY:        'Order Ready For Pickup',
    APPOINTMENT_READY: 'Appointment Ready',
    FOLLOW_UP:         'Follow Up',
    REVIEW_REQUEST:    'Review Request',
  },
  setupCategories: [
    'Product Catalog',
    'Store Signage',
    'Price Tags Or Price Sheets',
    'Storefront Photos',
  ],
};

const SERVICES: IndustryLabelSet = {
  profileLabel:      'Professional Services',
  customerTerm:      'Client',
  queueTerm:         'Case Queue',
  queuePluralTerm:   'Active Cases',
  groupSizeTerm:     'Case Units',
  groupSizeHint:     'Number of units, stakeholders, or line items in this case.',
  statusWaiting:     'Open',
  statusReady:       'Ready For Review',
  statusCompleted:   'Closed',
  statusCancelled:   'Cancelled',
  completeAction:    'Close Case',
  addToQueueAction:  'Open Case',
  templateLabels: {
    WELCOME:           'Welcome',
    ITEM_READY:        'Deliverable Ready',
    APPOINTMENT_READY: 'Appointment Ready',
    FOLLOW_UP:         'Follow Up',
    REVIEW_REQUEST:    'Review Request',
  },
  setupCategories: [
    'Service Catalog',
    'Engagement Documents',
    'Brand Or Logo Assets',
    'Case Study Photos',
  ],
};

const LABELS: Record<IndustryProfile, IndustryLabelSet> = {
  general:    GENERAL,
  restaurant: RESTAURANT,
  automotive: AUTOMOTIVE,
  retail:     RETAIL,
  services:   SERVICES,
};

export function normalizeIndustryProfile(value: unknown): IndustryProfile {
  if (typeof value !== 'string') return 'general';
  const lower = value.trim().toLowerCase();
  if ((INDUSTRY_PROFILES as string[]).includes(lower)) return lower as IndustryProfile;
  // Best-effort inference from free-text industry field.
  if (/restaurant|food|dining|cafe|coffee|bakery/.test(lower))                 return 'restaurant';
  if (/auto|car|dealer|vehicle|mechanic|service\s+shop/.test(lower))           return 'automotive';
  if (/retail|store|shop|boutique|e[-\s]?commerce/.test(lower))                return 'retail';
  if (/consult|services?|agency|law|legal|accounting|advisory/.test(lower))    return 'services';
  return 'general';
}

export function getIndustryLabels(profile: IndustryProfile): IndustryLabelSet {
  return LABELS[profile] ?? GENERAL;
}

export function buildLocalizedMessageBody(
  templateType: CrmMessageTemplateType,
  customerName: string,
  profile: IndustryProfile,
): string {
  const labels = getIndustryLabels(profile);
  const label  = labels.templateLabels[templateType];

  switch (templateType) {
    case 'WELCOME':
      return `Welcome, ${customerName}. Solomon CRM has your contact ready for governed follow-up.`;
    case 'ITEM_READY':
      if (profile === 'restaurant')  return `Hi ${customerName}, your menu is ready. Reply if you want today’s highlights or availability.`;
      if (profile === 'automotive')  return `Hi ${customerName}, your vehicle is ready for pickup.`;
      if (profile === 'retail')      return `Hi ${customerName}, your order is ready for pickup.`;
      if (profile === 'services')    return `Hi ${customerName}, your deliverable is ready for review.`;
      return `Hi ${customerName}, your order is ready for pickup.`;
    case 'APPOINTMENT_READY':
      if (profile === 'restaurant')  return `${customerName}, your table is ready now. Please check in with the host when you arrive.`;
      if (profile === 'automotive')  return `${customerName}, your service appointment is ready now.`;
      if (profile === 'services')    return `${customerName}, your appointment is ready now.`;
      return `${customerName}, your appointment is ready now.`;
    case 'FOLLOW_UP':
      if (profile === 'restaurant')  return `Hi ${customerName}, thanks for visiting. We can help with your next reservation whenever you are ready.`;
      if (profile === 'automotive')  return `Hi ${customerName}, thanks for visiting. We can help with your next service whenever you are ready.`;
      if (profile === 'services')    return `Hi ${customerName}, thanks for your engagement. Let us know when you want to reopen the case.`;
      return `Hi ${customerName}, thanks for your business. We can help with your next request whenever you are ready.`;
    case 'REVIEW_REQUEST':
      return `Hi ${customerName}, if your experience went well, a quick review would help us a lot. Thank you.`;
    default:
      void label; // reserved for future template types
      return `Hi ${customerName}, Solomon CRM has a follow-up ready for you.`;
  }
}

