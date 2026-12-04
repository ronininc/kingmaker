import { Router, type Request, type Response } from 'express';
import { getFlagshipDemoScenario, getFlagshipStatus, runFlagshipFlow } from '../flagship/orchestrator.js';
import { traceId } from '../utils/ids.js';

export const flagshipRouter = Router();

flagshipRouter.get('/status', async (req: Request, res: Response) => {
  const runtimeVariant = req.query.runtimeVariant === 'operator_mode' ? 'operator_mode' : 'consumer_mode';
  const data = await getFlagshipStatus(runtimeVariant);
  return res.status(200).json({ ok: true, data, traceId: traceId() });
});

flagshipRouter.post('/run', async (req: Request, res: Response) => {
  const data = await runFlagshipFlow(req.body ?? {});
  return res.status(200).json({ ok: true, data, traceId: traceId() });
});

flagshipRouter.post('/demo/:scenarioId', async (req: Request, res: Response) => {
  const scenario = getFlagshipDemoScenario(req.params.scenarioId);
  if (!scenario) {
    return res.status(404).json({
      ok: false,
      error: 'not_found',
      message: 'That flagship demo scenario does not exist.',
      traceId: traceId(),
    });
  }

  const data = await runFlagshipFlow({
    ...scenario.request,
    ...(req.body ?? {}),
  });
  return res.status(200).json({ ok: true, data, traceId: traceId() });
});

