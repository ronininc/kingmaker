// OTHER COMPUTERS ON MY NETWORK — the operator's switch and host list for the LAN model router
// (runtime/inference/lan-hosts.ts, lan-model-router.ts). Mounted behind an operator session.
//
//   GET    /            status: the switch, where it was read from, configured hosts, last probes, placements
//                       (?verify=1 probes every host in use now; each probe goes only to an address the operator named)
//   PUT    /enabled     { enabled: boolean } turn the option on or off (written to the hosts file)
//   POST   /hosts       { id, label, baseUrl, kind, memoryGb?, model? } add or replace a big host
//   DELETE /hosts/:id   remove a host from the file
//
// The option is off until the operator turns it on. Host tokens never pass through here (sealed storage only).

import { Router, type Request, type Response } from 'express';
import { readLanRouterStatus } from '../runtime/inference/lan-model-router.js';
import { removeLanHost, saveLanHost, setLanOffloadEnabled } from '../runtime/inference/lan-hosts.js';

export const lanOffloadRouter = Router();

const envOverride = (): string | null => {
  const v = String(process.env.SOLOMON_LAN_OFFLOAD ?? '').trim();
  return v ? `SOLOMON_LAN_OFFLOAD=${v} is set in the environment and wins over this switch` : null;
};

lanOffloadRouter.get('/', async (req: Request, res: Response, next) => {
  try {
    const verify = req.query.verify === '1' || req.query.verify === 'true';
    return res.json({ ok: true, data: { ...(await readLanRouterStatus({ verify })), envOverride: envOverride() } });
  } catch (error) { next(error); }
});

lanOffloadRouter.put('/enabled', async (req: Request, res: Response, next) => {
  try {
    const enabled = (req.body as { enabled?: unknown } | undefined)?.enabled;
    if (typeof enabled !== 'boolean') return res.status(400).json({ ok: false, error: 'enabled_must_be_boolean' });
    const out = setLanOffloadEnabled(enabled);
    if (!out.ok) return res.status(409).json({ ok: false, error: 'hosts_file_unreadable', reason: out.reason });
    return res.json({ ok: true, data: { ...(await readLanRouterStatus()), envOverride: envOverride() } });
  } catch (error) { next(error); }
});

lanOffloadRouter.post('/hosts', async (req: Request, res: Response, next) => {
  try {
    const out = saveLanHost(req.body);
    if (!out.ok) return res.status(400).json({ ok: false, error: 'host_refused', reason: out.reason });
    return res.json({ ok: true, data: { ...(await readLanRouterStatus()), envOverride: envOverride() } });
  } catch (error) { next(error); }
});

lanOffloadRouter.delete('/hosts/:id', async (req: Request, res: Response, next) => {
  try {
    const out = removeLanHost(String(req.params.id ?? ''));
    if (!out.ok) return res.status(409).json({ ok: false, error: 'hosts_file_unreadable', reason: out.reason });
    if (!out.removed) return res.status(404).json({ ok: false, error: 'host_not_in_file' });
    return res.json({ ok: true, data: { ...(await readLanRouterStatus()), envOverride: envOverride() } });
  } catch (error) { next(error); }
});
