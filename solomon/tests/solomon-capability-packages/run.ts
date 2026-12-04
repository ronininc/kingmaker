#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { selectCapabilityPackages, SOLOMON_CAPABILITY_PACKAGES } from '../../server/src/runtime/solomon-capability-packages.js';

assert.ok(SOLOMON_CAPABILITY_PACKAGES.every((entry) => entry.orchestrationRole === 'DOMAIN_ADAPTER'));
const selected = selectCapabilityPackages('Research an attack against my merchant storefront, build a security twin, and visualize it spatially');
assert.ok(selected.some((entry) => entry.packageId === 'BUSINESS'));
assert.ok(selected.some((entry) => entry.packageId === 'SECURITY'));
assert.ok(selected.some((entry) => entry.packageId === 'SPATIAL'));
assert.ok(selected.length > 1, 'an objective must compose packages instead of being forced into one route');
assert.equal(SOLOMON_CAPABILITY_PACKAGES.find((entry) => entry.packageId === 'BUSINESS')?.label, 'Solomon Business');
console.log('SOLOMON_CAPABILITY_PACKAGES PASS · business is composable launch package, not platform ontology');
