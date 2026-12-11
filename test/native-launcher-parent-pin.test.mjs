import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
test('both native trust entry points require exact signed Launcher identity for each admitted leaf', () => {
  const requirements = ['../app/InstallIdentity.swift','../app/Kingmaker.swift'].map(f =>
    readFileSync(new URL(f, import.meta.url),'utf8').match(/#"(identifier "org\.ronininc\.launcher"[^\n]+)"#/)[1]);
  const old='7C46AC00FB169434B0C74C10AFBA16D43FFC4716', current='07A52A677FE1ACC9B6687219F2CEDD67BE3B14A8';
  assert.equal(requirements[0], requirements[1]);
  assert.equal(requirements[0], `identifier "org.ronininc.launcher" and anchor apple generic and certificate leaf[subject.OU] = "W9DZM3W6QC" and (certificate leaf = H"${old}" or certificate leaf = H"${current}")`);
});
