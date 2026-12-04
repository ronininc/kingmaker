import { Router } from 'express';
import {
  REGISTERED_COMPONENTS,
  SKILL_LIBRARY,
  admitComponentUse,
  componentClaimable,
  findRegisteredComponent,
} from '../runtime/registered-component-set.js';

// The founder's registered component set: the whole tool world for Solomon work.
// Read-only list + the admission question every task asks. Nothing here runs a component.
export const registeredComponentsRouter = Router();

registeredComponentsRouter.get('/', (_req, res) => {
  res.json({ ok: true, data: { components: REGISTERED_COMPONENTS, skillLibrary: SKILL_LIBRARY } });
});

registeredComponentsRouter.post('/admit', (req, res) => {
  if (!req.body || typeof req.body !== 'object' || typeof req.body.component !== 'string' || typeof req.body.act !== 'string') {
    res.status(400).json({ ok: false, error: 'component and act are required' });
    return;
  }
  res.json({ ok: true, data: admitComponentUse(req.body) });
});

registeredComponentsRouter.get('/:id', (req, res) => {
  const component = findRegisteredComponent(req.params.id);
  if (!component) {
    res.status(404).json({ ok: false, error: 'not a registered component: escalate to the founder' });
    return;
  }
  res.json({ ok: true, data: { component, claim: componentClaimable(component.id) } });
});
