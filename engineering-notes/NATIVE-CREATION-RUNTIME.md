# Governed colloquial creation runtime

`createNativeCreationRuntime` in `lib/native-creation-runtime.mjs` implements an explicit proposal/approval/execution API. It is not automatically connected to the installed Kingmaker voice/CLI loop.

Caller supplies a conductor bound to a reviewed catalog, an explicit list of admitted method IDs, a governed planner callback (the model/runtime selected under existing policy), an approval callback, and optional governed reasoner/film producer. `filmQualityTarget` is supplied outside model output.

1. `await runtime.propose(colloquialRequest)` sends the request and only admitted method descriptors to the planner. The planner returns JSON with1..8 sequential `{id,methodId,inputs}` steps. Inputs may use `{$from:{step:'earlier-step',output:'store-name'}}` to compose prior outputs. Unknown IDs/inputs, forward references, unsafe keys and oversized plans are rejected.
2. Proposal binds request, selected method version/hash, inputs and quality target to SHA256. It is frozen and recognized by the issuing runtime. It is not execution authority.
3. `await runtime.execute(proposal,{workDir})` asks caller's approval callback for `{approved:true,proposalSha256}`. Missing/mismatched approval returns approval-required without creating files. Caller must connect this callback to its actual owner approval mechanism, not a model decision or auto-true function.
4. Methods execute in order in unique subdirectories. Outputs are composed as bounded JSON values. The first failed/incomplete/declared result stops the pipeline. Unconsumed original proposals only; no automatic rerun after failure. Receipts retain exact method result and output directories.

## Evidence and limits
Six fixtures cover colloquial request preservation, selection boundary, approval binding, real composed file creation, missing-native-adapter incomplete result, anti-forgery and external fidelity target. Planner/reasoner are fixtures, NOT evidence a live model understood unseen colloquial prompts. Real local file creation is proven; character/material generation is not.

The35 capability methods in catalog/native-asset-methods are staged supply, not automatically admitted. Their read-json jobFile input requires a caller-prepared reviewed job.json in the run workspace; this runtime does not invent or import that file. They currently expose native adapter requirements, not completed creation. Their preparation helper covers only the supported admission contracts.

Remaining production integration: connect admitted-method registry, actual selected model, owner proposal UI/receipt, asset-job preparation, existing job/progress/cancellation surfaces, native adapters, and acceptance checks in the live engine. No universal CLI interception or bypass of existing money/messages/connector/security gates was introduced. This API is callable source, not a claim that installed Kingmaker now creates arbitrary assets from speech.
