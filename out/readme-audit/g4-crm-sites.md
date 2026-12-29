# G4 audit: CRM, company sites, lead tools — BLOCKED (no repository access)

Date: 2026-12-27. Agent: G4 subagent.

## Why this report has no verdicts

All ten repos in this group are private. This subagent session has no GitHub
integration tools and no GitHub credentials:

- `gh` is not installed; `~/.config/gh` does not exist; no GitHub token is in the environment.
- Unauthenticated GitHub API calls return 404 for each repo (for example `ronininc-crm`, `orosolu-crm`, `orosolu-org`, `Ronininc.org`).
- `raw.githubusercontent.com` works only for public repos (verified: `ronininc/kingmaker` returns 200; these are private return 404).
- `cloud_git` is bound to `ronininc/kingmaker` only and has no repo parameter.

No README or code from these repos was read. No claim below is a finding about the code.

## Repos owned (all not checked)

| Repo | Default branch (from parent's earlier listing) | Access | Verdict |
|---|---|---|---|
| ronininc-crm | main | private; 404 unauthenticated | BLOCKED |
| orosolu-crm | main | private; 404 unauthenticated | BLOCKED |
| orosolu-org | main | private; 404 unauthenticated | BLOCKED |
| Ronininc.org | main | private; 404 unauthenticated | BLOCKED |
| ronininc-site (archived) | main | private; 404 unauthenticated | BLOCKED |
| ronin-fitness | main | private; 404 unauthenticated | BLOCKED |
| ronin-flips | main | private; 404 unauthenticated | BLOCKED |
| ronin-homes | main | private; 404 unauthenticated | BLOCKED |
| pixel-owner-downloads | main | private; 404 unauthenticated | BLOCKED |
| ronin-jv-lead-engine | recovery/ronin-jv-lead-engine-2026-12-03 | private; 404 unauthenticated | BLOCKED |

## What is needed

The parent agent (which has the GitHub integration tools: `GITHUB_RUN_GRAPH_QL_QUERY`,
`GITHUB_GET_A_TREE`, `GITHUB_GET_RAW_REPOSITORY_CONTENT`) must run this group itself,
or the audit must run in a session that can reach these private repos.

Suggested per-repo method for the parent:

1. `object(expression:"<branch>:README.md") { ... on Blob { byteSize text } }` — if cut by size, use `GITHUB_GET_RAW_REPOSITORY_CONTENT` for the S3 locator and curl it.
2. `GITHUB_GET_A_TREE` recursive on the default branch to see the real file list.
3. Compare named routes, files, commands, scripts and env vars in the README with what the tree and sampled files contain.
4. Record verdict: MATCHES / PARTIAL / MISMATCH / UNCLEAR / NO-README.
