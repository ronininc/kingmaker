# Agentic Engineering — Solomon's knowledge field

**188 claims** across **8 source clusters** on how to engineer LLM agents and drive
Claude (Claude Code, the Claude Agent SDK, MCP, Agent Skills) and Codex as **governed, subordinate
brains** under Solomon's authority. Pulled from the most advanced US-first primary sources (Anthropic
and OpenAI engineering, US academic labs, and the practitioner canon), each claim verified against the
cited page.

## What this is
Solomon's plan (operator, 2026-09-02): once Solomon stands up on its own, Claude and Codex become
subordinate tools — Solomon composes the task, decides when to delegate, verifies the result through
its own proof gates, and distills what it learns into local skills. This field is the *understanding*
that makes that delegation good: task design, context engineering, prompting, tool/skill design,
single- vs multi-agent structure, verification and evals, cost/compute, and security.

The synthesized playbook is [`docs/AGENTIC_ENGINEERING_DOCTRINE.md`](../../docs/AGENTIC_ENGINEERING_DOCTRINE.md).

## Clusters
- **academic** — 22 claims ([claims.json](academic/claims.json), [SOURCES.md](academic/SOURCES.md))
- **anthropic** — 28 claims ([claims.json](anthropic/claims.json), [SOURCES.md](anthropic/SOURCES.md))
- **coding-agents** — 22 claims ([claims.json](coding-agents/claims.json), [SOURCES.md](coding-agents/SOURCES.md))
- **evals-reliability** — 30 claims ([claims.json](evals-reliability/claims.json), [SOURCES.md](evals-reliability/SOURCES.md))
- **industry-systems** — 18 claims ([claims.json](industry-systems/claims.json), [SOURCES.md](industry-systems/SOURCES.md))
- **openai-codex** — 24 claims ([claims.json](openai-codex/claims.json), [SOURCES.md](openai-codex/SOURCES.md))
- **practitioners** — 22 claims ([claims.json](practitioners/claims.json), [SOURCES.md](practitioners/SOURCES.md))
- **security-governance** — 22 claims ([claims.json](security-governance/claims.json), [SOURCES.md](security-governance/SOURCES.md))

## Claim schema (`<cluster>/claims.json`, an array)
```
{
  "id":            "<cluster>-NN",
  "claim":         "one sentence, <=40 words, Solomon's OWN words (never a quote)",
  "source":        { "title","url","org","author?","date?","country?" },
  "credibility":   "PRIMARY | ACADEMIC | PRACTITIONER",
  "topics":        ["delegation","prompting","verification", ...],
  "solomonApplication": "how Solomon applies this when delegating to Claude/Codex"
}
```

## Licence stance
These claims are **paraphrased knowledge with attribution** — Solomon's own text, restating what a
primary source establishes, never a copy of source prose. Redistribution of this field carries the
repository's licence; the cited sources retain theirs. If a claim ever tracks a source sentence too
closely, rewrite it — that is a defect, not the standard.

## Install into the local corpus
```
node --experimental-sqlite scripts/seed-agentic-engineering-corpus.mjs
```
Copies each cluster's claims into `<SOLOMON_CORPUS_DIR>/agentic-engineering/<cluster>/` (resolved
exactly as `server/src/runtime/local-corpus.ts` does), writes a human-readable `.md` per cluster so
`findInCorpus` can show a passage, records a receipt, and never deletes. Proof:
`npm run test:agentic-engineering-corpus`.
