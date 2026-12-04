#!/usr/bin/env node
// safebox.mjs — W2 safe-box MD intake (Kingmaker Consolidated Build, W2).
//
// Doctrine (SPEC W2): cloud brains hand Kingmaker MDs written from their
// mental model. Kingmaker reads an MD ONLY inside this armor-wrapped safe
// box — a sealed, sandboxed intake where the document is UNTRUSTED until
// inspected. After intake, Kingmaker executes with its OWN weights; the
// cloud never executes and never touches the machine. This module is the
// intake boundary only; the executor is out of scope.
//
// HARD BOUNDARY (in code, not convention):
//   - Raw bytes enter ONLY through submitMd(), which copies them into the
//     quarantine chamber (0700 dir, 0600 files) under a generated id.
//   - The raw text is read ONLY inside this module and passed ONLY to
//     inspect.mjs. No exported function returns raw text.
//   - The method library and task packages receive ONLY the sanitized
//     copy produced by the inspection battery, plus the verdict record.
//   - On refuse, the quarantine raw is destroyed and only the verdict
//     record (findings, hashes — never the raw text) is kept, in the
//     append-only ledger. On admit, the quarantine raw is destroyed too:
//     inside the estate, the document exists only as its sanitized form.
//
// Mirrors armor discipline: quarantine chamber + inspect-then-admit +
// canonical verdict records + hash-chained append-only testimony ledger
// (scripture-armor-v2 scan.mjs / airlock.mjs). Zero external deps.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { inspectDocument, canonicalRecord, recordDigest } from './inspect.mjs';

export class SafeBox {
  #root; #quarantine; #library; #tasks; #reports; #ledgerPath;

