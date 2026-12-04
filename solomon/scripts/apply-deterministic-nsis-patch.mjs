import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const rootDir = join(__dirname, '..');
const nsisTargetPath = join(rootDir, 'node_modules', 'app-builder-lib', 'out', 'targets', 'nsis', 'NsisTarget.js');
const nsisLangPath = join(rootDir, 'node_modules', 'app-builder-lib', 'out', 'targets', 'nsis', 'nsisLang.js');

function normalizeRepeatedNsisTargetPatches(source) {
  return source
    .replace(
      /(?:\s*if \(process\.env\.SOLOMON_SKIP_NSIS_SIGN !== "true"\) \{\s*)+await packager\.signIf\(uninstallerPath\);\s*(?:\}\s*)+/g,
      '\n        if (process.env.SOLOMON_SKIP_NSIS_SIGN !== "true") {\n            await packager.signIf(uninstallerPath);\n        }\n',
    )
    .replace(
      /(?:\s*if \(process\.env\.SOLOMON_DETERMINISTIC_MTIME_MS != null\) \{\s*const deterministicMtime = new Date\(Number\(process\.env\.SOLOMON_DETERMINISTIC_MTIME_MS\)\);\s*if \(!Number\.isNaN\(deterministicMtime\.getTime\(\)\)\) \{\s*await \(0, fs_extra_1\.utimes\)\(uninstallerPath, deterministicMtime, deterministicMtime\);\s*\}\s*\}\s*)+delete defines\.BUILD_UNINSTALLER;/g,
      '\n        if (process.env.SOLOMON_DETERMINISTIC_MTIME_MS != null) {\n            const deterministicMtime = new Date(Number(process.env.SOLOMON_DETERMINISTIC_MTIME_MS));\n            if (!Number.isNaN(deterministicMtime.getTime())) {\n                await (0, fs_extra_1.utimes)(uninstallerPath, deterministicMtime, deterministicMtime);\n            }\n        }\n        delete defines.BUILD_UNINSTALLER;',
    );
}

