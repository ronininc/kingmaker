import { mkdir, rmdir } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';

// Observe the exact Ollama instance used by the pinned native website transport.
// This is a point-in-time residency check, not a reservation on Ollama itself.
function assertOllamaEmpty(signal) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname:'127.0.0.1', port:11434, path:'/api/ps', method:'GET',
      agent:false, signal }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        reject(Error('STUDIO_WEBSITE_SLOT_UNKNOWN'));
        return;
      }
      let bytes = 0;
      const chunks = [];
      res.on('error', reject);
      res.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 65536) req.destroy(Error('STUDIO_WEBSITE_SLOT_UNKNOWN'));
        else chunks.push(chunk);
      });
      res.on('end', () => {
        let models;
        try { models = JSON.parse(Buffer.concat(chunks))?.models; } catch {}
        if (!Array.isArray(models)) reject(Error('STUDIO_WEBSITE_SLOT_UNKNOWN'));
        else if (models.length) reject(Error('STUDIO_WEBSITE_SLOT_OCCUPIED'));
        else resolve();
      });
    });
    const timer = setTimeout(() => req.destroy(Error('STUDIO_WEBSITE_SLOT_UNKNOWN')), 2500);
    req.on('close', () => clearTimeout(timer));
    req.on('error', reject);
    req.end();
  });
}

// Directory ownership provides cross-process exclusion among managed website
// issuers sharing this private Studio state. It does not serialize other clients
// or prove global GPU inactivity. On crash, leave the stale lease held; do not
// guess that native work ended or reclaim another process's lease.
export function createStudioWebsiteSerial(directory) {
  const lease = join(directory, 'managed-website.lease');
  let quarantined = false;
  return {
    assertOllamaEmpty,
    quarantine() { quarantined = true; },
    async runExclusive(task) {
      try { await mkdir(lease, { mode:0o700 }); }
      catch (err) {
        if (err.code === 'EEXIST') throw Error('STUDIO_WEBSITE_LOCAL_LEASE_HELD');
        throw err;
      }
      let release = true;
      try {
        await assertOllamaEmpty();
        return await task();
      } catch (err) {
        if (err.message === 'STUDIO_KEV_EXIT_UNVERIFIED') release = false;
        throw err;
      } finally {
        if (release && !quarantined) await rmdir(lease);
      }
    },
  };
}