  constructor(root) {
    this.#root = path.resolve(root);
    this.#quarantine = path.join(this.#root, 'quarantine');
    this.#library = path.join(this.#root, 'library');
    this.#tasks = path.join(this.#root, 'tasks');
    this.#reports = path.join(this.#root, 'reports');
    this.#ledgerPath = path.join(this.#root, 'ledger.jsonl');
    for (const d of [this.#quarantine, this.#library, this.#tasks, this.#reports]) {
      fs.mkdirSync(d, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(d, 0o700); } catch {}
    }
    if (!fs.existsSync(this.#ledgerPath)) fs.writeFileSync(this.#ledgerPath, '', { mode: 0o600 });
  }

  get paths() { return { root: this.#root, quarantine: this.#quarantine, library: this.#library, tasks: this.#tasks, reports: this.#reports, ledger: this.#ledgerPath }; }

  // ---- submit_md: the ONLY way in. Copies source bytes into quarantine.
  // Returns an intake id + the raw sha256. Never returns content.
  submitMd(sourcePath, { declaredName } = {}) {
    const src = path.resolve(sourcePath);
    const buf = fs.readFileSync(src); // read at the boundary, once
    const id = crypto.randomUUID();
    const qPath = path.join(this.#quarantine, `${id}.md`);
    fs.writeFileSync(qPath, buf, { mode: 0o600 });
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    this.#ledger('submitted', { intake_id: id, sha256, bytes: buf.length, declared_name: declaredName || path.basename(src) });
    return { intake_id: id, sha256, bytes: buf.length };
  }

  // ---- inspect: run the battery INSIDE the box over the quarantined raw.
  // Stores the verdict record; keeps the sanitized copy sealed in the
  // chamber (0600, .sanitized sibling) for a possible admit. Raw stays
  // quarantined until admit/refuse disposes of it.
  inspect(intakeId) {
    const { record, sanitizedText } = this.#inspectRaw(intakeId);
    fs.writeFileSync(path.join(this.#reports, `${intakeId}.json`), canonicalRecord(record) + '\n', { mode: 0o600 });
    if (sanitizedText != null) {
      fs.writeFileSync(path.join(this.#quarantine, `${intakeId}.sanitized`), sanitizedText, { mode: 0o600 });
    }
    this.#ledger('inspected', { intake_id: intakeId, sha256: record.target_sha256, verdict: record.verdict, record_digest: recordDigest(record) });
    return structuredClone(record);
  }

  inspectReport(intakeId) {
    const p = path.join(this.#reports, `${intakeId}.json`);
    if (!fs.existsSync(p)) throw new Error(`no inspect report for intake ${intakeId} — inspect it first`);
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  }

  // ---- admit: the disposition. Refused documents NEVER cross: quarantine
  // raw is destroyed, nothing lands in the library. Admitted method MDs
  // land in the library (sanitized copy only) with a provenance sidecar;
  // admitted briefs produce a sealed task package. This call re-inspects
  // from the quarantined raw rather than trusting a prior in-memory
  // verdict (inspect-then-admit, at the gate, every time).
  admit(intakeId) {
    const { record, sanitizedText } = this.#inspectRaw(intakeId);
    const ts = new Date().toISOString();
    if (record.verdict === 'refuse') {
      this.#destroyQuarantine(intakeId);
      this.#ledger('refused', { intake_id: intakeId, sha256: record.target_sha256, verdict: record.verdict, reasons: record.refuse_reasons });
      return { admitted: false, verdict: record.verdict, reasons: record.refuse_reasons, record };
    }
    const prov = {
      intake_id: intakeId,
      sha256_raw: record.target_sha256,
      sha256_admitted: crypto.createHash('sha256').update(sanitizedText, 'utf8').digest('hex'),
      declared: record.provenance_declared,
      verdict: record.verdict,
      redactions: record.redactions,
      admitted_at: ts,
      record_digest: recordDigest(record),
    };
    let landed;
    if (record.kind === 'method') {
      const name = record.provenance_declared.name;
      const dest = path.join(this.#library, `${name}.md`);
      fs.writeFileSync(dest, sanitizedText, { mode: 0o600 });
      fs.writeFileSync(path.join(this.#library, `${name}.provenance.json`), JSON.stringify(prov, null, 2) + '\n', { mode: 0o600 });
      landed = { kind: 'method', library_path: dest, name };
    } else {
      const pkg = {
        format: 'kingmaker-task-package/1',
        ...prov,
        note: 'Sealed task package for LOCAL execution by Kingmaker weights only. The authoring cloud brain never executes. Executor is out of scope for W2; this package is the deliverable boundary.',
        task_md_sanitized: sanitizedText,
      };
      const dest = path.join(this.#tasks, `${intakeId}.task.json`);
      fs.writeFileSync(dest, JSON.stringify(pkg, null, 2) + '\n', { mode: 0o600 });
      landed = { kind: 'brief', task_package_path: dest };
    }
    this.#destroyQuarantine(intakeId);
    this.#ledger('admitted', { intake_id: intakeId, sha256: record.target_sha256, verdict: record.verdict, ...landed });
    return { admitted: true, verdict: record.verdict, redactions: record.redactions, ...landed, provenance: prov };
  }

  // ---- library_list: names + provenance only. Never returns raw intake.
  libraryList() {
    const out = [];
    for (const f of fs.readdirSync(this.#library).filter((x) => x.endsWith('.md')).sort()) {
      const provPath = path.join(this.#library, f.replace(/\.md$/, '.provenance.json'));
      out.push({ name: f.replace(/\.md$/, ''), file: f, provenance: fs.existsSync(provPath) ? JSON.parse(fs.readFileSync(provPath, 'utf8')) : null });
    }
    return out;
  }

  // Internals — the chamber. #inspectRaw is the single code path that
  // reads quarantined raw text, and its raw string is a local that dies
  // with the call; only the record + sanitized copy escape.
  #inspectRaw(intakeId) {
    if (!/^[0-9a-f-]{36}$/.test(intakeId)) throw new Error(`bad intake id ${JSON.stringify(intakeId)}`);
    const qPath = path.join(this.#quarantine, `${intakeId}.md`);
    if (!fs.existsSync(qPath)) throw new Error(`intake ${intakeId} not in quarantine (already disposed or never submitted)`);
    const buf = fs.readFileSync(qPath);
    return inspectDocument(buf, { declaredName: `${intakeId}.md` });
  }

  #destroyQuarantine(intakeId) {
    for (const suffix of ['.md', '.sanitized']) {
      try { fs.rmSync(path.join(this.#quarantine, `${intakeId}${suffix}`), { force: true }); } catch {}
    }
  }

  // Append-only, hash-chained testimony ledger (each line binds the
  // previous line's hash — tampering breaks the chain, armor-style).
  #ledger(event, data) {
    let prev = 'GENESIS';
    try {
      const lines = fs.readFileSync(this.#ledgerPath, 'utf8').split('\n').filter((l) => l.trim());
      if (lines.length) prev = JSON.parse(lines[lines.length - 1]).chain;
    } catch {}
    const entry = { ts: new Date().toISOString(), event, ...data, prev };
    entry.chain = crypto.createHash('sha256').update(prev + JSON.stringify({ ...entry, chain: undefined }), 'utf8').digest('hex');
    const fd = fs.openSync(this.#ledgerPath, 'a', 0o600);
    try { fs.writeSync(fd, JSON.stringify(entry) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    return entry;
  }
}
