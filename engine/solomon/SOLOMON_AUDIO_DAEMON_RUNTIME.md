# Solomon Audio Daemon Runtime Doctrine

Status: canonical runtime requirement
Scope: orb interface, background daemon, Bluetooth audio, external microphones, crowded-environment voice isolation, overheard-context governance

## Verdict

The Solomon orb cannot be treated as a normal text interface with optional voice input.

The orb requires a persistent audio daemon capable of listening, filtering, identifying, and governing audio context before any command or contextual memory enters Solomon.

The background daemon is not optional.

---

## Core Rule

Solomon must support two audio modes:

1. Addressed Command Mode
2. Ambient Context Mode

### Addressed Command Mode

The user intentionally addresses Solomon by wake phrase, push-to-talk, trusted gesture, hardware button, or authenticated proximity.

Solomon may then interpret the speech as a possible command, subject to governance and approval gates.

### Ambient Context Mode

Solomon may overhear useful context while not directly addressed, but it may only use that information as low-authority contextual signal unless later confirmed, repeated, or explicitly promoted by the authorized user.

Ambient context may influence suggestions.

Ambient context may not execute actions.

Ambient context may not create irreversible records without governance.

---

## Background Daemon Requirement

Solomon must include a background daemon responsible for:

- audio device discovery
- Bluetooth microphone support
- external microphone support
- audio source ranking
- wake phrase detection
- voice activity detection
- speaker identification
- noise suppression
- voice isolation
- ambient context capture
- privacy/governance enforcement
- local-first processing where possible
- audit-safe context promotion

The daemon must survive normal app navigation.

The daemon must degrade gracefully when hardware or permissions are unavailable.

---

## Supported Audio Sources

Solomon must support, at minimum:

- built-in device microphone
- Bluetooth headset microphone
- Bluetooth lapel microphone
- USB microphone
- vehicle microphone array
- desktop microphone
- room/node microphone array

Solomon must not assume a single mic.

Solomon must rank audio inputs by quality, stability, proximity, trust, and signal clarity.

---

## Voice Isolation Requirement

The audio daemon must be designed for crowded environments.

Target environments include:

- restaurants
- shops
- kitchens
- vehicles
- public spaces
- work floors
- events
- multi-speaker rooms

Required capabilities:

- noise suppression
- echo cancellation
- voice activity detection
- speaker diarization
- enrolled-speaker matching
- confidence scoring
- wake phrase confidence
- command confidence
- fallback confirmation prompts

If confidence is low, Solomon must ask for confirmation instead of acting.

---

## Speaker Identity Requirement

Solomon must distinguish:

- authorized user
- known team member
- unknown speaker
- background speaker
- likely false activation

The daemon must attach confidence to speaker identity.

Example:

`authorizedUserConfidence: 0.91`

No high-risk action may proceed from unidentified or low-confidence speech.

---

## Ambient Context Governance

Solomon may overhear useful information, but overheard information is not automatically truth.

Ambient context must be classified as:

- OBSERVED_AUDIO_SIGNAL
- POSSIBLE_BUSINESS_CONTEXT
- POSSIBLE_CUSTOMER_CONTEXT
- POSSIBLE_TASK_CONTEXT
- POSSIBLE_RISK_SIGNAL
- UNKNOWN_BACKGROUND_SPEECH

Ambient context must carry:

- confidence
- speaker identity if known
- timestamp
- source device
- whether Solomon was directly addressed
- whether the information was confirmed
- allowed retention level

---

## Ambient Context Use Rules

Allowed:

- improve near-term context
- suggest reminders
- detect possible unfinished work
- prepare a draft for confirmation
- flag possible risk
- ask the user whether to remember or act

Blocked without confirmation:

- sending messages
- charging money
- changing menus
- changing websites
- changing CRM records
- approving releases
- invoking CodeGen
- invoking fabrication
- escalating labor action
- exporting data
- creating permanent sensitive records

---

## Memory Promotion Rule

Ambient context may move through these levels:

1. Ephemeral Signal
2. Session Context
3. Suggested Memory
4. Confirmed Memory
5. Governed Business Record

Only the authorized user or valid governance flow may promote ambient information into durable record state.

---

## Privacy Rule

The daemon must fail closed.

If audio permissions, identity confidence, or governance status are unclear, Solomon may listen for wake phrase but must not store or act on content.

Solomon must make audio state visible:

- listening
- muted
- processing locally
- using Bluetooth mic
- using external mic
- ambient context paused
- command mode active

---

## Sovereign Runtime Requirement

The audio stack must be local-first.

Cloud speech, diarization, or noise suppression may accelerate performance, but must not be required for baseline operation.

If cloud services disappear, Solomon must still support:

- local wake phrase path or push-to-talk fallback
- local microphone selection
- local command capture
- local governance
- local audit
- local queueing

---

## Failure Handling

If the audio daemon cannot isolate the user:

Solomon must say:

`I heard speech, but I cannot confidently identify it as you. Please repeat or switch to push-to-talk.`

If the daemon hears useful ambient information but lacks confirmation:

Solomon must say:

`I may have heard useful context. Do you want me to use that for this task?`

---

## Final Rule

Solomon may overhear.

Solomon may learn context.

Solomon may not silently convert overheard speech into authority.

The user speaks.

The daemon filters.

Governance decides what the signal is allowed to become.
