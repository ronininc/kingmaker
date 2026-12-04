// lib/register.mjs — the companion's entry point: what Kingmaker's add-on loader calls (manifest entry:
// { module: 'lib/register.mjs', export: 'register' }), and the whole adoption contract in one place.
//
// register(host) does, in order:
//   1. Resolve the office folder (the host's per-add-on data folder when it offers one, else Kingmaker's
//      own Files/Office — the office's state is the installation's, wherever the package files live).
//   2. Open the GATED office (lib/access.mjs) and resolve access: owner grant first, Phase 4 entitlement
//      second, locked otherwise. The resolution is logged through host.log — a locked office says so,
//      cleanly, and its seats refuse at mint (the gate re-resolves on every mint regardless).
//   3. Hand the tool definitions to the host's tool-calling layer (tool-wiring doctrine: a capability is
//      done when it is REGISTERED, not when it merely exists). When the host offers a tool registrar
//      (host.services.tools.register) each definition is registered with a dispatch bound to this office;
//      otherwise the companion exposes its API (host.expose('k-office', …)) for the host to call, and the
//      returned inventory states plainly which path wired.
//   4. Return the companion API: manifest/access/mint (all through the gate) + the tools + dispatch.
//
// The host object is the add-on contract's (host lib/addons.mjs makeHost): { apiVersion, version, paths,
// log, command, expose, services }. Everything here is defensive about its shape — the app layout changes
// between versions; the office's own rules do not.
import { officeManifest, defaultOfficeDir } from './k-office.mjs';
import { openGatedOffice } from './access.mjs';
import { readInstallIdentity } from './install-identity.mjs';
import { COMPANION_TOOLS, dispatchTool } from './tools.mjs';

export async function register(host = {}) {
  const log = typeof host.log === 'function' ? host.log : () => {};
  const dir = host.paths?.data ?? host.paths?.dir ?? defaultOfficeDir();
  const install = readInstallIdentity(dir);
  const office = openGatedOffice(dir, { install });
  const access = await office.access();
  log(access.mode ? 'k-office-access' : 'k-office-locked', access.mode
    ? { mode: access.mode }
    : { refusals: access.refusals });

  // Tool wiring: register every offered definition with the host's tool-calling layer when it offers a
  // registrar; record honestly which surface took them.
  let toolSurface = 'none offered by host (definitions returned on the API for the host to adopt)';
  const registrar = host.services?.tools?.register;
  if (typeof registrar === 'function') {
    for (const def of COMPANION_TOOLS) {
      registrar(def, (args = {}, deps = {}) => dispatchTool(def.name, args, { office: office.store, ...deps }));
    }
    toolSurface = 'host.services.tools.register';
  }

  const api = Object.freeze({
    id: 'k-office',
    access: () => office.access(),
    manifest: () => officeManifest(office.store),
    mint: (args) => office.mint(args),
    verify: (...a) => office.verify(...a),
    revoke: (...a) => office.revoke(...a),
    tools: COMPANION_TOOLS,
    dispatchTool: (name, args, deps) => dispatchTool(name, args, { office: office.store, ...deps }),
    toolSurface,
  });
  try { if (typeof host.expose === 'function') host.expose('k-office', api); } catch { /* the return value carries the API regardless */ }
  log('k-office-loaded', { dir, toolSurface, seats: officeManifest(office.store).seats.length });
  return api;
}
