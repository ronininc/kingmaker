import { isResolverExecutableAdmitted } from './resolver-admission.mjs';
import { directCaptureSource } from './resolver-direct-source.mjs';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { initializeResolverMcp } from './resolver-window-mcp.mjs';

const run = promisify(execFile);
const pinnedLeaf = '7C46AC00FB169434B0C74C10AFBA16D43FFC4716';
const env = { PATH: '/usr/bin:/bin' };

function nextLine(iterator, { timeoutMs = 15_000, timeoutReason = "MEDIA_RESOLVER_WINDOW_ACK_TIMEOUT" } = {}) {
  let timeout;
  return Promise.race([
    iterator.next().then(({ value, done }) => {
      if (done) throw Error('MEDIA_RESOLVER_WINDOW_CHANNEL_CLOSED');
      return JSON.parse(value);
    }),
    new Promise((_, reject) => { timeout = setTimeout(() => reject(Error(timeoutReason)), timeoutMs); }),
  ]).finally(() => clearTimeout(timeout));
}

export async function startResolverBoundWindow({ root, state, bindingStore, binding, credential, source, record, verifyWrongVideo = false }) {
  const directory = join(state, 'proxy');
  await mkdir(directory, { mode: 0o700 });
  const bin = join(root, '..', 'bin');
  const helper = join(bin, 'kingmaker-resolver-owner');
  const obscura = join(bin, 'obscura-worker');
  await run('/usr/bin/codesign', ['--verify', '--strict',
    `-R=identifier "org.ronininc.kingmaker.resolver-owner" and certificate leaf = H"${pinnedLeaf}"`, helper],
  { env, timeout: 5_000 });
  const admissions = JSON.parse(await readFile(join(bin, 'obscura-admission.json'), 'utf8'));
  for (const [name, executable] of [['obscura-worker', obscura]]) {
    await run('/usr/bin/codesign', ['--verify', '--strict', `-R=certificate leaf = H"${pinnedLeaf}"`, executable],
      { env, timeout: 5_000 });
    const hash = createHash('sha256').update(await readFile(executable)).digest('hex');
    if (!isResolverExecutableAdmitted(admissions[name], hash)) {
      throw Error('MEDIA_RESOLVER_OBSCURA_PIN_MISMATCH');
    }
  }
  const openssl = (...args) => run('/usr/bin/openssl', args, { cwd: directory, env, timeout: 10_000 });
  await openssl('req', '-new', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1',
    '-subj', '/CN=Kingmaker isolated resolver CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-keyout', 'ca.key', '-out', 'ca.pem');
  await openssl('req', '-new', '-nodes', '-newkey', 'rsa:2048', '-subj', '/CN=' + new URL(source).hostname,
    '-keyout', 'leaf.key', '-out', 'leaf.csr');
  await writeFile(join(directory, 'extensions'), 'subjectAltName=DNS:' + new URL(source).hostname + '\nextendedKeyUsage=serverAuth\n', { mode: 0o600 });
  await openssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key',
    '-CAcreateserial', '-days', '1', '-extfile', 'extensions', '-out', 'leaf.pem');
  const proxy = spawn(process.execPath, [join(root, 'lib', 'resolver-bound-proxy.mjs'),
    state, bindingStore, binding, source, helper, credential.socketPath, directory], {
    stdio: ['pipe', 'pipe', 'ignore', 'pipe'], env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
  });
  const proxyExit = new Promise(resolve => { proxy.once('close', resolve); proxy.once('error', resolve); });
  let mcp;
  let cleanup;
  const stop = () => cleanup ??= (async () => {
    proxy.stdin.destroy();
    proxy.kill();
    const force = setTimeout(() => proxy.kill('SIGKILL'), 2_000);
    try { await Promise.all([proxyExit, mcp?.close()]); } finally { clearTimeout(force); }
  })();
  proxy.stdin.on('error', () => { void stop(); });
  const lines = createInterface({ input: proxy.stdout });
  const replies = lines[Symbol.asyncIterator]();
  try {
    const pipe = proxy.stdio[3];
    await new Promise((resolve, reject) => {
      pipe.on('error', reject);
      pipe.end(credential.secret, resolve);
    }).finally(() => credential.secret.fill(0));
    const ack = await nextLine(replies);
    if (ack.binding !== binding || ack.event !== 'proxy-credential-binding-acknowledged' ||
        !Number.isInteger(ack.port) || ack.port < 1 || ack.port > 65535) throw Error('MEDIA_RESOLVER_PROXY_ACK_INVALID');
    await record({ event: ack.event, binding });
    mcp = await initializeResolverMcp({
      executable: obscura,
      args: ['--storage-dir', directory, 'mcp', '--proxy', `http://127.0.0.1:${ack.port}`],
      env: { ...env, HOME: directory, SSL_CERT_FILE: join(directory, 'ca.pem') },
      binding, record, onExit: () => { void stop(); },
    });
    proxy.stdin.write(String(mcp.child.pid) + '\n');
    const attributed = await nextLine(replies);
    if (attributed.binding !== binding || attributed.event !== 'proxy-window-attribution-ready') {
      throw Error('MEDIA_RESOLVER_PROXY_WINDOW_BINDING_FAILED');
    }
    await record({ event: 'resolver-window-bound', binding });
    let mediaReceipt;
    let grantOpened;
    let grantClosed;
    const carried = [];
    void (async () => {
      for await (const line of replies) {
        const entry = JSON.parse(line);
        if (entry.binding !== binding) continue;
        if (entry.event === 'proxy-verified-media') mediaReceipt = entry;
        if (entry.event === 'proxy-playback-grant-opened') grantOpened = entry.at;
        if (entry.event === 'proxy-playback-grant-closed') grantClosed = entry.at;
        if (entry.event === 'proxy-playback-request-carried') carried.push(entry);
        await record(entry);
      }
    })().catch(() => {});
    const waitFor = async current => {
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline) {
        const value = current();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw Error('MEDIA_RESOLVER_MEDIA_RECEIPT_MISSING');
    };
    return {
      stop,
      traffic: () => ({ openedAt: grantOpened, closedAt: grantClosed, requests: carried }),
      async watch({ videoId, directory }) {
        const output = createInterface({ input: mcp.child.stdout });
        const replies = output[Symbol.asyncIterator]();
        let id = 10;
        async function call(name, args, timeoutMs = 10_000) {
          const requestId = ++id;
          mcp.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method: 'tools/call',
            params: { name, arguments: args } }) + '\n');
          const reply = await nextLine(replies, { timeoutMs });
          if (reply.id !== requestId || reply.result?.isError || reply.error) {
            const detail = String(reply.error?.message ?? reply.result?.content?.[0]?.text ?? '')
              .replace(/https?:\/\/[^\s]+/g, '<url>').slice(0, 240);
            await record({ event: 'window-watch-tool-refused', binding, name, detail });
            throw Error('MEDIA_RESOLVER_WATCH_TOOL_REFUSED');
          }
          const content = reply.result.content[0];
          return content.type === 'image' ? content : content.text;
        }
        try {
          await call('browser_navigate', { url: source }, 60_000);
          await record({ event: 'window-mcp-navigation-completed', binding });
          const metadata = JSON.parse(await call('browser_evaluate', { expression: `JSON.stringify((() => {
            const clip=(v,n)=>typeof v==='string'?v.slice(0,n):null;
            const meta=name=>Array.from(document.querySelectorAll('meta')).find(e=>e.getAttribute('name')===name||e.getAttribute('property')===name)?.getAttribute('content');
            const p=window.ytInitialPlayerResponse, v=p?.videoDetails, f=p?.microformat?.playerMicroformatRenderer;
            return {page:location.href, videoId:v?.videoId??null, title:clip(v?.title??meta('og:title')??document.title,500),
              description:clip(v?.shortDescription??f?.description?.simpleText??meta('description'),16000),
              durationSeconds:Number(v?.lengthSeconds)||null,
              facts:{author:clip(v?.author,300),viewCount:clip(v?.viewCount,40),publishDate:clip(f?.publishDate,60)},
              chapters:(p?.engagementPanels??[]).flatMap(x=>x?.engagementPanelSectionListRenderer?.content?.macroMarkersListRenderer?.contents??[]).slice(0,150).map(x=>({
                title:clip(x?.macroMarkersListItemRenderer?.title?.simpleText,350),
                time:clip(x?.macroMarkersListItemRenderer?.timeDescription?.simpleText,40)
              })).filter(x=>x.title),
              captions:(p?.captions?.playerCaptionsTracklistRenderer?.captionTracks??[]).slice(0,80).map(x=>({
                language:clip(x.languageCode,40), name:clip(x.name?.simpleText??x.name?.runs?.[0]?.text,150), kind:clip(x.kind,40)
              })),
              transcript:clip(document.querySelector('ytd-transcript-renderer')?.innerText,20000)};
          })())` }));
          if (metadata.page !== source || (metadata.videoId && metadata.videoId !== videoId)) {
            throw Error('MEDIA_VIDEO_SCOPE_MISMATCH');
          }
          await record({ event: 'window-watch-metadata-read', binding, metadata });
          let start;
          let last;
          let previousState;
          let ledgerOffset = 0;
          for (let n = 0; n < 24; n++) {
            const sample = JSON.parse(await call('browser_evaluate', { expression: `JSON.stringify((() => {
              const video=document.querySelector('video');
              if (!video) return {present:false};
              const key='__kingmakerWatchProbe';
              let probe=globalThis[key];
              if (!probe || probe.video!==video) {
                probe=globalThis[key]={video,issued:false,events:[]};
                for (const event of ['loadstart','waiting','stalled','loadedmetadata','loadeddata','canplay','playing','error','pause']) {
                  video.addEventListener(event,()=>{if(probe.events.length<30)probe.events.push({
                    event, time:video.currentTime, readyState:video.readyState, networkState:video.networkState
                  });});
                }
              }
              if (!probe.issued && !video.ended) {
                probe.issued=true;
                probe.pausedBefore=video.paused;
                probe.play={state:'pending'};
                try {
                  Promise.resolve(video.play()).then(()=>{probe.play={state:'resolved'};},
                    e=>{probe.play={state:'rejected',name:e?.name,message:String(e?.message??e).slice(0,350)};});
                } catch(e) { probe.play={state:'threw',name:e?.name,message:String(e?.message??e).slice(0,350)}; }
              }
              const player=document.querySelector('#movie_player');
              const invoke=name=>{try{return player?.[name]?.();}catch{return null;}};
              const status=invoke('getPlayerResponse')?.playabilityStatus ?? window.ytInitialPlayerResponse?.playabilityStatus;
              const media=typeof _mediaSourceUrls==='undefined'?null:_mediaSourceUrls.get(video.currentSrc||video.src);
              const mse=media?{state:media.readyState,buffers:Array.from(media.sourceBuffers??[]).map(b=>({
                updating:b.updating,ranges:Array.from({length:b.buffered.length},(_,i)=>[b.buffered.start(i),b.buffered.end(i)])
              }))}:null;
              const sourceUrl=String(video.currentSrc||video.src||'');
              return {present:true, page:location.href, time:video.currentTime, issued:probe.issued,
                pausedBefore:probe.pausedBefore, play:probe.play, events:probe.events,
                width:video.videoWidth, height:video.videoHeight, duration:Number.isFinite(video.duration)?video.duration:null,
                paused:video.paused, readyState:video.readyState, networkState:video.networkState,
                sourceKind:sourceUrl.split(':',1)[0],mse,
                error:video.error?{code:video.error.code,message:video.error.message}:null,
                player:{state:invoke('getPlayerState'),error:invoke('getErrorCode'),status:status?.status,reason:status?.reason,
                  displayedError:player?.querySelector('.ytp-error-content-wrap')?.innerText?.slice(0,500)}};
            })())` }));
            last = sample;
            const ledger = JSON.parse(await call('browser_evaluate', { expression:
              `JSON.stringify(globalThis.__kingmakerMseLedger?.slice(${ledgerOffset}, ${ledgerOffset + 48}) ?? null)` }));
            if (ledger?.length) {
              await record({ event: 'window-watch-mse-ledger', binding, offset: ledgerOffset, entries: ledger });
              ledgerOffset += ledger.length;
            }
            const state = JSON.stringify(sample);
            if (state !== previousState) {
              await record({ event: 'window-watch-player-state', binding, sample });
              previousState = state;
            }
            if (sample.present && sample.page === source && sample.width > 0 && sample.height > 0 &&
                Number.isFinite(sample.time) && !sample.paused && grantOpened && carried.some(e => e.method === 'POST' || e.media === true)) {
              start ??= sample.time;
              if (sample.time - start >= 0.5) {
                const playback = { startSeconds: start, endSeconds: sample.time, width:sample.width, height:sample.height };
                await record({ event: 'window-watch-playback-proven', binding, playback });
                const stills = [];
                const stillDirectory = join(directory, 'playback-stills');
                await mkdir(stillDirectory, { recursive: true, mode: 0o700 });
                const readPlayhead = async () => JSON.parse(await call('browser_evaluate', {expression:
                  `JSON.stringify((()=>{const v=document.querySelector('video');return v&&{page:location.href,
                    time:v.currentTime,width:v.videoWidth,height:v.videoHeight,paused:v.paused,
                    state:v.readyState, ended:v.ended}})())` }));
                // Start at the first operation chapter, then sample forward with no seeks or pauses.
                const targets = [22, 24, 36, 48, 60, 72, 84, 89, 96, 108, 120, 132, 144, 153];
                for (const seconds of targets) {
                  const deadline = Date.now() + 36_000;
                  let sample;
                  while (Date.now() < deadline) {
                    sample = await readPlayhead();
                    if (!sample || sample.page !== source) throw Error('MEDIA_VIDEO_SCOPE_MISMATCH');
                    if (sample.time >= seconds && sample.width && sample.height && sample.state >= 2) break;
                    await new Promise(resolve => setTimeout(resolve, 160));
                  }
                  if (!sample || sample.time < seconds || sample.time > seconds + 1.5 ||
                      !sample.width || !sample.height || sample.state < 2) {
                    await record({event:'window-watch-still-unavailable', binding, targetSeconds:seconds, sample, stills});
                    throw Error('MEDIA_RESOLVER_WATCH_STILL_UNAVAILABLE');
                  }
                  const probe = JSON.parse(await call('browser_evaluate', {expression:`JSON.stringify((()=>{
                    const v=document.querySelector('video'), c=document.createElement('canvas');
                    const result={time:v.currentTime,width:v.videoWidth,height:v.videoHeight};
                    c.width=result.width;c.height=result.height;
                    try {
                      const ctx=c.getContext('2d');
                      ctx.drawImage(v,0,0,c.width,c.height);
                      const pixels=ctx.getImageData(0,0,c.width,c.height).data;
                      let min=255,max=0,opaque=0;
                      for(let i=0;i<pixels.length;i+=4){
                        if(!pixels[i+3])continue;
                        opaque++;
                        const y=Math.round((pixels[i]*299+pixels[i+1]*587+pixels[i+2]*114)/1000);
                        min=Math.min(min,y);max=Math.max(max,y);
                      }
                      result.canvas={width:c.width,height:c.height,opaque,lumaRange:opaque?max-min:0};
                      if(opaque&&max-min>=8)return {...result,png:c.toDataURL('image/png')};
                    } catch(e){result.canvas={error:String(e.message).slice(0,300)};}
                    result.captureStream={available:typeof v.captureStream==='function'};
                    if(result.captureStream.available){
                      try {
                        const stream=v.captureStream(), tracks=stream.getVideoTracks();
                        result.captureStream.tracks=tracks.map(t=>({readyState:t.readyState,muted:t.muted}));
                        for(const t of stream.getTracks())t.stop();
                      } catch(e){result.captureStream.error=String(e.message).slice(0,300);}
                    }
                    return result;
                  })())` }));
                  const {png:encoded,...verification}=probe;
                  if (!encoded?.startsWith('data:image/png;base64,') || probe.width!==sample.width ||
                      probe.height!==sample.height || Math.abs(probe.time-seconds)>1.5) {
                    await record({event:'window-watch-still-unavailable',binding,targetSeconds:seconds,
                      reason:'video-element-exposed-no-usable-frame',verification,stills});
                    throw Error('MEDIA_RESOLVER_WATCH_ELEMENT_PIXELS_UNAVAILABLE');
                  }
                  const png=Buffer.from(encoded.slice('data:image/png;base64,'.length),'base64');
                  if (png.length<33 || png.length>8*1024*1024 || png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' ||
                      png.readUInt32BE(16)!==probe.width || png.readUInt32BE(20)!==probe.height) {
                    throw Error('MEDIA_RESOLVER_WATCH_STILL_INVALID');
                  }
                  const sha256=createHash('sha256').update(png).digest('hex');
                  if(stills.at(-1)?.sha256===sha256) {
                    await record({event:'window-watch-still-unavailable',binding,targetSeconds:seconds,reason:'duplicate-neighbor',verification,stills});
                    throw Error('MEDIA_RESOLVER_WATCH_STILL_DUPLICATE');
                  }
                  const path=join(stillDirectory,seconds+'s.png');
                  await writeFile(path,png,{flag:'wx',mode:0o600});
                  const still={targetSeconds:seconds,playbackSeconds:probe.time,path,sha256,bytes:png.length,verification};
                  stills.push(still);
                  await record({event:'window-watch-still',binding,still});
                }
                const captionsControl = JSON.parse(await call('browser_evaluate', { expression: `JSON.stringify((() => {
                  const button=document.querySelector('.ytp-subtitles-button');
                  if (!button) return { found:false };
                  const before=button.getAttribute('aria-pressed');
                  if (before!=='true' && !button.disabled) button.click();
                  return { found:true, before, after:button.getAttribute('aria-pressed'), disabled:button.disabled };
                })())` }));
                await new Promise(resolve => setTimeout(resolve, 1800));
                const captionEvidence = JSON.parse(await call('browser_evaluate', { expression: `JSON.stringify((() => {
                  const video=document.querySelector('video'), player=document.querySelector('#movie_player');
                  const tracks=Array.from(video?.textTracks??[]).slice(0,8).map(t=>({
                    kind:t.kind,language:t.language,mode:t.mode,
                    cues:Array.from(t.cues??[]).slice(0,70).map(c=>({start:c.startTime,end:c.endTime,text:String(c.text??'').slice(0,400)}))
                  }));
                  const transcript=Array.from(document.querySelectorAll('ytd-transcript-segment-renderer')).slice(0,100).map(n=>({
                    label:n.querySelector('.segment-timestamp')?.innerText??null,
                    text:n.querySelector('yt-formatted-string')?.innerText??null
                  })).filter(x=>x.label&&x.text);
                  let playerTrackCount=null;
                  try { const list=player?.getOption?.('captions','tracklist'); if(Array.isArray(list))playerTrackCount=list.length; } catch {}
                  return { tracks, transcript, playerTrackCount, declaredTracks:video?.querySelectorAll('track')?.length??0,
                    renderedCaption:document.querySelector('.ytp-caption-segment')?.innerText?.slice(0,300)??null };
                })())` }));
                captionEvidence.control = captionsControl;
                await record({ event: 'window-watch-caption-evidence', binding, evidence: captionEvidence });
                return { source, videoId, metadata, playback, captionEvidence, stills };
              }
            }
            await new Promise(resolve => setTimeout(resolve, 500));
          }
          await record({ event: 'window-watch-playback-unproven', binding, last, ledgerEntries: ledgerOffset });
          throw Error('MEDIA_RESOLVER_WATCH_PLAYBACK_UNPROVEN');
        } finally { output.close(); }
      },
      async capture({ videoId }) {
        const output = createInterface({ input: mcp.child.stdout });
        try {
          mcp.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call',
            params: { name: 'browser_navigate', arguments: { url: source } } }) + '\n');
          const navigation = await nextLine(output[Symbol.asyncIterator](), {
            timeoutMs: 60_000, timeoutReason: 'MEDIA_RESOLVER_MCP_NAVIGATION_TIMEOUT',
          });
          if (navigation.id !== 2 || navigation.error || navigation.result?.isError) {
            const message = String(navigation.error?.message ?? navigation.result?.content?.[0]?.text ?? '');
            // Capture the diagnostic class only. The browser may include a URL or page data.
            const classes = ['proxy', 'dns', 'certificate', 'tls', 'timeout', 'private network',
              'connection', 'network', 'missing', 'unknown tool', 'invalid'];
            await record({ event: 'window-mcp-navigation-refused', binding,
              rpcCode: navigation.error?.code ?? null,
              diagnostic: message.replace(/https?:\/\/[^\s]+/g, "<url>").slice(0, 240),
              errorClasses: classes.filter(value => message.toLowerCase().includes(value)),
              tlsCodes: message.match(/\b(?:ERR_SSL_|TLSV1_ALERT_|SSL_ERROR_)[A-Z_]+\b/g) ?? [] });
            throw Error('MEDIA_RESOLVER_MCP_NAVIGATION_FAILED');
          }
          await record({ event: 'window-mcp-navigation-completed', binding });
          let captureFailure;
          let result;
          try {
            if (source !== directCaptureSource) throw Error('MEDIA_RESOLVER_DIRECT_FIXTURE_ONLY');
            const receipt = await waitFor(() => mediaReceipt);
            if (!/^[a-f0-9]{64}$/.test(receipt.sha256 ?? '')) throw Error('MEDIA_RESOLVER_CAPTURE_NOT_BOUND');
            const bytes = await readFile(join(directory, receipt.sha256 + '.mp4'));
            if (bytes.length !== receipt.bytes ||
                createHash('sha256').update(bytes).digest('hex') !== receipt.sha256) throw Error('MEDIA_RESOLVER_CAPTURE_NOT_BOUND');
            result = { bytes, sha256: receipt.sha256, videoId };
          } catch (error) {
            captureFailure = error;
            await record({ event: 'window-media-capture-refused', binding,
              reason: /^MEDIA_[A-Z0-9_]+$/.test(error.message) ? error.message : 'MEDIA_RESOLVER_CAPTURE_FAILED' });
          }
          if (verifyWrongVideo && source !== directCaptureSource) {
            const wrong = new URL(source);
            const current = wrong.searchParams.get('v');
            wrong.searchParams.set('v', (current[0] === 'A' ? 'B' : 'A') + current.slice(1));
            mcp.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call',
              params: { name: 'browser_navigate', arguments: { url: wrong.href } } }) + '\n');
            const refusal = await nextLine(output[Symbol.asyncIterator]());
            if (refusal.id !== 3 || !refusal.result?.isError ||
                !/HTTP 403/.test(String(refusal.result.content?.[0]?.text ?? ''))) {
              throw Error('MEDIA_RESOLVER_WRONG_VIDEO_REFUSAL_MISSING');
            }
            await record({ event: 'window-wrong-video-refused', binding, status: 403 });
          }
          if (captureFailure) throw captureFailure;
          return result;
        } finally { output.close(); }
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