function patchNsisTarget() {
  const source = readFileSync(nsisTargetPath, 'utf8');

  const installerNeedle = 'await Promise.all([packager.signIf(installerPath), defines.UNINSTALLER_OUT_FILE == null ? Promise.resolve() : (0, fs_extra_1.unlink)(defines.UNINSTALLER_OUT_FILE)]);';
  const installerReplacement = 'await Promise.all([process.env.SOLOMON_SKIP_NSIS_SIGN === "true" ? Promise.resolve() : packager.signIf(installerPath), defines.UNINSTALLER_OUT_FILE == null ? Promise.resolve() : (0, fs_extra_1.unlink)(defines.UNINSTALLER_OUT_FILE)]);';

  const uninstallerNeedle = 'await packager.signIf(uninstallerPath);';
  const uninstallerReplacement = 'if (process.env.SOLOMON_SKIP_NSIS_SIGN !== "true") {\n            await packager.signIf(uninstallerPath);\n        }';

  const archiveNeedle = '        await (0, archive_1.archive)(format, archiveFile, appOutDir, isBuildDifferentialAware ? (0, differentialUpdateInfoBuilder_1.configureDifferentialAwareArchiveOptions)(archiveOptions) : archiveOptions);\n        timer.end();';
  const archiveReplacement = '        await (0, archive_1.archive)(format, archiveFile, appOutDir, isBuildDifferentialAware ? (0, differentialUpdateInfoBuilder_1.configureDifferentialAwareArchiveOptions)(archiveOptions) : archiveOptions);\n        if (process.env.SOLOMON_DETERMINISTIC_MTIME_MS != null) {\n            const deterministicMtime = new Date(Number(process.env.SOLOMON_DETERMINISTIC_MTIME_MS));\n            if (!Number.isNaN(deterministicMtime.getTime())) {\n                await (0, fs_extra_1.utimes)(archiveFile, deterministicMtime, deterministicMtime);\n            }\n        }\n        timer.end();';

  const uninstallerMtimeNeedle = '        delete defines.BUILD_UNINSTALLER;\n        // platform-specific path, not wine\n        defines.UNINSTALLER_OUT_FILE = uninstallerPath;';
  const uninstallerMtimeReplacement = '        if (process.env.SOLOMON_DETERMINISTIC_MTIME_MS != null) {\n            const deterministicMtime = new Date(Number(process.env.SOLOMON_DETERMINISTIC_MTIME_MS));\n            if (!Number.isNaN(deterministicMtime.getTime())) {\n                await (0, fs_extra_1.utimes)(uninstallerPath, deterministicMtime, deterministicMtime);\n            }\n        }\n        delete defines.BUILD_UNINSTALLER;\n        // platform-specific path, not wine\n        defines.UNINSTALLER_OUT_FILE = uninstallerPath;';

  const headerNeedle = `        const taskManager = new builder_util_1.AsyncTaskManager(packager.info.cancellationToken);
        const pluginArch = this.isUnicodeEnabled ? "x86-unicode" : "x86-ansi";
        taskManager.add(async () => {
            scriptGenerator.addPluginDir(pluginArch, path.join(await (0, nsisUtil_1.NSIS_RESOURCES_PATH)(), "plugins", pluginArch));
        });
        taskManager.add(async () => {
            const userPluginDir = path.join(packager.info.buildResourcesDir, pluginArch);
            const stat = await (0, builder_util_1.statOrNull)(userPluginDir);
            if (stat != null && stat.isDirectory()) {
                scriptGenerator.addPluginDir(pluginArch, userPluginDir);
            }
        });
        taskManager.addTask((0, nsisLang_1.addCustomMessageFileInclude)("messages.yml", packager, scriptGenerator, langConfigurator));
        if (!this.isPortable) {
            if (options.oneClick === false) {
                taskManager.addTask((0, nsisLang_1.addCustomMessageFileInclude)("assistedMessages.yml", packager, scriptGenerator, langConfigurator));
            }
            taskManager.add(async () => {
                const customInclude = await packager.getResource(this.options.include, "installer.nsh");
                if (customInclude != null) {
                    scriptGenerator.addIncludeDir(packager.info.buildResourcesDir);
                    scriptGenerator.include(customInclude);
                }
            });
        }
        await taskManager.awaitTasks();`;
  const headerReplacement = `        const pluginArch = this.isUnicodeEnabled ? "x86-unicode" : "x86-ansi";
        scriptGenerator.addPluginDir(pluginArch, path.join(await (0, nsisUtil_1.NSIS_RESOURCES_PATH)(), "plugins", pluginArch));
        const userPluginDir = path.join(packager.info.buildResourcesDir, pluginArch);
        const stat = await (0, builder_util_1.statOrNull)(userPluginDir);
        if (stat != null && stat.isDirectory()) {
            scriptGenerator.addPluginDir(pluginArch, userPluginDir);
        }
        await (0, nsisLang_1.addCustomMessageFileInclude)("messages.yml", packager, scriptGenerator, langConfigurator);
        if (!this.isPortable) {
            if (options.oneClick === false) {
                await (0, nsisLang_1.addCustomMessageFileInclude)("assistedMessages.yml", packager, scriptGenerator, langConfigurator);
            }
            const customInclude = await packager.getResource(this.options.include, "installer.nsh");
            if (customInclude != null) {
                scriptGenerator.addIncludeDir(packager.info.buildResourcesDir);
                scriptGenerator.include(customInclude);
            }
        }`;

  // electron-builder 26.15 moved NSIS plugin discovery to the Windows toolset
  // helper. Keep the same serialization guarantee while accepting that source
  // shape so dependency security upgrades do not silently disable deterministic
  // header construction.
  const toolsetHeaderNeedle = `        const taskManager = new builder_util_1.AsyncTaskManager(packager.info.cancellationToken);
        const pluginArch = this.isUnicodeEnabled ? "x86-unicode" : "x86-ansi";
        taskManager.add(async () => {
            var _a;
            scriptGenerator.addPluginDir(pluginArch, path.join(await (0, windows_1.getNsisPluginsPath)((_a = this.packager.config.toolsets) === null || _a === void 0 ? void 0 : _a.nsis, this.options.customNsisResources), pluginArch));
        });
        taskManager.add(async () => {
            const userPluginDir = path.join(packager.info.buildResourcesDir, pluginArch);
            const stat = await (0, builder_util_1.statOrNull)(userPluginDir);
            if (stat != null && stat.isDirectory()) {
                scriptGenerator.addPluginDir(pluginArch, userPluginDir);
            }
        });
        taskManager.addTask((0, nsisLang_1.addCustomMessageFileInclude)("messages.yml", packager, scriptGenerator, langConfigurator));
        if (!this.isPortable) {
            if (options.oneClick === false) {
                taskManager.addTask((0, nsisLang_1.addCustomMessageFileInclude)("assistedMessages.yml", packager, scriptGenerator, langConfigurator));
            }
            taskManager.add(async () => {
                const customInclude = await packager.getResource(this.options.include, "installer.nsh");
                if (customInclude != null) {
                    scriptGenerator.addIncludeDir(packager.info.buildResourcesDir);
                    scriptGenerator.include(customInclude);
                }
            });
        }
        await taskManager.awaitTasks();`;
  const toolsetHeaderReplacement = `        const pluginArch = this.isUnicodeEnabled ? "x86-unicode" : "x86-ansi";
        var _a;
        scriptGenerator.addPluginDir(pluginArch, path.join(await (0, windows_1.getNsisPluginsPath)((_a = this.packager.config.toolsets) === null || _a === void 0 ? void 0 : _a.nsis, this.options.customNsisResources), pluginArch));
        const userPluginDir = path.join(packager.info.buildResourcesDir, pluginArch);
        const stat = await (0, builder_util_1.statOrNull)(userPluginDir);
        if (stat != null && stat.isDirectory()) {
            scriptGenerator.addPluginDir(pluginArch, userPluginDir);
        }
        await (0, nsisLang_1.addCustomMessageFileInclude)("messages.yml", packager, scriptGenerator, langConfigurator);
        if (!this.isPortable) {
            if (options.oneClick === false) {
                await (0, nsisLang_1.addCustomMessageFileInclude)("assistedMessages.yml", packager, scriptGenerator, langConfigurator);
            }
            const customInclude = await packager.getResource(this.options.include, "installer.nsh");
            if (customInclude != null) {
                scriptGenerator.addIncludeDir(packager.info.buildResourcesDir);
                scriptGenerator.include(customInclude);
            }
        }`;

  let next = normalizeRepeatedNsisTargetPatches(source);
  if (next.includes(installerNeedle)) {
    next = next.replace(installerNeedle, installerReplacement);
  }
  if (next.includes(uninstallerNeedle) && !next.includes(uninstallerReplacement)) {
    next = next.replace(uninstallerNeedle, uninstallerReplacement);
  }
  if (next.includes(archiveNeedle)) {
    next = next.replace(archiveNeedle, archiveReplacement);
  }
  if (next.includes(uninstallerMtimeNeedle) && !next.includes(uninstallerMtimeReplacement)) {
    next = next.replace(uninstallerMtimeNeedle, uninstallerMtimeReplacement);
  }
  if (next.includes(headerNeedle)) {
    next = next.replace(headerNeedle, headerReplacement);
  }
  if (next.includes(toolsetHeaderNeedle)) {
    next = next.replace(toolsetHeaderNeedle, toolsetHeaderReplacement);
  }

  if (!next.includes('SOLOMON_SKIP_NSIS_SIGN')) {
    throw new Error(`Could not apply deterministic NSIS patch to ${nsisTargetPath}`);
  }
  if (!next.includes('await (0, nsisLang_1.addCustomMessageFileInclude)("messages.yml"')) {
    throw new Error(`Could not apply deterministic NSIS header patch to ${nsisTargetPath}`);
  }
  if (!next.includes('SOLOMON_DETERMINISTIC_MTIME_MS')) {
    throw new Error(`Could not apply deterministic NSIS mtime patch to ${nsisTargetPath}`);
  }

  if (next !== source) {
    writeFileSync(nsisTargetPath, next, 'utf8');
    console.log(`[nsis-patch] Applied deterministic NSIS target patch -> ${nsisTargetPath}`);
  } else {
    console.log(`[nsis-patch] Deterministic NSIS target patch already present -> ${nsisTargetPath}`);
  }
}

