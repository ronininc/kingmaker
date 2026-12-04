import { Router, type Request, type Response } from 'express';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { getAuthenticatedSession } from '../runtime/account-auth.js';
import { deleteInteractionSession, exportInteractionSession, recordInteractionObservation, startInteractionSession, stopInteractionSession, type InteractionModality } from '../runtime/interaction-surveillance.js';

export const interactionSurveillanceRouter = Router();
const required = (value:unknown, name:string) => { const text=String(value??'').trim(); if(!text) throw new Error(`${name}_REQUIRED`); return text.slice(0,500); };
const authorized = (req:Request) => req.body?.operatorRequested === true;
const interactionIdentity = (req:Request,res:Response) => {
  const session = getAuthenticatedSession(res);
  const tenantId = requireTenantIdFromRequest(req,{includeBody:true});
  if (tenantId !== session.account.defaultTenantId) throw new Error('AUTHENTICATED_TENANT_MISMATCH');
  const operatorUserId = String(session.account.username ?? session.account.email ?? session.account.id ?? '').trim();
  if (!operatorUserId) throw new Error('AUTHENTICATED_OPERATOR_REQUIRED');
  return { tenantId, operatorUserId:operatorUserId.slice(0,200) };
};

interactionSurveillanceRouter.post('/start',(req:Request,res:Response)=>{
  if(!authorized(req)) return res.status(403).json({ok:false,state:'OPERATOR_REQUEST_REQUIRED'});
  try { const identity=interactionIdentity(req,res); return res.json({ok:true,session:startInteractionSession({...identity,subjectUserId:required(req.body?.subjectUserId,'SUBJECT_USER_ID'),twinId:req.body?.twinId?String(req.body.twinId):undefined})}); }
  catch(error){ return res.status(400).json({ok:false,error:error instanceof Error?error.message:String(error)}); }
});
interactionSurveillanceRouter.post('/:sessionId/observe',(req:Request,res:Response)=>{
  if(!authorized(req)) return res.status(403).json({ok:false,state:'OPERATOR_REQUEST_REQUIRED'});
  try { const {tenantId}=interactionIdentity(req,res); return res.json({ok:true,observation:recordInteractionObservation({tenantId,sessionId:required(req.params.sessionId,'SESSION_ID'),modality:required(req.body?.modality,'MODALITY') as InteractionModality,task:String(req.body?.task??'session observation'),relevance:Number(req.body?.relevance??1),payload:req.body?.payload??{}})}); }
  catch(error){ return res.status(409).json({ok:false,error:error instanceof Error?error.message:String(error)}); }
});
interactionSurveillanceRouter.post('/:sessionId/stop',(req,res)=>{ if(!authorized(req))return res.status(403).json({ok:false,state:'OPERATOR_REQUEST_REQUIRED'}); try{return res.json({ok:true,session:stopInteractionSession(interactionIdentity(req,res).tenantId,String(req.params.sessionId))});}catch(error){return res.status(409).json({ok:false,error:error instanceof Error?error.message:String(error)});} });
interactionSurveillanceRouter.post('/:sessionId/export',(req,res)=>{ if(!authorized(req))return res.status(403).json({ok:false,state:'OPERATOR_REQUEST_REQUIRED'}); try{return res.json({ok:true,data:exportInteractionSession(interactionIdentity(req,res).tenantId,String(req.params.sessionId))});}catch(error){return res.status(404).json({ok:false,error:error instanceof Error?error.message:String(error)});} });
interactionSurveillanceRouter.delete('/:sessionId',(req,res)=>{ if(!authorized(req))return res.status(403).json({ok:false,state:'OPERATOR_REQUEST_REQUIRED'}); try{return res.json({ok:true,...deleteInteractionSession(interactionIdentity(req,res).tenantId,String(req.params.sessionId))});}catch(error){return res.status(404).json({ok:false,error:error instanceof Error?error.message:String(error)});} });
