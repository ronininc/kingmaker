# README-vs-code audit — group G5 (Solomon/TSS and misc tools)

Date: 2026-12-27. Read-only. No repo files were changed.

## Result: BLOCKED — none of the 12 repos could be read

This audit agent was spawned without the GitHub integration tools (`run_integration_tools`, `GITHUB_RUN_GRAPH_QL_QUERY`, `GITHUB_GET_A_TREE`, `GITHUB_GET_RAW_REPOSITORY_CONTENT`, etc. are not in this subagent's tool list). It only has shell, local file, web fetch and web search tools.

Checks made in this environment:

- `env | grep -iE 'github|gh_|token'` → no GitHub token or credential variables set.
- `curl https://api.github.com/repos/ronininc/TSS` → HTTP 404.
- `curl https://raw.githubusercontent.com/ronininc/TSS/main/README.md` → HTTP 404.
- `curl https://api.github.com/repos/ronininc/hermes` → HTTP 404.
- `curl https://github.com/ronininc/TSS` → HTTP 404.
- `read_url https://github.com/ronininc/TSS` → HTTP 404.
- No local clone of these repos exists in this chat workspace (only `kingmaker`).

All 12 repos are marked **private** in the owner's repo listing, so unauthenticated requests answer 404. Without the GitHub connector, neither the README nor the file tree can be fetched.

## Per-repo status

The visibility, archive flag and default branch below come from the parent's GraphQL repo listing (`user(login:"ronininc") repositories`). Nothing about README content or code was read.

| Repo | Known metadata (from repo listing) | Verdict | Evidence |
|---|---|---|---|
| TSS | private, not archived, default `main`; description "this is the Solomon core system"; last push 2026-12-27 | NO-ACCESS (blocked) | all unauthenticated reads HTTP 404; no token; no clone |
| hermes | private, not archived, default `main`; description "hermes setup for orsolu"; last push 2026-07-13 | NO-ACCESS (blocked) | same; no read attempted beyond API 404 |
| Solomon | private, **archived**, `defaultBranchRef: null`; last push 2026-05-05 | NO-ACCESS (blocked); also no default branch recorded | listing shows `defaultBranchRef: null`; not read |
| solomon-releases | private, **archived**, default `main`; description "Public release-only distribution assets for Solomon controlled releases." | NO-ACCESS (blocked) | not read |
| ARTEX | private, not archived, default `main`; no description | NO-ACCESS (blocked) | not read |
| Overload | private, not archived, default `main`; no description | NO-ACCESS (blocked) | not read |
| case-plug | private, not archived, default `main`; no description | NO-ACCESS (blocked) | not read |
| case-plug-app | private, not archived, default `main`; no description | NO-ACCESS (blocked) | not read |
| halcyon | private, not archived, default `main`; no description | NO-ACCESS (blocked) | not read |
| offline-augment | private, not archived, default `main`; no description | NO-ACCESS (blocked) | not read |
| octopus-si-os | private, not archived, default `main`; description "Private Ronin working copy of MIT-licensed Octopus OS (upstream: miuuyy/Octopus-SI-OS)." | NO-ACCESS (blocked) | Ronin copy not readable; upstream is a different tree and was not compared |
| v8-icu-bounds | private, not archived, default `main`; no description | NO-ACCESS (blocked) | not read |

## What would unblock this group

Re-run this group from an agent that has the GitHub integration tools for account `ronininc` (label `ronininc`), or give the agent a credential. Then: fetch default-branch README (text/byteSize), recursive tree, sample key files, and apply verdicts MATCHES / PARTIAL / MISMATCH / UNCLEAR / NO-README / NO-DEFAULT-BRANCH.

No claims about these repos' README design or code are made here.
