#!/usr/bin/env tsx
import { initDb } from '../src/storage/db.js';
import { resetProductLicenseToken } from '../src/runtime/product-license.js';

initDb();
const status = resetProductLicenseToken();

console.log(`[reset-license] activationState=${status.activationState}`);
console.log('[reset-license] Device activation cleared and runtime returned to local-safe posture.');
