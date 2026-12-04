// Inventory facts only. Collect synchronous dependency reads without starting an engine.
import * as fs from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ArtifactRead { path: string; children: boolean }
const collectors: Array<Map<string, ArtifactRead>> = [];
export function collectingArtifactReads(): boolean { return collectors.length > 0; }

export function recordArtifactRead(path: fs.PathLike | number, children = false): void {
  if (!collectors.length || typeof path === 'number') return;
  const key = resolve(path instanceof URL ? fileURLToPath(path) : String(path));
  for (const reads of collectors) reads.set(key, { path: key, children: children || reads.get(key)?.children === true });
}

export function collectArtifactReads<T>(build: () => T): { value: T; reads: ArtifactRead[] } {
  const reads = new Map<string, ArtifactRead>();
  collectors.push(reads);
  try { return { value: build(), reads: [...reads.values()] }; }
  finally { collectors.pop(); }
}

function traced<F extends (...args: any[]) => any>(fn: F, children = false): F {
  return ((...args: any[]) => { recordArtifactRead(args[0], children); return fn(...args); }) as F;
}
export const existsSync = traced(fs.existsSync);
export const statSync = traced(fs.statSync);
export const readdirSync = traced(fs.readdirSync, true);
export const readFileSync = traced(fs.readFileSync);
export const openSync = traced(fs.openSync);
export const realpathSync = traced(fs.realpathSync);
