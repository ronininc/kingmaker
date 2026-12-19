// Loaded into Kingmaker's engine process (--import) so POST /ks/handshake/init
// and the paired channel endpoints answer on the engine's own HTTP server.
// Dedicated SOLOMON_KS_PORT / KINGMAKER_KS_PORT listeners are started by the
// Kingmaker parent instead, so this preload stays a no-op in that mode.
import { ksListenPlan, startKingmakerKsHost } from './governed-ks-channel.mjs';

const plan = ksListenPlan(process.env);
if (plan.mode === 'attach') {
  await startKingmakerKsHost({
    env: process.env,
    enginePort: plan.enginePort,
    state: process.env.KINGMAKER_KS_STATE || null,
    onLog: (m) => { try { console.error(`[ks-channel] ${m}`); } catch { /* never break boot for a log line */ } },
  });
} else if (plan.mode === 'dedicated' && process.env.KINGMAKER_KS_PARENT_HOST !== '1') {
  await startKingmakerKsHost({
    env: process.env,
    enginePort: plan.enginePort,
    state: process.env.KINGMAKER_KS_STATE || null,
    onLog: (m) => { try { console.error(`[ks-channel] ${m}`); } catch { /* never break boot for a log line */ } },
  });
}
