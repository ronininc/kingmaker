import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const packageFiles = ['package.json', 'server/package.json', 'app/package.json'];

function readPackage(relativePath) {
  const full = path.join(root, relativePath);
  if (!fs.existsSync(full)) return null;
  const pkg = JSON.parse(fs.readFileSync(full, 'utf8'));
  return {
    path: relativePath,
    name: pkg.name || null,
    version: pkg.version || null,
    dependencies: pkg.dependencies || {},
    devDependencies: pkg.devDependencies || {},
    scripts: pkg.scripts || {},
  };
}

const packages = packageFiles.map(readPackage).filter(Boolean);
const flattened = packages.flatMap((pkg) => [
  ...Object.keys(pkg.dependencies).map((name) => ({ packageFile: pkg.path, name, scope: 'dependencies', version: pkg.dependencies[name] })),
  ...Object.keys(pkg.devDependencies).map((name) => ({ packageFile: pkg.path, name, scope: 'devDependencies', version: pkg.devDependencies[name] })),
]);

console.log(JSON.stringify({
  manifestType: 'SOLOMON_DEPENDENCY_MANIFEST',
  generatedAt: new Date().toISOString(),
  root,
  packageCount: packages.length,
  dependencyCount: flattened.length,
  externalAiPackagesPresent: flattened
    .filter((dep) => ['openai', '@anthropic-ai/sdk', '@google/generative-ai'].includes(dep.name))
    .map((dep) => ({ ...dep, role: 'optional connector dependency; not permitted as core-brain requirement' })),
  knownRiskPackages: flattened
    .filter((dep) => dep.name === 'xlsx')
    .map((dep) => ({ ...dep, risk: 'audit/risk-register required before release acceptance' })),
  packages,
  disclosure: 'Read-only dependency manifest. Security acceptance still requires npm audit proof and risk disposition.',
}, null, 2));
