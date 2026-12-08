// Adapter for the owner's composer. Non-owner/programmatic turns cannot save,
// and a receipt from one conversation is never picked up by another.
export function createToolWorkflowCommands({ workflow, workDirFor }) {
  const recent = new Map();
  const active = new Set();
  const statusID = /^[a-f0-9-]{36}$/;
  const remember = (conversation,receipt) => {
    recent.delete(conversation);
    recent.set(conversation,receipt);
    if (recent.size>64) recent.delete(recent.keys().next().value);
  };
  return async function handle(text,{conversation,owner=false}={}) {
    if (!owner || typeof conversation!=='string' || !conversation ||
        typeof text!=='string' || text.length>4500) return null;
    const trimmed=text.trim();
    if (!/^\/(use|install)(?:\s|$)/i.test(trimmed)) return null;
    if (/^\/install\s*$/i.test(trimmed)) {
      const last=recent.get(conversation);
      if (!last) return {state:'no-verified-run'};
      return workflow.enqueueInstall(last);
    }
    const status = /^\/install\s+status\s+(\S+)$/i.exec(trimmed);
    if (status && statusID.test(status[1])) return workflow.status(status[1]);
    if (/^\/install\s/i.test(trimmed)) return null; // Existing install commands keep their own route.
    const invoke = /^\/use\s+(\S{1,512})\s+([\s\S]{1,4096})$/i.exec(trimmed);
    if (!invoke) return {state:'missing-target-or-task'};
    if (active.has(conversation)) return {state:'tool-job-active'};
    active.add(conversation);
    try {
      const [,target,request]=invoke;
      const workDir=await workDirFor(conversation);
      const job={request,workDir};
      const response=target.startsWith('skill:') ?
        await workflow.replay(target.slice(6),job) : await workflow.use(target,job);
      remember(conversation,response.receipt);
      return {state:'completed',...response};
    } finally { active.delete(conversation); }
  };
}
