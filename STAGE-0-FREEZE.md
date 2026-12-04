# STAGE 0 — CONVERGENCE FREEZE RECORD

**Frozen:** 2026-10-27 15:46 MST (22:46 UTC), VM (hatch), by the Muse build lane.
**Scope of this record:** the freeze-recording act of Stage 0 (PIPELINE.md §Stage 0,
"FIRST EXECUTABLE STAGE": *freeze-record the merged tree (hash + inventory), fold the
public v4 armor line into the record*). Every number below was **measured on this
machine at freeze time** with `git` / `sha256sum` / the manifest method in §2 —
nothing was copied from the pipeline doc or any earlier report without re-measuring.

**Stage 0 gate status: OPEN.** This record freezes what exists. The code fold and the
convergence acceptance batteries named in PIPELINE.md Stage 0 (merged-geometry
batteries + public battery against the in-unit copy + cross-line round-trip +
fresh-install/reboot daemon proof) **have not been run as a gate** — the doc's own
status for the fold + acceptance is DESIGNED, and the measurements in §4 show the
two armor lines are **not yet byte-converged**. No PASS is claimed.

---

## 1. DISCREPANCIES — DOC vs DISK (headline items)

- **D1 — The production armor tree named in the doc is not on this machine.**
  `~/workspace/scripture-armor` does not exist. The production commit
  `a4e13f0855c9481aa96140ae475ecfc4b47eae30` (public repo `ronininc/scripture-armor`
  production main, per PIPELINE.md) exists in **no** git repository on this VM
  (every top-level `~/workspace/*` git repo was probed with `git cat-file`).
  The public v4 line is represented locally only by `scripture-armor-v2`
  (§3.3, HEAD `c532821`, version 1.1.1, **no git remote configured**) and
  `armor-push-staging` (§3.4, no git). Whether `scripture-armor-v2@c532821` is
  byte-identical to production `a4e13f08` is **UNVERIFIED** — it cannot be
  verified from this VM.
- **D2 — The kingmaker-4.4 HEAD is not the commit earlier records call final.**
  The repo sits on branch `k-office-slice1` at `24cdac8…` (K Office Slice 1),
  not `adf04b96…`. Its working tree is **not clean**: `BUILD-LOG.md` modified;
  untracked `INSTALLER-LAUNCHER-PREP.md`, `kingmaker-4.4-merged-tree.tar.gz`,
  `work/payload-bake/transfer/`. This freeze records the tree **as it stands**,
  dirt named, not tidied.
- **D3 — The two armor lines are NOT byte-converged (measured, §4).**
  The merged tree's bundled armor (`merged-tree/scripture-armor/`, 156 files)
  differs from the public-line tree (`scripture-armor-v2`, 82 files): 24 common
  files differ in content, including `armor.mjs` itself
  (in-unit `ea2ff10e…` vs public-line `d5365c48…`) and `vaultd.mjs`.
  The fold the doc describes as Stage 0's build has **not** produced one
  converged armor; what exists is two measured, different trees.
- **D4 — RESOLVED during this freeze: the payload tar is the re-baked payload,
  not the original bake.** `work/payload-bake/kingmaker-payload.tar` measures
  26,327,040 B / sha256 `7bbe9b5f…`, superseding the original bake of record
  (26,306,560 B / `ded79898…`, which pinned the pre-fix armor-native). The
  re-bake commit `04a72bb` ("Payload re-bake: F2-fixed armor-native baked in")
  is present in the repo, and this freeze verified by direct extraction that
  the tar's `sol-ghost/lib/armor-native.mjs` is the F2-fixed `a6e136c4…`.
  Measured state and records agree.

---

## 2. MEASUREMENT METHOD

- Git HEAD: `git log -1 --format=%H` in the tree's own repo (a subtree of another
  repo is marked as such, with the parent HEAD).
- Tree content hash ("manifest sha256"): every regular file under the tree
  (`.git` excluded), paths sorted, `sha256sum` per file, the resulting list
  hashed with `sha256sum`. Reproducible command shape:
  `find . -path ./.git -prune -o -type f -print | sort` → per-file sha256 → sha256.
