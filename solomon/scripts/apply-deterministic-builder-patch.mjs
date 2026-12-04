import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const rootDir = join(__dirname, '..');
const targetPath = join(rootDir, 'node_modules', 'temp-file', 'out', 'main.js');

const source = readFileSync(targetPath, 'utf8');

const prefixNeedle = 'const tempDirPrefix = `${process.pid.toString(36)}-${Date.now().toString(36)}`;';
const prefixReplacement = `const deterministicToken = process.env.APP_BUILDER_DETERMINISTIC_TOKEN;\nconst tempDirPrefix = deterministicToken == null || deterministicToken.length === 0\n    ? \`\${process.pid.toString(36)}-\${Date.now().toString(36)}\`\n    : deterministicToken;`;

const baseDirNeedle = `    const systemTmpDir = process.env.APP_BUILDER_TMP_DIR || os_1.tmpdir();\n    const isEnsureRemovedOnExit = process.env.TMP_DIR_MANAGER_ENSURE_REMOVED_ON_EXIT !== "false";\n    tempDirPromise = fs_extra_1.mkdtemp(path.join(systemTmpDir, "t-"))\n        .then(it => fs_extra_1.realpath(it))\n        .then(dir => {\n        if (isEnsureRemovedOnExit) {\n            addExitHook(dir);\n        }\n        tempBaseDir = dir;\n        return dir;\n    });`;
const baseDirReplacement = `    const systemTmpDir = process.env.APP_BUILDER_TMP_DIR || os_1.tmpdir();\n    const isEnsureRemovedOnExit = process.env.TMP_DIR_MANAGER_ENSURE_REMOVED_ON_EXIT !== "false";\n    const deterministicRoot = process.env.APP_BUILDER_DETERMINISTIC_TEMP === "true"\n        ? path.join(systemTmpDir, "t-solomon-deterministic")\n        : null;\n    tempDirPromise = (deterministicRoot == null\n        ? fs_extra_1.mkdtemp(path.join(systemTmpDir, "t-"))\n        : fs_extra_1.ensureDir(deterministicRoot).then(() => deterministicRoot))\n        .then(it => fs_extra_1.realpath(it))\n        .then(dir => {\n        if (isEnsureRemovedOnExit) {\n            addExitHook(dir);\n        }\n        tempBaseDir = dir;\n        return dir;\n    });`;

let next = source;
if (next.includes(prefixNeedle)) {
  next = next.replace(prefixNeedle, prefixReplacement);
}
if (next.includes(baseDirNeedle)) {
  next = next.replace(baseDirNeedle, baseDirReplacement);
}

if (!next.includes('APP_BUILDER_DETERMINISTIC_TOKEN') || !next.includes('APP_BUILDER_DETERMINISTIC_TEMP')) {
  throw new Error(`Could not apply deterministic temp-file patch to ${targetPath}`);
}

if (next !== source) {
  writeFileSync(targetPath, next, 'utf8');
  console.log(`[builder-patch] Applied deterministic temp-file patch -> ${targetPath}`);
} else {
  console.log(`[builder-patch] Deterministic temp-file patch already present -> ${targetPath}`);
}
