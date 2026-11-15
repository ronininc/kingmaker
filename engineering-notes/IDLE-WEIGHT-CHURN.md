# Idle weight churn scheduling (staged, not enabled)

`lib/idle-weight-churn.mjs` supplies a two-hour actual OS input-idle gate and an injected cancellable local-only worker contract. It does not train, download, admit or select weights itself. Do not wire it to the existing monthly Hugging Bay rotation (that can download models).

## Integration

Create `createMacIdleObserver({directory: paths.state})`; pass that to `createIdleWeightChurn({observe,run,busy,log})`. `run({signal,localOnly,allowDownloads})` must execute only an admitted bounded local job, honor cancellation before each operation, terminate its subprocesses on abort, and return actual evidence, not a plan marked as learning. Wire foreground busy to voice/turn/render work. Start with session lifecycle; call stop and await settled during shutdown. No CLI integration or persistent service is enabled in this commit because there is not yet a verified cancellable admitted worker wired to it.

## Behavior

- Poll every 5 seconds; require OS idle >= 2 hours and >= 2 hours continuous observations in this process. Restart conservatively restarts observation.
- App/background requests cannot manufacture or reset OS user-idle. Any decreasing HID idle, missing sensor, >3 polling-period gap (including sleep) or backwards monotonic clock resets observation and aborts active work.
- AC power required, normal memory pressure required, >=512 MiB free disk and >=256 MiB free RAM. Unknown readings fail closed. Foreground busy blocks/cancels.
- One attempt per idle episode; no retries on failing jobs in same episode. 15-minute run deadline requests cancellation.
- AbortSignal is a cancellation request, not proof of process termination. The worker adapter owns subprocess termination; `settled()` waits for exit. A noncooperative worker is an integration bug, not a stopped job.
- No filesystem cleanup, persistent settings, credential operations, downloading or daemon activation.

## Verification

16 focused tests pass on host Node, covering timing, user return, unknown activity, restart, suspension/clock discontinuity, battery and unknown power, low disk/RAM, pressure, busy foreground, run deadline, stop and worker failures. All use deterministic fake time; no two-hour real-world run or training was performed.

Live read-only probe: HIDIdleTime and AC status work on this Mac. `sysctl -n kern.memorystatus_vm_pressure_level` returns Operation not permitted, so live observer returns unknown and no work can start. No permission escalation attempted. A verified pressure provider is required before deployment; do not substitute guessed health.
