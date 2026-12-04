// Proof of the plain-language status line: what Solomon SAYS when asked how it's doing —
// "all connectors on except X; all engines working except Y" — five-year-old level, no
// jargon, no technical diagnostic read aloud.
import { createResultsHarness } from '../meta-governance/setup.js';
import { plainSystemStatusLine, isSystemStatusQuestion, joinPlain } from '../../server/src/runtime/plain-system-status.js';

const h = createResultsHarness('PLAIN SYSTEM STATUS');
h.start();
const eq = (a: string, b: string) => a === b;

// PS-01 everything good → one warm line
h.check('PS-01 all on → "Everything\'s good…"',
  eq(plainSystemStatusLine([{ name: 'Clover', on: true }, { name: 'Shopify', on: true }], [{ name: 'menu read', firing: true }]),
     "Everything's good. All your connectors are on and all the engines are working."), plainSystemStatusLine([{ name: 'Clover', on: true }], [{ name: 'menu read', firing: true }]));

// PS-02 one connector off is named plainly
h.check('PS-02 names the connector that\'s off',
  /connectors are all on except Shopify\./.test(plainSystemStatusLine([{ name: 'Clover', on: true }, { name: 'Shopify', on: false }], [{ name: 'menu read', firing: true }])),
  plainSystemStatusLine([{ name: 'Clover', on: true }, { name: 'Shopify', on: false }], [{ name: 'menu read', firing: true }]));

// PS-03 a barred engine is "turned off on purpose"
h.check('PS-03 barred engine reads as turned off on purpose',
  /working except menu write, which is turned off on purpose\./.test(plainSystemStatusLine([{ name: 'Clover', on: true }], [{ name: 'menu read', firing: true }, { name: 'menu write', firing: false, barred: true }])),
  plainSystemStatusLine([{ name: 'Clover', on: true }], [{ name: 'menu read', firing: true }, { name: 'menu write', firing: false, barred: true }]));

// PS-04 a non-barred broken engine reads as "isn't working right now"
h.check('PS-04 broken (not barred) engine reads plainly',
  /isn't working right now\./.test(plainSystemStatusLine([{ name: 'Clover', on: true }], [{ name: 'payments', firing: false, barred: false }])), '');

// PS-05 multiple off items are joined naturally
h.check('PS-05 joins two off connectors with "and"',
  /except Shopify and Alibaba\./.test(plainSystemStatusLine([{ name: 'Clover', on: true }, { name: 'Shopify', on: false }, { name: 'Alibaba', on: false }], [])),
  plainSystemStatusLine([{ name: 'Shopify', on: false }, { name: 'Alibaba', on: false }], []));

// PS-06 no jargon leaks (no state enums / capability ids / status codes)
const line = plainSystemStatusLine([{ name: 'Clover', on: true }, { name: 'Shopify', on: false }], [{ name: 'menu write', firing: false, barred: true }]);
h.check('PS-06 no technical jargon in the spoken line',
  !/BLOCKED|VERIFIED|READY_TO_CONNECT|UNAVAILABLE|CONFIG_REQUIRED|\bstatus\b|\bstate\b|_/.test(line), line);

// PS-07 empty system is honest
h.check('PS-07 no connectors yet is stated plainly', /No connectors are set up yet\./.test(plainSystemStatusLine([], [])), '');

// PS-08 joinPlain oxford list
h.check('PS-08 joinPlain 3 items uses oxford comma', eq(joinPlain(['a', 'b', 'c']), 'a, b, and c') && eq(joinPlain(['a', 'b']), 'a and b') && eq(joinPlain(['a']), 'a'), '');

// PS-09 status-question detector fires on natural phrasings, not on unrelated talk
const yes = ['status', "what's working", 'are you okay', 'is anything down', 'how are you', 'what is turned off', 'all good?'];
const no = ['log into shopify', 'what is our revenue today', 'render a commercial'];
h.check('PS-09 detects status questions, ignores commands',
  yes.every((t) => isSystemStatusQuestion(t)) && no.every((t) => !isSystemStatusQuestion(t)),
  `yes=${yes.filter(isSystemStatusQuestion).length}/${yes.length} no=${no.filter((t)=>!isSystemStatusQuestion(t)).length}/${no.length}`);

h.finish();
process.exit(0);
