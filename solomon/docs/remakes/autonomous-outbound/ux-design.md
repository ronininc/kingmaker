# Outbound morning batch and Stop: UX and visual design (remake belt, DESIGNER stage)

Date: 2026-10-05. Companion to `architecture.md`. **UI build is slice 2.** Slice 1 ships no UI, routes or voice.

## 1. Lock compliance: what this extends

- **Default surface stays `EvidenceMachine`.** This is a *program takeover*. It shows only while the owner has the outreach batch open, and the next answer or Exit ends it. That matches the `BriefingMachine` precedent (`DecisionConsoleOrbAnswer.tsx:207-216`, `data-machine-board="briefing"`). It is not a board for general answers. Because CLAUDE.md lists the takeovers by name, the operator should add "Outreach (only while the batch is open)" to that list when slice 2 lands.
- **Geometry is reused from `EvidenceMachine`:** a ring of up to 8 tiles around the PRIMARY OPERATIONS panel, overflow rails, and connector lines (solid = included, dashed red = held out). Primitives come only from `Machine.tsx`: `MachineRoot layer="evidence"`, `MachineFrame`, `MachinePanel`, `MachineBar`, `FeedTile`, `Bracket`, `MachineProgress`, `MachineStatus`, `MachineTag`. Tokens come from `machine.css`. No `EngineCockpitBoard`/`EvidenceStage`/`ConcurrentTurnTiles`.
- **The view math is a pure `*View.ts`,** in the style of `featureWatchView.ts`: a defensive parse, no React, no fetch. Live state arrives over SSE (`/api/outbound/events`) like `FeatureWatchCard`, with no polling.
- The engine bar, the workflow map and machineMode are untouched.

## 2. Flow (owner's morning)

1. **05:45 America/Phoenix.** The daily job stages the batch (architecture §5.7). Nothing is spoken.
2. **Status brief** ("what do we got going on") gains one card, `OUTREACH · 12 READY · 5 HELD`. Solomon says: "Twelve outreach emails are ready for Send All. Five were held back."
3. **"Show me today's outreach"** opens the `OutboundBatchMachine` takeover. Warm replies take the lead seat first.
4. **Review.** Tapping a tile (or arrow keys plus Enter) shows the full draft, footer included, in the panel's paper row. **Drop** removes an item, re-freezes the batch and shows the new hash.
5. **Send All** flips the panel to `SEND EXACTLY THESE 12 · BATCH 3F9A12C4 · [Confirm] [Cancel]`. Confirm posts `{batchId, manifestHash}`. The state becomes APPROVED/LOCKED, and the panel says nothing was transmitted.
6. **All day,** the Outbound pill shows ARMED. **Stop** is one tap, always visible, with no confirmation.

## 3. View model: `app/src/machine/outboundBatchView.ts` (pure)

```ts
export interface OutboundSnapshotWire { schema: 'outbound-v1'; control: { state: 'ARMED' | 'STOPPED' | 'TRIPPED'; reason: string; changedBy: string; changedAt: string };
  batch: null | { batchId: string; preparedFor: string; status: string; manifestHash: string; items: WireItem[]; screenedOut: WireHeld[]; totals: WireReceipt; approvedBy: string | null; approvedAt: string | null };
  stop: { tripped: boolean; reason: string | null; bounce: { numerator: number; denominator: number } };
  tests: Array<{ segmentId: string; sent: number; testVolume: number; verdict: string; rule: string | null }>; expiredYesterday: number }
export type OutboundBoardState = 'empty' | 'ready' | 'blocked' | 'approved' | 'stopped' | 'tripped';
export interface OutboundBatchView {
  state: OutboundBoardState;
  head: { left: string; legend: string; center: string; right: string };
  bar: { text: string; variant: 'plain' | 'paper' | 'alert' | 'solid-alert' };
  tiles: Array<{ key: string; label: string; text: string; stamp: string; tone: 'support' | 'contradict' | 'neutral'; isLead: boolean; inBatch: boolean; dimmed: boolean }>;
  rows: Array<{ label: 'COST' | 'EXPECTED' | 'TEST' | 'DELIVERABILITY' | 'SCHEDULE'; text: string; tone: 'dim' | 'ok' | 'alert' }>;
  focus: { key: string; label: string; text: string } | null;     // the full draft, footer included
  progress: { label: string; value: number };                      // test volume sent / declared
  sendAll: { visible: boolean; enabled: boolean; label: string; manifestHash: string | null; why: string | null };
  drop: { enabled: boolean };
  stop: { action: 'stop' | 'rearm'; readback: string | null };
  footer: Array<{ text: string; tone: 'dim' | 'ok' | 'alert' | 'live' }>;
  spoken: string;
}
export function parseOutboundSnapshot(raw: unknown): OutboundSnapshotWire | null;   // unknown shape → null → 'empty'
export function toOutboundBatchView(s: OutboundSnapshotWire | null, ui: { selectedKey?: string | null }): OutboundBatchView;
export function toOutboundPillView(s: OutboundSnapshotWire | null): { status: 'ARMED' | 'STOPPED' | 'TRIPPED'; tone: 'live' | 'plain' | 'alert'; action: 'stop' | 'rearm' };
```
`WireItem`, `WireHeld` and `WireReceipt` mirror `OutreachItem`, `screenedOut` and `totals` (architecture §5.4), each field read defensively. Precedence (one alert-family bar at a time, per machine.css): **tripped > stopped > blocked > approved > ready > empty.** Every rate row shows numerator/denominator (`2/9`), never a bare percentage.

