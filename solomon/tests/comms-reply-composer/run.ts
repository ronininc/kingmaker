// Proof of the deterministic reply composer: dictated points → a properly-formatted reply
// (greeting, prose, sign-off, Re: subject). Fail-closed on nothing-to-say / no-recipient.
import { createResultsHarness } from '../meta-governance/setup.js';
import { composeReply, replySubject } from '../../server/src/runtime/comms-reply-composer.js';

const h = createResultsHarness('COMMS REPLY COMPOSER');
h.start();
const threw = (fn: () => unknown, needle: string) => { try { fn(); return false; } catch (e) { return new RegExp(needle).test(String(e)); } };

const r = composeReply(
  { toEmail: 'maria@lacarreta.com', toName: 'Maria Lopez', subject: 'Invoice question' },
  { points: ['the invoice is paid', 'the menu update ships friday'], tone: 'warm', signOffName: 'Yordan' },
);
h.check('CRC-01 warm reply: greeting, capitalized/punctuated points, sign-off',
  r.body.startsWith('Hi Maria,') && r.body.includes('The invoice is paid.') && r.body.includes('The menu update ships friday.') && r.body.trimEnd().endsWith('Thanks,\nYordan'), JSON.stringify(r.body));
h.check('CRC-02 subject becomes Re: and stays addressed to the sender', r.subject === 'Re: Invoice question' && r.to === 'maria@lacarreta.com' && r.inReplyTo === undefined, `${r.subject} / ${r.to}`);

h.check('CRC-03 replySubject collapses stacked Re: and handles empty', replySubject('Re: Re:  Order 12') === 'Re: Order 12' && replySubject('') === '' && replySubject('Order 5') === 'Re: Order 5', '');

h.check('CRC-04 nothing to say → fail-closed', threw(() => composeReply({ toEmail: 'x@y.com' }, { points: ['   ', ''] }), 'NO_POINTS'), '');
h.check('CRC-05 no recipient → fail-closed', threw(() => composeReply({ toEmail: '' }, { points: ['hi'] }), 'NO_RECIPIENT'), '');

const formal = composeReply({ toEmail: 'a@b.com', toName: 'Wei Chen', subject: 'Terms' }, { points: ['we accept the terms'], tone: 'formal', signOffName: 'Y' });
h.check('CRC-06 formal tone → Dear/Regards', formal.body.startsWith('Dear Wei,') && formal.body.includes('Regards,\nY'), JSON.stringify(formal.body));

const noName = composeReply({ toEmail: 'a@b.com', subject: 'Hi' }, { points: ['thanks for reaching out'], tone: 'neutral', signOffName: 'Y' });
h.check('CRC-07 no recipient name → "Hello,"', noName.body.startsWith('Hello,') && noName.body.includes('Best,\nY'), JSON.stringify(noName.body));

const brief = composeReply({ toEmail: 'a@b.com', toName: 'Sam', subject: 'x' }, { points: ['on my way', 'ten minutes'], tone: 'brief', signOffName: 'Y' });
h.check('CRC-08 brief tone → points on one line, dash sign-off', brief.body.includes('On my way. Ten minutes.') && brief.body.includes('— Y'), JSON.stringify(brief.body));

h.finish();
process.exit(0);
