# Provider Configuration Operator Checklist

Date: 2026-06-28

## WORKS

- Native Internet Retrieval passes without OpenAI or Anthropic keys.
- Local Governed Reasoning passes without OpenAI or Anthropic keys.
- No-Data Customer Value passes without provider keys.
- `npm run solomon:online-validation-proof` passes when External Provider Reasoning is reported as CONFIG HOLD.

## BROKEN

No provider-key absence is currently treated as a native internet failure. If a future report does that, the report is wrong.

## UNKNOWN

External provider answer quality and latency are unknown until a real provider key is configured and proof is rerun.

## CONFIG HOLD

External Provider Reasoning is CONFIG HOLD until:

- `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` is present in the packaged runtime environment.
- External provider unlock/configuration is enabled.
- Provider health check passes.
- `npm run solomon:online-validation-proof` reports External Provider Reasoning PASS.

## DEFERRED

Do not add provider-key setup to the baseline Customer Zero path. Provider reasoning is an optional enhancement path only.

## Local Voice Configuration Is Separate

Voice provider setup is not OpenAI/Anthropic provider reasoning.

- `SOLOMON_VOICE_PROVIDER=auto|local_asr|browser`
- `SOLOMON_LOCAL_ASR_COMMAND=<local JSON stdin/stdout ASR bridge command>`
- `SOLOMON_LOCAL_ASR_MODEL=<optional local model identifier/path>`
- `SOLOMON_WAKE_PHRASE=Hey Solomon`

If `SOLOMON_LOCAL_ASR_COMMAND` is absent or the command is not found, Solomon must start normally, report local ASR as missing/config hold, and keep typed/manual fallback available. Solomon does not retain raw audio by default.

## Operator Steps If Provider Reasoning Is Wanted

1. Add the selected provider key to the packaged runtime environment.
2. Confirm external provider unlock is enabled.
3. Restart Solomon.
4. Run `npm run solomon:online-validation-proof`.
5. Claim External Provider Reasoning only if that lane reports PASS.