## 4. States

| State | When | Status bar | Tiles | Send All | Stop / Re-arm | Spoken |
|---|---|---|---|---|---|---|
| empty | no live batch | plain `NO BATCH TODAY` | held-out tiles only (right rail), or none | hidden | Stop if ARMED | "Nothing to send today. 14 found, none verified deliverable." |
| ready | STAGED | plain `READY · SEND ALL 12 · 3F9A12C4` | included tiles solid, held-out tiles dashed red | enabled | Stop | "Twelve ready, five held. Say send all to hear the batch." |
| blocked | BLOCKED_COMPLIANCE | alert (hatched) `BLOCKED · POSTAL ADDRESS NOT SET` | as ready | disabled, `why` shown | Stop | "The batch can't be approved: your postal address isn't set." |
| approved / locked | APPROVED | paper `APPROVED · LOCKED · ROBBIE 07:42` | stamped with mailbox and slot; Drop off | hidden | Stop | "Approved. Nothing has been sent yet." |
| stopped | control STOPPED | alert (hatched) `OUTBOUND STOPPED · QUEUE KEPT` | dimmed to 45% | disabled | Re-arm… | "Outbound is stopped. Your queue is kept." |
| tripped | control TRIPPED | **solid-alert** `STOP · BOUNCE 24/50 = 48% > 3%` | bounced tiles dashed red | hidden | Re-arm… with readback | "I stopped outbound: 24 of the last 50 bounced." |

## 5. Visual (Machine style)

```
┌ SOLOMON · OUTREACH ───────────── BATCH 3F9A12C4 · TUE 6 OCT ─────────────── 12 IN · 5 HELD ┐
│ tile = recipient · solid = in batch · dashed red = held out                                │
│ ┌BOOKING REPLY┐(amber bracket)   ┌Acme HVAC┐        ┌Bravo Plumb┐      ┊ ┌PATTERN GUESS┐  │
│ │Re: Thursday │                  │Subject…  │        │Subject…   │      ┊ │info@charlie │  │
│ └robbie@ 09:00┘─────┐   ┌────────└ops@ 09:00┘   ┌────└robbie@ 09:05┘    ┊ └─UNVERIFIED──┘  │
│                ┌────▼───▼──── PRIMARY OPERATIONS ·········▼──┐  - - - - -┊ ┌UNSUBSCRIBED─┐  │
│  ┌Delta…┐      │ READY · SEND ALL 12 · 3F9A12C4             │            ┊ │bob@echo     │  │
│  └──────┘      │ COST  1 LEAD RUN · 14 VERIFIES · $0.04 · 0 MODEL CALLS  ┊ └─────────────┘  │
│  ┌Echo…┐       │ EXPECTED  HVAC-PHX 2/9 REPLIED · $1,500 / 10 SENDS      ┊ ┌RECENT 30D───┐  │
│  └─────┘       │ TEST  18/40 · BOUNCE 0/18 · KILL AT >3% / <2% REPLY     ┊ └─────────────┘  │
│                │ DELIVERABILITY  TRAILING 1/34 · STOP AT 3 OR >3%       │                  │
│                │ ▓ paper row: full draft of the selected tile, footer ▓ │                  │
│                │ [▒▒▒▒▒▒▒░░░░ TEST 18/40]   [ SEND ALL 12 ▸ ]  [ DROP ] │                  │
│                └─────────────────────────────────────────────────────────┘                 │
├──── NOTHING TRANSMITTED · APPROVAL IS NOT A SEND ──── [■ STOP OUTBOUND] ──── [✕ EXIT] ─────┤
```

