// km_observe.bpf.c — Kingmaker kernel lane, first component: OBSERVATION only.
//
// Two tracepoint counters fed to userspace through a BPF array map:
//   slot 0 — execve() entries (process execution, the audit chain's ground truth)
//   slot 1 — connect() entries (egress attempts, seen below userspace)
//
// This program makes no decision and blocks nothing. Enforcement (BPF-LSM
// mediation, egress policy in tc/XDP) is designed in DESIGN.md and is NOT in
// this component. The kernel requires a GPL-compatible license declaration
// for the map helpers used here; that declaration is the kernel's rule for
// any program of this kind and is flagged in SURFACE-AUDIT.md as a licensing
// consideration for the lane's own record.

#include <linux/bpf.h>
#include <bpf/bpf_helpers.h>

struct {
    __uint(type, BPF_MAP_TYPE_ARRAY);
    __uint(max_entries, 4);
    __type(key, __u32);
    __type(value, __u64);
} km_counters SEC(".maps");

static __always_inline void bump(__u32 slot) {
    __u64 *v = bpf_map_lookup_elem(&km_counters, &slot);
    if (v) __sync_fetch_and_add(v, 1);
}

// The syscall tracepoint context (the raw syscalls trace format: common
// fields padded to 8 bytes, then the syscall number, then the args).
struct sys_enter_ctx {
    __u64 _pad;
    long id;
    unsigned long args[6];
};

SEC("tracepoint/syscalls/sys_enter_execve")
int km_count_execve(struct sys_enter_ctx *ctx) {
    (void)ctx;
    bump(0);
    return 0;
}

SEC("tracepoint/syscalls/sys_enter_connect")
int km_count_connect(struct sys_enter_ctx *ctx) {
    (void)ctx;
    bump(1);
    return 0;
}

char LICENSE[] SEC("license") = "GPL";
