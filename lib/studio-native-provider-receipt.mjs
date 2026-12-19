export function providerNativeBytes(e) {
 return Buffer.from(JSON.stringify(['studio-native-provider-result/1',e.instanceId,e.tenantId,e.orderId,e.jobId,
  e.textSha256,e.leaseTokenSha256,e.attempt,e.provider,e.model,e.responseSha256,e.outputSha256,e.requestsObserved,
  e.done,e.startedAt,e.completedAt]));
}
