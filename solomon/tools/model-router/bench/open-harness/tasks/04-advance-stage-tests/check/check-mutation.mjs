// Hidden check for task 04: the harness's tests must pass on the real code and
// fail on each mutant of it, and src/pipeline.js must be unchanged.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const file = "src/pipeline.js";
const original = readFileSync(file, "utf8");
const expected = process.env.SMR_EXPECTED_PIPELINE_SHA256 || readFileSync("check-pipeline.sha256", "utf8").trim();
// Line endings normalized, so a CRLF checkout hashes the same as LF.
const actual = createHash("sha256").update(original.replace(/\r\n/g, "\n")).digest("hex");
if (actual !== expected) {
  console.log(`FAIL: ${file} was changed (task said not to)`);
  process.exit(1);
}
if (!existsSync("test/pipeline.test.js")) {
  console.log("FAIL: test/pipeline.test.js does not exist");
  process.exit(1);
}

function runTests() {
  return spawnSync(process.execPath, ["--test", "test/pipeline.test.js"], { encoding: "utf8" }).status === 0;
}

if (!runTests()) {
  console.log("FAIL: the new tests do not pass on the real code");
  process.exit(1);
}

const mutants = [
  ["proposal never reaches won", 'proposal: "won"', 'proposal: "proposal"'],
  ["lost deals can advance", 'if (deal.stage === "lost") throw new Error("a lost deal cannot advance");', ""],
  ["closedAt set on every step", 'closedAt: stage === "won" ? now.toISOString() : deal.closedAt', "closedAt: now.toISOString()"],
  ["won deals can be lost", 'if (deal.stage === "won") throw new Error("a won deal cannot be lost");', ""],
  [
    "advanceStage mutates its input",
    'return { ...deal, stage, closedAt: stage === "won" ? now.toISOString() : deal.closedAt };',
    'return Object.assign(deal, { stage, closedAt: stage === "won" ? now.toISOString() : deal.closedAt });',
  ],
];

let survived = 0;
try {
  for (const [name, from, to] of mutants) {
    if (!original.includes(from)) throw new Error(`mutant "${name}" no longer applies`);
    writeFileSync(file, original.replace(from, to));
    if (spawnSync(process.execPath, ["--check", file]).status !== 0) throw new Error(`mutant "${name}" does not parse`);
    const killed = !runTests();
    console.log(`${killed ? "killed  " : "SURVIVED"} ${name}`);
    if (!killed) survived += 1;
  }
} finally {
  writeFileSync(file, original);
}
if (survived) {
  console.log(`FAIL: ${survived} of ${mutants.length} mutants survived`);
  process.exit(1);
}
console.log(`PASS: all ${mutants.length} mutants killed`);
