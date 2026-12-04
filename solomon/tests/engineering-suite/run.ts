import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { initDb } from '../../server/src/storage/db.js';
import { initCommandRuntimeStorage } from '../../server/src/storage/evidence-runtime.js';
import { initDigitalTwinStorage, getDigitalTwinObject } from '../../server/src/digital_twin/digital-twin-runtime.js';
import { initWorkspaceStreamStorage, listWorkspaceEvents } from '../../server/src/live_workspace/workspace-stream.js';
import { initRealityGraphStorage } from '../../server/src/reality_engine/reality-construction-engine.js';
import { initVerificationRuntimeStorage } from '../../server/src/verification/verification-runtime.js';
import { initPolicyRuntimeStorage, assignRole } from '../../server/src/policy/policy-runtime.js';
import { initConnectorRuntimeStorage, installReferenceConnectors, executeConnectorOperation } from '../../server/src/connectors/connector-runtime.js';
import { buildEngineeringDomainBrief, constructEngineeringReality, discoverEngineeringWorkspace, searchEngineeringIndex } from '../../server/src/engineering/engineering-suite.js';

async function main(): Promise<void> {
  const tenantId = 'primary';
  const sessionId = 'engineering-suite-smoke';
  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage(); initRealityGraphStorage(); initVerificationRuntimeStorage(); initPolicyRuntimeStorage(); initConnectorRuntimeStorage(); installReferenceConnectors(); assignRole({ tenantId, userId: 'owner', role: 'Owner' });
  const root = join(tmpdir(), 'solomon-engineering-suite-fixture'); // OS temp dir (Windows has no /tmp)
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, 'src', 'routes'), { recursive: true });
  mkdirSync(join(root, 'docs'), { recursive: true });
  mkdirSync(join(root, 'db', 'migrations'), { recursive: true });
  mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(root, 'README.md'), '# Fixture Project\n\n## API\n\nDocuments POST /orders and GET /health.');
  writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## 1.0.0\n\n- Initial fixture.');
  writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', test: 'node test.js', lint: 'eslint .' }, dependencies: { express: '^4.18.0', sqlite3: '^5.1.0' }, devDependencies: { typescript: '^5.0.0' } }, null, 2));
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }, null, 2));
  writeFileSync(join(root, '.env.example'), 'API_TOKEN=example-token\n');
  writeFileSync(join(root, 'Dockerfile'), 'FROM node:22\nRUN npm ci\nCMD ["npm","start"]\n');
  writeFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'name: ci\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n');
  writeFileSync(join(root, 'src', 'routes', 'orders.ts'), "import { db } from '../store';\n\nexport interface OrderDto { id: string }\nexport class OrderService {\n  // TODO: verify authorization policy.\n  createOrder(input: OrderDto) {\n    const sql = 'SELECT * FROM orders';\n    return db.query(sql, [input.id]);\n  }\n}\nexport function register(app: any) {\n  app.post('/orders', (_req: any, res: any) => res.send('ok'));\n  app.get('/health', (_req: any, res: any) => res.send('ok'));\n}\n");
  writeFileSync(join(root, 'src', 'store.ts'), "// FIXME: deprecated token handling should be removed.\nexport const db = { query(sql: string, args: unknown[]) { return { sql, args }; } };\n");
  writeFileSync(join(root, 'db', 'migrations', '001_create_orders.sql'), 'CREATE TABLE orders (id TEXT PRIMARY KEY, total INTEGER);\nCREATE INDEX idx_orders_total ON orders(total);');
  writeFileSync(join(root, 'docs', 'architecture.md'), '# Architecture\n\n```mermaid\ngraph TD; A-->B;\n```\n');

  const index = discoverEngineeringWorkspace({ tenantId, rootDir: root, sessionId, maxFiles: 50 });
  assert.ok(index.artifacts.some((artifact) => artifact.kind === 'workspace'));
  assert.ok(index.artifacts.some((artifact) => ['code','api'].includes(artifact.kind) && artifact.path.endsWith('orders.ts')));
  assert.ok(index.artifacts.some((artifact) => artifact.kind === 'documentation' && artifact.path === 'README.md'));
  assert.ok(index.artifacts.some((artifact) => artifact.kind === 'configuration' && artifact.path === 'tsconfig.json'));
  assert.ok(index.artifacts.some((artifact) => artifact.kind === 'dependency' && artifact.path === 'package.json'));
  assert.ok(Object.keys(index.api_graph).some((path) => path.endsWith('orders.ts')));
  assert.ok(Object.keys(index.database_graph).some((path) => path.includes('001_create_orders.sql')));
  assert.ok(Object.keys(index.build_graph).some((path) => path === 'package.json'));
  assert.ok(index.todo_graph['src/routes/orders.ts']);
  assert.ok(index.fixme_graph['src/store.ts']);
  assert.ok(searchEngineeringIndex(index, 'OrderService').length >= 1);
  const ordersTwin = index.digital_twins.find((twin) => twin.display_name === 'src/routes/orders.ts');
  assert.ok(ordersTwin?.evidence_anchors.some((anchor) => anchor.code_symbol === 'OrderService'));
  assert.ok(getDigitalTwinObject(tenantId, ordersTwin!.twin_id));

  const constructed = constructEngineeringReality({ tenantId, index, question: 'Assess project engineering risks before launch.' });
  assert.ok(constructed.reality.graph.observations.length > 0);
  assert.ok(constructed.reality.evidencePacket.reality_graph_id === constructed.reality.graph.graph_id);
  assert.ok(constructed.verification.nodes.every((node) => node.primary_state));

  const brief = buildEngineeringDomainBrief(index, { reality_graph_id: constructed.reality.graph.graph_id, verification_graph_id: constructed.verification.verification_graph_id });
  assert.ok(brief.todo_growth >= 1);
  assert.ok(brief.fixme_growth >= 1);
  assert.ok(brief.security_observations.length >= 1);
  assert.ok(brief.related_digital_twins.length === index.digital_twins.length);
  assert.ok(brief.reality_graph_id);
  assert.ok(brief.verification_graph_id);

  const denied = await executeConnectorOperation({ tenantId, userId: 'owner', connectorId: 'github_readonly', operationId: 'github_actions_mutation', approvalState: 'approved', sessionId, parameters: { workflow: 'ci.yml' } });
  assert.equal(denied.policy.decision, 'Deny');
  assert.equal(denied.result.status, 'blocked');
  assert.ok(listWorkspaceEvents(tenantId, sessionId).some((event) => event.runtime_stage === 'engineering_workspace_indexed'));
  rmSync(root, { recursive: true, force: true });
  console.log('engineering domain intelligence suite validation passed');
}
main().catch((error) => { console.error(error); process.exit(1); });
