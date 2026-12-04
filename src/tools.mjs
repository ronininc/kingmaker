// src/tools.mjs — tool wiring for the Box.
//
// A tool is not wired when it merely works standalone: it is wired when it is
// registered with a manifest (name, purpose, parameter schema) AND a dispatch
// path that actually reaches the runtime. Here the manifest is
// tools.manifest.json, this module is the dispatch path, and WIRING.md is the
// wired/not-wired inventory. Every manifest entry marked "wired" is dispatched
// below; the test suite asserts the manifest and this dispatcher agree.

import { readFileSync } from 'node:fs';

export const MANIFEST = JSON.parse(readFileSync(new URL('../tools.manifest.json', import.meta.url), 'utf8'));

const required = (args, fields, tool) => {
  for (const f of fields) if (args?.[f] === undefined) throw new Error(`${tool}: missing required argument "${f}"`);
};

export function createTools(box) {
  const dispatch = {
    register_daemon: (args) => { required(args, ['pipeline', 'daemon', 'background'], 'register_daemon'); return box.registerDaemon(args); },
    summon: (args) => { required(args, ['ref'], 'summon'); return box.summon(args.ref, { by: args.by ?? 'chat', message: args.message ?? null, input: args.input ?? null }); },
    submit_job: (args) => { required(args, ['pipelines'], 'submit_job'); return box.submitJob(args); },
    job_state: (args) => { required(args, ['jobId'], 'job_state'); return box.jobState(args.jobId); },
    evidence_feed: (args) => { required(args, ['jobId'], 'evidence_feed'); return box.evidenceFeed(args.jobId); },
  };
  return {
    manifest: MANIFEST,
    names: () => Object.keys(dispatch),
    async call(name, args = {}) {
      const fn = dispatch[name];
      if (!fn) throw new Error(`unknown tool: ${name}`);
      return fn(args);
    },
  };
}
