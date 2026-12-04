# Tomorrow Deployment Gate

`npm run solomon:tomorrow-deployment-gate` is the fastest full-README deployment checkpoint for the next morning build. It runs the required mission runtime, connector orchestration, North Star completion, personal console bridge, server build, app build, and shell/dashboard validation gates with provider tokens unset.

The gate is truth-first:

- Solomon remains a voice-operated Digital Twin operating environment, not a chatbot.
- Voice and typed fallback must route through the same governed runtime.
- Native internet and connector transports use machine networking only when configured.
- Every connector write still requires a proposal, capacity gate, EvidencePacket/Digital Twin requirement, approval, and operator confirmation.
- Optional release gates such as package test, clean install validation, deployment runtime proof, data leakage proof, and primary constant audit are visible. Package/deployment gates are not marked ready unless run and passed.

Run optional package/deployment gates with:

```bash
SOLOMON_RUN_PACKAGE_GATES=true npm run solomon:tomorrow-deployment-gate
```

If optional gates are `NOT_RUN`, the result is not public-release-ready. This is intentional and prevents fake readiness.
