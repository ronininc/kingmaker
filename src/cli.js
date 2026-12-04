#!/usr/bin/env node
// W4 CLI: build-index | invoke "<plain request>" | plan "<request>" [inputsJSON]
//         classify "<owner utterance>" | route "<owner utterance>"
//         approve "<approval utterance>" --job <parkedJobId> --category <parkCategory> --home <churnHome>
'use strict';
const { build } = require('./build-index');
const { map } = require('./mapper');
const { plan } = require('./plan');
const { classifyIntent } = require('./intent');
const { invoke } = require('./invoke');
const { dropIntentApproval } = require('./approval');

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'build-index') {
  console.log(JSON.stringify(build(), null, 1));
} else if (cmd === 'invoke') {
  console.log(JSON.stringify(map(rest.join(' ')), null, 1));
} else if (cmd === 'plan') {
  const inputs = rest.length > 1 && rest[rest.length - 1].startsWith('{')
    ? JSON.parse(rest.pop()) : {};
  console.log(JSON.stringify(plan(map(rest.join(' ')), inputs), null, 1));
} else if (cmd === 'classify') {
  console.log(JSON.stringify(classifyIntent(rest.join(' ')), null, 1));
} else if (cmd === 'route') {
  console.log(JSON.stringify(invoke(rest.join(' ')), null, 1));
} else if (cmd === 'approve') {
  const opt = {};
  const words = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--job') opt.job = rest[++i];
    else if (rest[i] === '--category') opt.category = rest[++i];
    else if (rest[i] === '--home') opt.home = rest[++i];
    else words.push(rest[i]);
  }
  if (!opt.job || !opt.home) {
    console.error('usage: cli.js approve "<approval utterance>" --job <parkedJobId> --category <parkCategory> --home <churnHome>');
    process.exit(2);
  }
  const cls = classifyIntent(words.join(' '));
  const out = dropIntentApproval(opt.home, cls, { job: opt.job, category: opt.category || 'ambiguous' });
  console.log(JSON.stringify(out, null, 1));
} else {
  console.error('usage: cli.js build-index | invoke "<request>" | plan "<request>" [inputsJSON] | classify "<utterance>" | route "<utterance>" | approve "<utterance>" --job <id> --category <cat> --home <dir>');
  process.exit(2);
}