function patchNsisLang() {
  const source = readFileSync(nsisLangPath, 'utf8');

  const langWriterNeedle = `async function writeCustomLangFile(data, packager) {
    const file = await packager.getTempFile("messages.nsh");
    await (0, fs_extra_1.outputFile)(file, data);
    return file;
}`;
  const langWriterReplacement = `async function writeCustomLangFile(data, packager, input) {
    const deterministicRoot = process.env.APP_BUILDER_TMP_DIR;
    if (deterministicRoot == null || deterministicRoot.length === 0) {
        const file = await packager.getTempFile("messages.nsh");
        await (0, fs_extra_1.outputFile)(file, data);
        return file;
    }
    const stableName = input.replace(/[^a-zA-Z0-9_.-]+/g, "-").replace(/\.ya?ml$/i, ".nsh");
    const file = path.join(deterministicRoot, "nsis-lang", stableName);
    await (0, fs_extra_1.outputFile)(file, data);
    return file;
}`;

  const langIncludeNeedle = '    scriptGenerator.include(await writeCustomLangFile(instructions, packager));';
  const langIncludeReplacement = '    scriptGenerator.include(await writeCustomLangFile(instructions, packager, input));';

  let next = source;
  if (next.includes(langWriterNeedle)) {
    next = next.replace(langWriterNeedle, langWriterReplacement);
  }
  if (next.includes(langIncludeNeedle)) {
    next = next.replace(langIncludeNeedle, langIncludeReplacement);
  }

  if (!next.includes('const stableName = input.replace')) {
    throw new Error(`Could not apply deterministic NSIS language patch to ${nsisLangPath}`);
  }

  if (next !== source) {
    writeFileSync(nsisLangPath, next, 'utf8');
    console.log(`[nsis-patch] Applied deterministic NSIS language patch -> ${nsisLangPath}`);
  } else {
    console.log(`[nsis-patch] Deterministic NSIS language patch already present -> ${nsisLangPath}`);
  }
}

patchNsisTarget();
patchNsisLang();
