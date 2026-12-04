#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { normalizeMobileListLimit } from '../../server/src/mobile-backend/list-limit.js';

assert.equal(normalizeMobileListLimit(Number.NaN), 25);
assert.equal(normalizeMobileListLimit(Number.POSITIVE_INFINITY), 25);
assert.equal(normalizeMobileListLimit(0), 1);
assert.equal(normalizeMobileListLimit(12.9), 12);
assert.equal(normalizeMobileListLimit(999), 200);

console.log('mobile store limit validation passed');
