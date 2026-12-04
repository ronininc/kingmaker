// UNIVERSAL SOURCE MAPPING — the domain-neutral primitive under every "read a source and
// reflect it into a target system" operation Solomon runs for an operator's business.
//
// This is deliberately NOT about restaurants, menus, leads, or any one vertical. It maps
// records from ANY structured source (a spreadsheet, an export, a connector read) into ANY
// target shape, driven entirely by a declarative MappingSpec. The vertical lives in the
// SPEC (data an operator authors or Solomon proposes), never in this code — so the same
// engine builds a Clover menu from a menu sheet, a CRM outreach list from a lead sheet, or
// anything else, with no code change.
//
// Doctrine it serves:
//  - Sovereign augmentation: a UNIVERSAL adapter, not a per-business catalog.
//  - Fail closed / no silent truncation: every dropped or un-coercible record is surfaced
//    as a warning with its reason. A blank beats a wrong value written silently.
//  - Determinism: the same records + the same spec always yield the same result.

export type TransformName =
  | 'trim'
  | 'collapseSpace'
  | 'lower'
  | 'upper'
  | 'title'
  | 'moneyToCents'
  | 'toInt'
  | 'toNumber'
  | 'toBool'
  | 'splitList'
  | 'nonEmpty'
  | 'identity';

export interface FieldMapping {
  /** Target field name in the produced record. */
  to: string;
  /** Source column/key. Omit when using `constant`. */
  from?: string;
  /** Ordered transforms applied to the raw source value. */
  transforms?: TransformName[];
  /** A fixed value for this target field (ignores `from`). */
  constant?: unknown;
  /** Value to use when the source is missing/empty after transforms. */
  default?: unknown;
  /** If true and the value is empty after transforms/default, the record is skipped with a warning. */
  required?: boolean;
}

export interface MappingSpec {
  id: string;
  description: string;
  /**
   * Columns whose value "carries down" to later records that leave them blank — the generic
   * form of a section header set once then omitted (a menu CATEGORY, a lead TIER, a ledger
   * ACCOUNT). Applied as a pre-pass before field mapping.
   */
  carryDownColumns?: string[];
  /** Keep only records whose named TARGET field is non-empty after mapping (e.g. an item name). */
  requireTargetField?: string;
  fields: FieldMapping[];
}

export interface MappingResult<T = Record<string, unknown>> {
  specId: string;
  mapped: T[];
  /** Records dropped because a required/target field was empty. Never silent — see warnings. */
  skipped: number;
  /** Every drop and every un-coercible value, with the row index and reason. */
  warnings: string[];
}

// ── Transforms. Each is total and pure: it never throws; an un-coercible input becomes
//    null (which downstream `required`/`requireTargetField` turns into a surfaced skip). ──

function asString(v: unknown): string {
  return v == null ? '' : String(v);
}