- File counts: files in that same enumeration (`.git` excluded).
- Versions: read from the tree's own `package.json` at freeze time.

---

## 3. FROZEN TREES (all values measured 2026-10-27)

### 3.1 Kingmaker 4.4 repo — `~/workspace/kingmaker-4.4`
| Field | Value |
|---|---|
| Git HEAD | `24cdac82a8330d83a44eee41cd0a27e2b31e2c72` |
| Branch | `k-office-slice1` |
| HEAD subject | "K Office Slice 1 (Phase 8): seat registry, seat tokens, MCP wiring" (2026-10-27 07:38 UTC) |
| Working tree | NOT clean — M `BUILD-LOG.md`; untracked: `INSTALLER-LAUNCHER-PREP.md`, `kingmaker-4.4-merged-tree.tar.gz`, `work/payload-bake/transfer/` |
| Files (whole tree, .git excl.) | 3,061 (2,693 git-tracked) |
| Tree manifest sha256 | `b1117d448c0017c3d80817042b877cc51d7254851b5867aca7adecfd9cc0df22` |
| Version | `kingmaker` **4.4.0** (merged-tree package.json) |
| Payload tar on disk | `work/payload-bake/kingmaker-payload.tar` — 26,327,040 B, sha256 `7bbe9b5ff7cf28d540dea223f4be760b6c912acb4c7d50873043fca8aca6fe76` — the re-baked payload of record (see D4); in-tar `sol-ghost/lib/armor-native.mjs` verified `a6e136c4…` by extraction |
| Merged-tree tarball (untracked) | `kingmaker-4.4-merged-tree.tar.gz` — 18,632,863 B, sha256 `5b9a8525c809af17a61cb0fb4bfe57c2ab34118567a8cdef45dcc880662d3cc2` |

### 3.2 Merged tree (Stage 0 input a) — `~/workspace/kingmaker-4.4/work/merged-tree`
Tracked inside the kingmaker-4.4 repo (no own `.git`); 2,299 git-tracked files.
| Field | Value |
|---|---|
| Files on disk | 2,319 |
| Tree manifest sha256 | `7deedced0ed96c25a38f457657b6f97d3ac04475af7f332a49f8207464bd6693` |
| Version | `kingmaker` **4.4.0** |
| Bundled armor subtree | `scripture-armor/` — 156 files, manifest sha256 `17037a3b42d8f120d12e53f048ef2072f453437596e21a109761a05b803df70c`, package version **1.1.1** |
| Bundled `scripture-armor/armor.mjs` | sha256 `ea2ff10eea605debcfca03c854ed02daa6c202c8e6133805afd448573d2ff61e` |
| Bundled `scripture-armor/vaultd.mjs` | sha256 `f5457278e0ece06eaa094091cb8e2398d7f91373d622da70c1ee246395e27147` |

**Engine armor trio (in the merged tree):**
| File | Path (relative to merged-tree) | sha256 |
|---|---|---|
| `armor-native.mjs` | `lib/armor-native.mjs` | `a6e136c45b770d5fbb31e089bd74aa7c978b6c52363b148215e3b706d929474e` |
| `armor-egress.mjs` | `lib/armor-egress.mjs` | `23181d39e245fb36cc72fe49918f1a14d1647a46842d9e131e64a95337112ca1` |
| `armor-bridge.mjs` | `surface/kernel/armor-bridge.mjs` | `b098ab487ed94fad958688d61f768c837467fa6eab8eac0df2692f796419e4e3` |

