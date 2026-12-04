// The open-harness benchmark (`smr bench open-harness`): the same routine CRM
// tasks through each harness, each in its own digital twin, each graded by a
// hidden check the harness never sees. It reports what it measured (pass
// rate, wall time, tokens, cost) and which models actually served the turns,
// so a result is always attributed to a harness *and* a model. It never
// decides anything: Robbie reads the table and decides what gets demoted.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

import { appendAudit } from "./audit.mjs";
import { ensurePrivateDir, writePrivateJson } from "./fsx.mjs";
import { PACKAGE_ROOT } from "./paths.mjs";
import { runTask } from "./task-runner.mjs";

export const BENCH_ROOT = path.join(PACKAGE_ROOT, "bench", "open-harness");

export function listTasks(root = BENCH_ROOT) {
  const dir = path.join(root, "tasks");
  return readdirSync(dir)
    .filter((name) => existsSync(path.join(dir, name, "task.md")))
    .sort()
    .map((name) => {
      const base = path.join(dir, name);
      const commandFile = path.join(base, "check-command.txt");
      return {
        id: name,
        taskFile: path.join(base, "task.md"),
        checkDir: path.join(base, "check"),
        checkCommand: existsSync(commandFile) ? readFileSync(commandFile, "utf8").trim() : "node --test",
      };
    });
}

// "opencode", "hermes-agent", "claude-code@smr-anthropic/anthropic/claude-sonnet-5-5"
export function parseRuns(spec) {
  return String(spec || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const at = entry.indexOf("@");
      return at === -1 ? { harness: entry, model: "smr/auto" } : { harness: entry.slice(0, at), model: entry.slice(at + 1) };
    });
}

