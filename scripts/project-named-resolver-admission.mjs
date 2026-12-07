import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { SourceTextModule, createContext } from 'node:vm';

const [file, armorReceipt, output] = process.argv.slice(2);
const bytes = await readFile(file);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const scan = JSON.parse(await readFile(armorReceipt, 'utf8'));
assert.equal(scan.target_sha256, sha256);
assert.equal(scan.verdict, 'pass');
assert.equal(scan.counts.high, 0);
assert.equal(scan.counts.critical, 0);
const reviewedSha256 = '130ea2634bdb473af388e0ca7b5a72a92242578613185249e0a565d492ab4a2e';
assert.equal(sha256, reviewedSha256, 'Instruction review applies only to the exact reviewed source');
const context = createContext({ URL }, { codeGeneration: { strings: false, wasm: false } });
const module = new SourceTextModule(bytes.toString('utf8'), { context });
await module.link(() => { throw Error('Instruction audit declined an import'); });
await module.evaluate({ timeout: 1000 });
const { scopedVideo, resolveNamedSource, resolveWatchStream, describeWatchFormats } = module.namespace;
const source = 'https://www.youtube.com/watch?v=Y99L5YC-Uw0';
const media = 'https://rr1---sn-example.googlevideo.com/videoplayback?fixture=1';
const watch = videoId => 'var ytInitialPlayerResponse = ' + JSON.stringify({
  videoDetails: {videoId}, playabilityStatus: {status:'OK'},
  streamingData: {adaptiveFormats: [{mimeType:'video/mp4; codecs="av01.0.00M.08"',url:media}]},
});
assert.equal(scopedVideo(source), 'Y99L5YC-Uw0');
assert.equal(resolveWatchStream({source,html:watch('Y99L5YC-Uw0')}).href, media);
const descriptor = describeWatchFormats({source,html:watch('Y99L5YC-Uw0')})[0];
assert.equal(descriptor.direct, true);
assert.equal(Object.hasOwn(descriptor, 'url'), false);
assert.throws(() => describeWatchFormats({source,html:watch('A99L5YC-Uw0')}), /MEDIA_VIDEO_SCOPE_MISMATCH/);
assert.throws(() => resolveWatchStream({source,html:watch('A99L5YC-Uw0')}), /MEDIA_VIDEO_SCOPE_MISMATCH/);
assert.throws(() => resolveWatchStream({source,html:watch('Y99L5YC-Uw0').replace('googlevideo.com','example.net')}), /MEDIA_STREAM_DESTINATION_REFUSED/);
assert.throws(() => scopedVideo(source+'&next=1'), /MEDIA_SINGLE_WATCH_URL_REQUIRED/);
const article=resolveNamedSource('resolve_named_source',{source,kind:'article',
  content:'<script>throw Error("instruction")</script><p>Unverified prose stays data.</p>'});
assert.equal(article.excerpts[0], 'Unverified prose stays data.');
assert.equal(article.capabilityAdmitted, false);
assert.equal(article.verification, 'unverified');
const receipt={version:'1.2.10',sha256,verdict:scan.verdict,counts:scan.counts,
  instructionAudit:'pass',
  scope:'Reviewed exact source: no imports, I/O, code execution, or session access. Watch ID and media destination checked; prose stays unverified.',
  instructionAuditChecks:['isolated module without imports or dynamic code','exact watch URL','wrong video rejection',
    'unscoped delivery host rejection','unverified inert prose','scoped format metadata without delivery URL'],
  scanReceiptSha256:createHash('sha256').update(await readFile(armorReceipt)).digest('hex')};
await writeFile(output, JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
