#!/usr/bin/env node
// kernel-probe — the Kingmaker kernel lane's truthful state report (Linux).
//
// Robbie's premise (2026-10-24): on Linux the product has kernel access by
// default, so the lane is MORE capable there — Scripture Armor can wrap the
// kernel boundary, and the governance spine can see and enforce below
// userspace. This probe reports what a given machine's kernel actually
// offers the lane. It changes nothing and claims nothing: every field is
// read from the machine at call time.
//
//   node kernel-probe.mjs           one JSON object on stdout
//   exit 0  the observation lane can load here (caps + BPF available)
//   exit 3  it cannot (the JSON says exactly why)
//
// Fields: kernel release; unprivileged-BPF policy; whether THIS process
// holds CAP_BPF / CAP_SYS_ADMIN / CAP_NET_ADMIN / CAP_SYS_MODULE (from
// /proc/self/status CapEff); BTF presence (CO-RE portability); bpffs;
// tracefs syscall tracepoints; active LSMs; cgroup version; audit
// presence; kernel module policy; namespace creation (a real unshare
// attempt in a child); whether the packaged loader + object are present.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => { try { return readFileSync(p, 'utf8').trim(); } catch { return null; } };

const CAPS = { CAP_NET_ADMIN: 12, CAP_SYS_MODULE: 16, CAP_SYS_ADMIN: 21, CAP_AUDIT_CONTROL: 30, CAP_BPF: 39, CAP_PERFMON: 38 };
function caps() {
  const hex = read('/proc/self/status')?.match(/^CapEff:\s*([0-9a-f]+)/m)?.[1];
  if (!hex) return {};
  const bits = BigInt('0x' + hex);
  const out = {};
  for (const [name, bit] of Object.entries(CAPS)) out[name] = Boolean(bits & (1n << BigInt(bit)));
  return out;
}

function unshareWorks() {
  try {
    execFileSync('unshare', ['--user', '--map-root-user', 'true'], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch { return false; }
}

const myCaps = caps();
const unpriv = read('/proc/sys/kernel/unprivileged_bpf_disabled');
const loaderPresent = existsSync(join(here, 'km-load'));
const objectPresent = existsSync(join(here, 'km_observe.bpf.o'));
const canLoad = Boolean((myCaps.CAP_BPF || myCaps.CAP_SYS_ADMIN));

const state = {
  lane: 'kernel',
  platform: process.platform,
  kernel: read('/proc/sys/kernel/osrelease'),
  unprivilegedBpfDisabled: unpriv === null ? null : Number(unpriv),
  effectiveCaps: myCaps,
  btf: existsSync('/sys/kernel/btf/vmlinux'),
  bpffsMounted: existsSync('/sys/fs/bpf') && (() => { try { return execFileSync('stat', ['-fc', '%T', '/sys/fs/bpf'], { encoding: 'utf8' }).trim() === 'bpf'; } catch { return false; } })(),
  tracepoints: existsSync('/sys/kernel/tracing/events/syscalls/sys_enter_execve') || existsSync('/sys/kernel/debug/tracing/events/syscalls/sys_enter_execve'),
  lsms: read('/sys/kernel/security/lsm'),
  cgroup: (() => { try { return execFileSync('stat', ['-fc', '%T', '/sys/fs/cgroup'], { encoding: 'utf8' }).trim() === 'cgroup2fs' ? 'v2' : 'v1/other'; } catch { return null; } })(),
  audit: existsSync('/proc/self/loginuid'),
  modulesDisabled: read('/proc/sys/kernel/modules_disabled') === '1',
  userNamespaces: unshareWorks(),
  packagedLoader: loaderPresent,
  packagedObject: objectPresent,
  observationCanLoad: canLoad,
  enforcement: 'designed-only (DESIGN.md) — nothing in this package blocks, drops, or mediates at the kernel boundary',
};

console.log(JSON.stringify(state, null, 2));
process.exit(canLoad ? 0 : 3);