// A run where the harness asked and no model ever answered (every request
// failed upstream, nothing served, nothing denied) measured the machine, not
// the harness or the model: it is reported as NO MODEL and left out of the
// success rate, never counted as a failure.
export function upstreamOutage(router) {
  const turns = router?.turns || [];
  if (!router || router.served > 0 || router.denied > 0 || !turns.length) return null;
  if (!turns.every((turn) => Number(turn.status) >= 500)) return null;
  return `no model answered: ${turns.length} request(s), every one failed upstream (${[...new Set(turns.map((turn) => turn.status))].join(", ")})`;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarizeBench(results) {
  const groups = {};
  for (const result of results) {
    const key = `${result.harness}@${result.model}`;
    const group = (groups[key] ||= { harness: result.harness, model: result.model, attempts: 0, passed: 0, invalid: 0, seconds: [], costUsd: 0, costKnown: true, inputTokens: 0, outputTokens: 0, servedBy: {} });
    if (result.invalid) {
      group.invalid += 1;
      continue;
    }
    group.attempts += 1;
    if (result.passed) group.passed += 1;
    group.seconds.push(result.durationMs / 1000);
    group.costUsd += result.costUsd;
    if (!result.costKnown) group.costKnown = false;
    group.inputTokens += result.inputTokens;
    group.outputTokens += result.outputTokens;
    for (const [model, count] of Object.entries(result.servedBy)) group.servedBy[model] = (group.servedBy[model] || 0) + count;
  }
  return Object.values(groups).map((group) => ({
    harness: group.harness,
    model: group.model,
    attempts: group.attempts,
    passed: group.passed,
    invalid: group.invalid,
    successRate: group.attempts ? group.passed / group.attempts : 0,
    medianSeconds: group.seconds.length ? Math.round(median(group.seconds) * 10) / 10 : null,
    totalSeconds: Math.round(group.seconds.reduce((a, b) => a + b, 0) * 10) / 10,
    costUsd: Math.round(group.costUsd * 1e6) / 1e6,
    costKnown: group.costKnown,
    inputTokens: group.inputTokens,
    outputTokens: group.outputTokens,
    servedBy: group.servedBy,
  }));
}

export function benchMarkdown(bench) {
  const lines = [
    `# Open-harness benchmark ${bench.benchId}`,
    "",
    `${bench.startedAt} → ${bench.finishedAt}. ${bench.tasks.length} routine CRM tasks, each in its own digital twin, graded by a hidden check. ${bench.label ? `Label: ${bench.label}.` : ""}`.trim(),
    "",
    "| Harness | Requested model | Passed | Success rate | No model | Median time | Tokens in / out | Cost | Served by |",
    "|---|---|---|---|---|---|---|---|---|",
    ...bench.summary.map((row) => `| ${row.harness} | ${row.model} | ${row.passed}/${row.attempts} | ${row.attempts ? `${Math.round(row.successRate * 100)}%` : "—"} | ${row.invalid || 0} | ${row.medianSeconds === null ? "—" : `${row.medianSeconds}s`} | ${row.inputTokens} / ${row.outputTokens} | ${row.costKnown ? `$${row.costUsd.toFixed(4)}` : `$${row.costUsd.toFixed(4)} + unpriced`} | ${Object.entries(row.servedBy).map(([model, count]) => `${model} ×${count}`).join(", ") || "nothing served"} |`),
    "",
    "| Task | Harness | Result | Time | Turns | Cost | Run |",
    "|---|---|---|---|---|---|---|",
    ...bench.results.map((result) => `| ${result.task} | ${result.harness} | ${result.invalid ? "NO MODEL" : result.passed ? "PASS" : "FAIL"} | ${(result.durationMs / 1000).toFixed(1)}s | ${result.served} | $${result.costUsd.toFixed(4)} | ${result.runId} |`),
    "",
    "Success rates are measurements of these tasks on the models listed under \"Served by\", nothing more. NO MODEL runs (no request reached a model) are left out of them; rerun those. Each run's audit trail: `smr task show <run>`.",
  ];
  return `${lines.join("\n")}\n`;
}

export async function runBench({ paths, runs, taskIds, routerRoot, timeoutMs, repeat = 1, label, onResult = () => {} }) {
  const all = listTasks();
  const tasks = taskIds?.length ? all.filter((task) => taskIds.some((id) => task.id.startsWith(id))) : all;
  if (!tasks.length) throw new Error("no benchmark tasks matched");
  if (!runs.length) throw new Error("name at least one harness (--runs opencode,hermes-agent,…)");
  const benchId = `bench_${randomBytes(5).toString("hex")}`;
  const startedAt = new Date().toISOString();
  const results = [];
  const repo = path.join(BENCH_ROOT, "crm");
  for (let round = 0; round < repeat; round += 1) {
    for (const task of tasks) {
      for (const run of runs) {
        const report = await runTask({
          paths,
          harness: run.harness,
          repo,
          task: readFileSync(task.taskFile, "utf8"),
          taskName: `${benchId}/${task.id}`,
          checkDir: task.checkDir,
          checkCommand: task.checkCommand,
          timeoutMs,
          model: run.model,
          routerRoot,
        });
        const result = {
          task: task.id,
          round,
          harness: run.harness,
          model: run.model,
          runId: report.runId,
          passed: Boolean(report.check?.passed),
          durationMs: report.process.durationMs,
          timedOut: report.process.timedOut,
          served: report.router.served,
          denied: report.router.denied,
          inputTokens: report.router.inputTokens,
          outputTokens: report.router.outputTokens,
          costUsd: report.router.costUsd,
          costKnown: report.router.costKnown,
          servedBy: report.router.models,
          invalid: upstreamOutage(report.router),
        };
        results.push(result);
        onResult(result);
      }
    }
  }
  const bench = { benchId, label: label || null, startedAt, finishedAt: new Date().toISOString(), tasks: tasks.map((task) => task.id), runs, repeat, results, summary: summarizeBench(results) };
  ensurePrivateDir(paths.bench);
  writePrivateJson(path.join(paths.bench, `${benchId}.json`), bench);
  writeFileSync(path.join(paths.bench, `${benchId}.md`), benchMarkdown(bench), { mode: 0o600 });
  const record = appendAudit(paths, "bench.completed", {
    benchId,
    label: label || null,
    tasks: bench.tasks,
    summary: bench.summary.map(({ harness, model, attempts, passed, invalid, costUsd, costKnown, servedBy }) => ({ harness, model, attempts, passed, invalid, costUsd, costKnown, servedBy })),
    runIds: results.map((result) => result.runId),
  });
  bench.auditHash = record.hash;
  writePrivateJson(path.join(paths.bench, `${benchId}.json`), bench);
  return bench;
}
