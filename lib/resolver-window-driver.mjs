import { directCaptureSource, directCaptureId } from './resolver-direct-source.mjs';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { scopedVideo } from './named-source-resolver.mjs';
import { resolverWindowIdentityStore } from './resolver-window-identity.mjs';
import { serveResolverEnvelopeHandoff } from './resolver-window-relay.mjs';
import { openBundlePackage, sealBundlePackage } from './armor-bundle.mjs';
import { requestMedia } from './linked-media-fetch.mjs';

const driver = 'resolver-window-driver';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// The caller must supply the in-process Launcher operations for this request.
// In particular there is deliberately no filesystem or loopback fallback for
// the credential socket, the relay duplex, or window control.
export async function openResolverWindow({ source, videoId, record, launcher, directory }) {
  if ((source === directCaptureSource ? directCaptureId : scopedVideo(source)) !== videoId) throw Error('MEDIA_RESOLVER_VIDEO_SCOPE_MISMATCH');
  const emit = detail => record({ driver, ...detail });
  const cleanup = [];
  let stage = 'TRANSPORT';
  let captured = false;
  try {
    if (!launcher) throw Error('MEDIA_RESOLVER_LAUNCHER_CHANNEL_MISSING');
    const mesh = await launcher.startMesh();
    cleanup.push(['mesh', () => mesh.stop()]);
    if (!mesh.address) throw Error('MEDIA_RESOLVER_MESH_ADDRESS_MISSING');
    await emit({ event: 'mesh-live', address: mesh.address });

    stage = 'RECEIVER';
    const receiver = await launcher.startReceiver({ mesh });
    cleanup.push(['receiver', () => receiver.stop()]);
    const { address: relayAddress, channel } = receiver;
    if (!relayAddress || !channel) throw Error('MEDIA_RESOLVER_RECEIVER_CHANNEL_MISSING');
    await emit({ event: 'receiver-bound', address: relayAddress });

    stage = 'RELAY_HANDOFF';
    const { window, stateDir, identity } = receiver.binding;
    const store = resolverWindowIdentityStore({ state: stateDir, record: emit });
    const handoff = serveResolverEnvelopeHandoff({
      channel, binding: { window, url: source }, store, identity,
      open: openBundlePackage, seal: sealBundlePackage,
      verdict: (bytes, kind, type, options) => launcher.scanRelayBytes(bytes, kind, type, options),
      request: requestMedia,
      record: emit,
    });
    // A handoff that closes before capture must terminate the request.
    const relayClosed = handoff.then(
      () => { throw Error('MEDIA_RESOLVER_RELAY_HANDOFF_CLOSED'); },
      async error => {
        const detail = String(error?.message ?? '').replace(/https?:\/\/[^\s]+/g, '<url>').slice(0, 240);
        await emit({ event: 'relay-handoff-error', code: error?.code ?? null, detail });
        throw Error('MEDIA_RESOLVER_RELAY_HANDOFF_FAILED', { cause: error });
      },
    );
    relayClosed.catch(() => {});
    cleanup.push(['relay-handoff', async () => { channel.destroy(); await handoff.catch(() => {}); }]);
    const whileRelay = work => Promise.race([work, relayClosed]);
    await emit({ event: 'receiver-duplex-attached', window });

    stage = 'BINDING';
    const peer = store.issue(window);
    await emit({ event: 'binding-active-in-store', window });

    stage = 'ADAPTER_SPAWN';
    const adapter = await launcher.startAdapter({ mesh, relayAddress });
    cleanup.push(['adapter', () => adapter.stop()]);
    await emit({ event: 'adapter-spawned', window });

    stage = 'ISSUE';
    const credential = await whileRelay(adapter.issueOrRotate(window));
    cleanup.push(['credential', () => adapter.revokeBinding(window)]);
    await emit({ event: 'adapter-issue-acknowledged', window });

    stage = 'WINDOW';
    const session = await launcher.startBoundWindow({ window, peer, credential, source, record: emit });
    cleanup.push(['window', () => session.stop()]);
    await emit({ event: 'mcp-stdio-window-started', window });

    if (source !== directCaptureSource) {
      stage = 'WATCH';
      const watched = await whileRelay(session.watch({ videoId, directory }));
      if (watched.videoId !== videoId || watched.source !== source) throw Error('MEDIA_VIDEO_SCOPE_MISMATCH');
      await session.stop();
      return { ...watched, traffic: session.traffic() };
    }
    stage = 'CAPTURE';
    const result = await whileRelay(session.capture({ source, videoId }));
    if (result.videoId !== videoId || !Buffer.isBuffer(result.bytes) ||
        result.bytes.length === 0 || result.bytes.length > 512 * 1024 * 1024 ||
        digest(result.bytes) !== result.sha256) {
      throw Error('MEDIA_RESOLVER_CAPTURE_NOT_BOUND');
    }
    await emit({ event: 'media-captured', source, videoId, bytes: result.bytes.length, sha256: result.sha256 });
    await launcher.afterCapture?.();
    captured = true;
    return Object.assign(Readable.from([result.bytes]), {
      statusCode: 200, headers: { 'content-type': 'video/mp4' },
    });
  } catch (error) {
    const reason = /^MEDIA_[A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : `MEDIA_RESOLVER_${stage}_FAILED`;
    await emit({ event: 'driver-failed', stage, reason });
    throw Error(reason, { cause: error });
  } finally {
    let cleanupFailed = false;
    for (const [part, stop] of cleanup.reverse()) {
      let stopped = true;
      try { await stop(); } catch { stopped = false; }
      cleanupFailed ||= !stopped;
      try { await emit({ event: 'driver-cleanup', part, stopped }); }
      catch { cleanupFailed = true; }
    }
    if (cleanupFailed && captured) throw Error('MEDIA_RESOLVER_CLEANUP_FAILED');
  }
}