- **Tiles** are `FeedTile` in text mode (the `m-tile--doc` look). Caption: business · segment. Stamp: mailbox · slot. The lead seat (top-left, amber `Bracket`) goes to the warmest item: the first BOOKING_REPLY, otherwise the first item.
- **Held-out tiles** use `tone="contradict"`. Their stamp is the screen reason in caps, so the owner sees what was *not* sent and why.
- **Outbound pill** (`OutboundPill.tsx`): a `MachineTag` with name `OUTBOUND`, status ARMED (live/amber) / STOPPED / TRIPPED (alert), and one `m-btn` labelled `■ Stop` or `Re-arm…`. It is fixed bottom-right (`right:16, bottom:16`, z 44), mounted beside `FeatureWatchCard` in `App.tsx`, and hidden while outbound has never been configured. ControlSurfaceDock **Stand down** also stops outbound. This is one-way: re-arming the dock never re-arms outbound.
- **New CSS:** add only `.machine .m-btn--alert` (border and text in `--m-alert`) to `machine.css`, for Stop.

## 6. Voice

| Say | Effect | Confirmation |
|---|---|---|
| "show me today's outreach", "what's in the outreach batch" | opens the takeover | none (read) |
| "send all" (board open), "send the outreach batch", "approve the outreach batch" | reads back count, mailboxes, first slot and hash prefix | "go ahead" approves the **hash that was read back** |
| "drop number 3", "drop Acme" | re-freezes and reads the new count and hash | none (local; invalidates any pending readback) |
| "why is Bravo held?" | reads the screen reason | none |
| "stop outreach", "stop outbound", "stop all sending" | STOPPED immediately; then offers the CRM leg via the existing "stop the revenue workflow" write | none for the local stop |
| "re-arm outreach" | reads the trip reason aloud, then asks for "go ahead" | readback + go ahead |

Collisions avoided: "approve the revenue/approval/wholesale batch" and "stop the revenue workflow" already route to the CRM (`crm-engines.ts:218-219`), so every new phrase says *outreach/outbound*. Bare "send all" works only while the board is open. Otherwise Solomon asks "Send all of what?". In slice 2, the existing revenue-workflow stop also runs the local `stopOutbound` first.

## 7. Honesty and accessibility rules
Every figure has a source, and every rate row shows numerator/denominator. "Approved" never reads as "sent": the footer says so in every state from APPROVED onward. Tiles are keyboard-reachable (`role=button`, Enter or Space) through `FeedTile` activation, and the status bar uses `role=status`.

## 8. Slice 2 build list and tests
Files: `app/src/machine/outboundBatchView.ts`, `OutboundBatchMachine.tsx`, `OutboundPill.tsx`, a takeover branch in `DecisionConsoleOrbAnswer.tsx` after the briefing branch (`data-machine-board="outbound-batch"`), the pill mount in `App.tsx`, and `.m-btn--alert` in `machine.css`.

Script `test:outbound-batch-view` (`tests/outbound-batch-view/run.ts`), 9 checks. **V01** the 6 states map to bars plain/plain/alert/paper/alert/solid-alert. **V02** never more than one alert-family bar. **V03** `sendAll.enabled` only in ready, with `manifestHash` equal to the snapshot's. **V04** approved: Drop disabled, footer contains "nothing transmitted". **V05** the lead tile is the BOOKING_REPLY when present. **V06** held-out tiles are `contradict` with a reason stamp. **V07** the EXPECTED row reads `2/9`. **V08** a malformed snapshot gives `empty` without throwing. **V09** the tripped spoken line contains `24/50`. Also add **ML-06** to `tests/machine-board-lock`: `OutboundBatchMachine.tsx` imports from `./Machine` and never imports `EngineCockpitBoard|EvidenceStage|ConcurrentTurnTiles`. ML-01 to ML-05 stay unchanged (6/6).