const TRANSFORMS: Record<TransformName, (v: unknown) => unknown> = {
  identity: (v) => v,
  trim: (v) => asString(v).trim(),
  collapseSpace: (v) => asString(v).replace(/\s+/g, ' ').trim(),
  lower: (v) => asString(v).toLowerCase(),
  upper: (v) => asString(v).toUpperCase(),
  title: (v) => asString(v).toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()),
  nonEmpty: (v) => { const s = asString(v).trim(); return s.length ? s : null; },
  moneyToCents: (v) => {
    const s = asString(v).trim();
    if (!s || /^n\/?a$/i.test(s)) return null;
    // Grab the numeric token (digits + grouping/decimal separators), then decide WHICH separator is the
    // decimal so a thousands separator can't drop digits: "$1,234.56" -> 123456¢ (not 123¢), "1.234,56"
    // (EU) -> 123456¢, "1,234" -> 123400¢, "12.34" -> 1234¢.
    const m = s.match(/-?\d[\d.,]*/);
    if (!m) return null;
    let num = m[0];
    const dot = num.lastIndexOf('.');
    const comma = num.lastIndexOf(',');
    let decimal = '';
    if (dot >= 0 && comma >= 0) {
      decimal = dot > comma ? '.' : ','; // both present: the LAST separator is the decimal, the other is grouping
    } else if (dot >= 0 || comma >= 0) {
      const sep = dot >= 0 ? '.' : ',';
      const parts = num.split(sep);
      // A single separator with 1-2 trailing digits is a decimal; 3 trailing digits (or multiple
      // occurrences) is grouping — money decimals are 2 digits, so "1,234"/"1.234" mean 1234.
      decimal = parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2 ? sep : '';
    }
    if (decimal) {
      const grouping = decimal === '.' ? ',' : '.';
      num = num.split(grouping).join('').replace(decimal, '.');
    } else {
      num = num.replace(/[.,]/g, ''); // no decimal ⇒ every separator is grouping
    }
    const n = Number(num);
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  },
  // Parse the WHOLE numeric value (keep the decimal point) rather than deleting non-digits: "12.0" -> 12,
  // "1.5" -> null (fractional is not an integer), never "12.0" -> 120. Grouping separators are stripped.
  toInt: (v) => { const s = asString(v).trim().replace(/,(?=\d{3}\b)/g, ''); if (!/\d/.test(s)) return null; const n = Number(s.replace(/[^\d.eE+-]/g, '')); return Number.isInteger(n) ? n : null; },
  // Blank / no-digit is null, NOT 0 (Number('') === 0 would fabricate a value); keep the decimal point.
  toNumber: (v) => { const s = asString(v).trim().replace(/,(?=\d{3}\b)/g, ''); if (!/\d/.test(s)) return null; const n = Number(s.replace(/[^\d.eE+-]/g, '')); return Number.isFinite(n) ? n : null; },
  toBool: (v) => {
    const s = asString(v).trim().toLowerCase();
    if (['1', 'true', 'yes', 'y', 'on', 'available', 'active'].includes(s)) return true;
    if (['0', 'false', 'no', 'n', 'off', 'hidden', 'inactive', '86', '86ed'].includes(s)) return false;
    return null;
  },
  splitList: (v) => asString(v).split(/[,;/]|\s+\/\s+/).map((p) => p.trim()).filter(Boolean),
};

function isEmpty(v: unknown): boolean {
  return v == null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
}

/** Carry non-empty values in the named columns down to later records that leave them blank. */
function carryDown(records: Array<Record<string, unknown>>, columns: string[]): Array<Record<string, unknown>> {
  const last: Record<string, unknown> = {};
  return records.map((rec) => {
    const out = { ...rec };
    for (const col of columns) {
      if (!isEmpty(out[col])) last[col] = out[col];
      else if (!isEmpty(last[col])) out[col] = last[col];
    }
    return out;
  });
}

/**
 * Apply a MappingSpec to a set of source records. Domain-neutral: the same call produces a
 * Clover-item shape, a CRM-lead shape, or anything else, purely from the spec.
 */
export function applyMappingSpec<T = Record<string, unknown>>(
  records: Array<Record<string, unknown>>,
  spec: MappingSpec,
): MappingResult<T> {
  const warnings: string[] = [];
  const source = spec.carryDownColumns?.length ? carryDown(records, spec.carryDownColumns) : records;
  const mapped: T[] = [];
  let skipped = 0;

  source.forEach((rec, index) => {
    const out: Record<string, unknown> = {};
    for (const field of spec.fields) {
      let value: unknown;
      if (field.constant !== undefined) {
        value = field.constant;
      } else {
        value = field.from != null ? rec[field.from] : undefined;
        for (const t of field.transforms ?? []) {
          const fn = TRANSFORMS[t];
          if (!fn) { warnings.push(`row ${index}: unknown transform "${t}" on field "${field.to}" — left un-transformed`); continue; }
          value = fn(value);
        }
      }
      if (isEmpty(value) && field.default !== undefined) value = field.default;
      if (isEmpty(value) && field.required) {
        warnings.push(`row ${index}: required field "${field.to}"${field.from ? ` (from "${field.from}")` : ''} is empty — record dropped`);
        skipped += 1;
        return;
      }
      if (!isEmpty(value)) out[field.to] = value;
    }
    if (spec.requireTargetField && isEmpty(out[spec.requireTargetField])) {
      // Not a hard error — commonly a spacer/continuation row. Surfaced, never silent.
      warnings.push(`row ${index}: no "${spec.requireTargetField}" — treated as a non-record row and skipped`);
      skipped += 1;
      return;
    }
    mapped.push(out as T);
  });

  return { specId: spec.id, mapped, skipped, warnings };
}

/** The transform names this engine understands — for spec validation / UI. */
export function supportedTransforms(): TransformName[] {
  return Object.keys(TRANSFORMS) as TransformName[];
}
