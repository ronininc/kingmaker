import { Router } from 'express';
import { listDimosMcpTools, proposeDimosMcpTool, dimosMcpHandshake } from '../runtime/dimos-mcp-client.js';
import { dimosBlueprintInventory, dimosMcpStatus, dimosMcpTools, dimosRuntimeStatus, dimosSkillCatalog } from '../runtime/dimos-runtime.js';

export const dimosRouter = Router();

dimosRouter.get('/status', (_req, res) => res.json(dimosRuntimeStatus()));
dimosRouter.get('/blueprints', async (_req, res) => res.json(await dimosBlueprintInventory()));
dimosRouter.get('/mcp/status', async (_req, res) => res.json(await dimosMcpStatus()));
dimosRouter.get('/mcp/tools', async (_req, res) => res.json(await dimosMcpTools()));

// Physical actions are intentionally absent from this read/observation adapter.
// They must enter Solomon's proposal -> confirmation -> governed executor path;
// an HTTP caller cannot turn a DimOS skill into an unreviewed hardware mutation.

// Static skill catalog — what DimOS exposes without a live robot (observation only).
dimosRouter.get('/skills', async (req, res) => res.json(await dimosSkillCatalog(String(req.query?.force ?? '') === 'true')));

// LIVE MCP — Solomon speaks JSON-RPC to the DimOS MCP server (stdio transport).
dimosRouter.get('/mcp/live', async (_req, res) => res.json(await dimosMcpHandshake()));
dimosRouter.get('/mcp/live-tools', async (req, res) => res.json(await listDimosMcpTools(String(req.query?.force ?? '') === 'true')));
// Propose a skill. There is no execute route: actuating hardware is an operator decision.
dimosRouter.post('/mcp/propose', (req, res) => {
  const tool = String((req.body ?? {}).tool ?? '').trim();
  if (!tool) { res.status(400).json({ error: 'tool required' }); return; }
  res.json(proposeDimosMcpTool(tool, (req.body ?? {}).arguments ?? {}));
});
