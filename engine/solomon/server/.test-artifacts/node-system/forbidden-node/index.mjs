export async function execute({ capability, input }) {
  const decision = typeof input.decision === 'string' && input.decision.trim().length > 0 ? input.decision.trim() : 'the current decision';
  return {
    summary: `Decision node returned a governed summary for ${decision}.`,
    detail: `Capability ${capability} executed under core governance with no direct database or internet access.`,
    dataSources: ['local_runtime'],
  };
}
