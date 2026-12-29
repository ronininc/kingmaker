# Ability forge: plain requirement to a GATED ability proposal

Date: 2026-12-29. Code: `lib/ability-forge.mjs`, `test/ability-forge.test.mjs`.
Plan item: `docs/LOCAL-STACK-GAP-PLAN.md` section 2, item 1.

## What it does

`forgeAbility` runs one fail-closed loop:

1. **Requirement** — plain words are checked (not empty, at most 4,000 characters, privacy screen). A flagged
   requirement is rejected before any model call.
2. **Draft** — the caller supplies method text (`draft`), a draft function, or a model callback (`complete`) that
   gets `draftAbilityMethod`. The draft must parse with `parseMethodFile` and its id/version must be safe file names.
   A model-drafted method may only use `DRAFT_STEP_TYPES`.
3. **Screens** — `buildAbilityBundle` (shared with `proposeAbility`) runs the existing privacy, corpus, input-default
   and rights screens. A refused method returns `kept-local` and never reaches the Oracle or the outbox.
4. **Oracle** — `reviewProposal` runs the existing checks on the exact proposed text: schema, integrity, privacy
   rescreen, rights, parse, Armor lexical scan, REA, and the isolated method-conductor test. Any failed check returns
   `rejected`; nothing is written to state.
5. **GATED proposal** — `proposeAbility` writes the proposal to `<state>/fleet/outbox/`. The result has
   `status: 'gated'`, the bundle, the Oracle evidence, and `gates.approved: false`, `gates.accepted: false`,
   `graduated: false`. The owner still signs the release with the owner ability-approve key.

The loop never calls `approveAbility`, `acceptAbilityRelease` or `createSkillFolder` for a drafted ability.

## Local skill mint gap

`reviewSkillMint` only mints release-reviewed catalog method ids (`METHOD_IDS`). A newly drafted ability has no
independent local reviewer, so `forgeAbility` returns `localSkillMint: { status: 'blocked', reason:
'INDEPENDENT_LOCAL_REVIEW_REQUIRED' }` instead of faking a review. `mintReviewedCatalogSkill(state, methodId)` is the
only local skill mint and it delegates to the same `reviewSkillMint` + `createSkillFolder` path.

## API

```js
const r = await forgeAbility({ state, requirement, draft, rights, reasoner, toolRunner });
// r.status: 'gated' | 'kept-local' | 'rejected'
// gated: r.bundle, r.evidence, r.gates, r.localSkillMint, r.graduated === false
```

`draftAbilityMethod({ requirement, complete })` and `mintReviewedCatalogSkill(state, methodId)` are exported too.

## CLI

Code: `lib/ability-cli.mjs`, wired as `kingmaker ability …` in `lib/cli.mjs`. Tests: `test/ability-cli.test.mjs`.

```bash
kingmaker ability forge "<requirement>" [--draft <file|->] [--rights <file>] [--model NAME] [--json]
kingmaker ability mint-skill <method-id> [--json]
kingmaker ability gap [--json]
```

- **forge** — the draft comes from `--draft <file>` (or `-` for stdin). Without `--draft`, the local model drafts it.
  `--rights <file>` is required and holds one JSON object; only the owner asserts rights:
  `{ "source": "own-work", "attested": true, "testInput": { "prompt": "…", "expect": "…" } }`. The local model is
  also the `reasoner` for the Oracle's isolated test unless a test injects one. Exit **0** only for `gated`; `rejected`
  and `kept-local` exit **1**; bad usage exits **2**. `--json` prints the whole result. The CLI never approves,
  accepts or graduates anything; a gated result only writes the outbox proposal.
- **mint-skill** — calls `mintReviewedCatalogSkill`; only a release-reviewed catalog method id is minted, anything
  else exits 1 with the refusal and flags.
- **gap** — prints `localSkillMintGap()` (`INDEPENDENT_LOCAL_REVIEW_REQUIRED`).

## What is proven where

`node --test test/ability-forge.test.mjs test/ability-cli.test.mjs` with the pinned Armor bundle: a valid requirement + draft reaches a GATED
proposal with passing Oracle evidence, an outbox proposal, and no accepted ability, acceptance receipt or skill; a
failed isolated test rejects with no proposal; bad/private requirements, an unparseable draft, a bad id, missing
consent and missing rights all fail closed; a model callback can draft, and invalid model output is refused;
catalog skill mint works and an unknown id is refused.

The CLI test also proves the command wiring: `kingmaker ability gap --json` and the usage exit for `kingmaker ability
forge`, plus the file-based forge, rejections, `mint-skill` and `gap` paths.

Not changed: the owner approval boundary and the release/accept path are the same as before. This loop does not
publish anything and transmits nothing.
