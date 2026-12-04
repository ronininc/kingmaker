import express from 'express';
import { serverFlagshipProofLedger, flagshipProofLedgerTruthBoundaries } from '../readme-scope/flagship-proof-ledger.js';
export const flagshipProofLedgerRouter = express.Router();
const wrap = (data: unknown) => ({ ok: true, ...flagshipProofLedgerTruthBoundaries, data });
flagshipProofLedgerRouter.get('/status', (_req, res) => res.json(wrap(serverFlagshipProofLedger)));
flagshipProofLedgerRouter.get('/entries', (_req, res) => res.json(wrap({ entries: serverFlagshipProofLedger.entries })));
flagshipProofLedgerRouter.get('/release-gates', (_req, res) => res.json(wrap(serverFlagshipProofLedger.releaseGateSummary)));
flagshipProofLedgerRouter.get('/aug2-summary', (_req, res) => res.json(wrap({ requiredForAug2: serverFlagshipProofLedger.requiredForAug2, releaseGateSummary: serverFlagshipProofLedger.releaseGateSummary, counts: { pass: serverFlagshipProofLedger.passCount, fail: serverFlagshipProofLedger.failCount, blocked: serverFlagshipProofLedger.blockedCount, configHeld: serverFlagshipProofLedger.configHeldCount, notRun: serverFlagshipProofLedger.notRunCount } })));