### 3.3 Public armor line, local working tree — `~/workspace/scripture-armor-v2`
(The tree the house lanes build/test against; the production-repo checkout named
in the doc is absent — see D1.)
| Field | Value |
|---|---|
| Git HEAD | `c53282112bbe893ad18279e775ecd6e957aa47e5` |
| Branch / remote | `main` / **no remote configured** |
| HEAD subject | "G10: one aggregate test command — npm test runs every suite…" (2026-10-27 02:28 UTC) |
| Working tree | 1 untracked file: `PUSH-TO-PRODUCTION-2-2026-10-26.md` |
| Files | 82 |
| Tree manifest sha256 | `4920f6a1cf5f059ce4dab34e76e2a8b241f73b598fcfc8205b62c4ef99767431` |
| Version | `scripture-armor` **1.1.1** (Apache-2.0) |
| `armor.mjs` | sha256 `d5365c48e93488090136a2f5ba860209936eeae7f043eb9a45545c38f71f2365` |
| `vaultd.mjs` | sha256 `c85289bab4a8c1f50e82e77b690cd6617b0d330f6f6e84a120585ccf510400df` |
| Relation to production `a4e13f08` | **UNVERIFIED** (D1) |

### 3.4 Armor push staging — `~/workspace/armor-push-staging`
| Field | Value |
|---|---|
| Git | none |
| Files | 12 |
| Tree manifest sha256 | `df95870b09626783dfb2c41e4d9d49084ff8ca23f09598b6fe8d6aa71e95864c` |
| Version | `scripture-armor` **1.1.1** |
| `armor.mjs` | sha256 `d5365c48e93488090136a2f5ba860209936eeae7f043eb9a45545c38f71f2365` — **byte-identical to §3.3's `armor.mjs`** (measured cross-tie: the push staging carries the v2 tree's armor core) |

### 3.5 Standalone armor tree — `~/workspace/scripture-armor-standalone`
(The tree the VM `scripture-vaultd` service runs from.)
| Field | Value |
|---|---|
| Git | none |
| Files | 13 |
| Tree manifest sha256 | `6d7734eefd7bb9b6b85503a5eee321b547d0d63de9a89aa06061a5f2a998db18` |
| Version | `scripture-armor` **1.0.0** (Apache-2.0) |
| `armor.mjs` | sha256 `712dc3ca3c0e4154cecf753f5118a5b893d1a6bf0ea011a05b9007a995b2d70e` |
| `vaultd.mjs` | sha256 `d68eca69e849f54e6b5e3282346672766f615b77c559625d924452f64268ae0b` |

---

## 4. THE FOLD, AS RECORDED (public v4 line → merged geometry)

Folding the public line into this record means the following measured relations —
not an assumption of convergence:

1. **Push staging ≡ v2 core:** `armor-push-staging/armor.mjs` and
   `scripture-armor-v2/armor.mjs` are byte-identical (`d5365c48…`).
2. **In-unit copy ≠ public line:** `merged-tree/scripture-armor/` vs
   `scripture-armor-v2/` — 24 common files differ, including `armor.mjs`,
   `vaultd.mjs`, `airlock.mjs`, `launch.mjs`, `scan.mjs`, `package.json`,
   `README.md`, two v2 test runners, and 14 sealed test fixtures. The in-unit
   subtree also carries 74 files the v2 tree does not (harness/ geometry etc.,
   156 vs 82 files total).
3. **Engine trio is folded against the in-unit copy**, with its own hashes (§3.2);
   `lib/armor-native.mjs` measures `a6e136c4…`.
4. **Standalone line is a third, older cut:** version 1.0.0, distinct `armor.mjs`
   and `vaultd.mjs` hashes from both trees above. It is the running daemon's
   tree, frozen here as-is.

**Consequence for later stages:** Stages 1–7 must name which armor they build
against — §3.2 (in-unit), §3.3 (public line), or §3.5 (standalone) — because this
freeze proves they are three different byte sets today. Closing that gap is the
remaining Stage 0 build (fold + acceptance batteries), still DESIGNED per
PIPELINE.md, gate OPEN.

---

## 5. WHAT THIS FREEZE DOES NOT DO

- No code was folded, patched, or re-pointed in this pass.
- No batteries were run; no cross-line wrap/open round-trip was performed;
  no install/reboot daemon proof was run.
- Nothing was pushed anywhere. The production-repo identity of the public line
  (D1) can only be settled with a route to `ronininc/scripture-armor` —
  owner-side GitHub access or the Mac's `gh`.

*End of Stage 0 freeze record. Frozen means measured and named — not converged,
not proven. The gate stays OPEN until the fold and its batteries actually run.*
