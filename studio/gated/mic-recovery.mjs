// Phone microphone recovery. Retries only faults that can clear by themselves,
// reports a refusal plainly, and never substitutes a pretend microphone.
const retryable = new Set(['NotReadableError', 'AbortError']);
export function createMicRecovery({ open, onState = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), delays = [250, 1000, 3000] }) {
  let stream = null, opening = null, generation = 0;
  const live = s => Boolean(s?.getAudioTracks?.().some(t => t.readyState === 'live'));
  const stopAll = s => s?.getTracks?.().forEach(t => t.stop());
  async function attempt(mine) {
    for (let n = 0; ; n += 1) {
      let got;
      try { got = await open(); if (!live(got)) { stopAll(got); throw Object.assign(Error('no live track'), { name: 'NotReadableError' }); } }
      catch (error) {
        if (mine !== generation) return null;
        if (error.name === 'NotAllowedError' || error.name === 'NotFoundError' || !retryable.has(error.name) || n >= delays.length) {
          onState(error.name === 'NotAllowedError' ? 'permission-needed' : 'unavailable'); return null;
        }
        onState('recovering'); await sleep(delays[n]); if (mine !== generation) return null; continue;
      }
      if (mine !== generation) { stopAll(got); return null; }
      stream = got;
      for (const track of got.getAudioTracks()) track.addEventListener('ended', () => { if (stream === got) { stream = null; onState('recovering'); void start(); } });
      onState('listening'); return got;
    }
  }
  function start() {
    if (live(stream)) return Promise.resolve(stream);
    if (!opening) { const mine = generation, p = attempt(mine).finally(() => { if (opening === p) opening = null; }); opening = p; }
    return opening;
  }
  return { start, stop() { generation += 1; opening = null; const s = stream; stream = null; stopAll(s); onState('off'); } };
}
