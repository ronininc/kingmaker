# Optional cloud providers (owner only)

This lane is separate from local models and the normal Kingmaker router. It is disabled in the sense that there are no automatic calls, background sessions, cloud fallbacks, persistent keys or subscription checks. Nothing is sent until a human at the visible terminal explicitly confirms one particular request.

- `kingmaker provider list`: list the reviewed providers; no network.
- `kingmaker provider open uncensored-ai`: open the official membership site in the person's browser. Enter credentials directly there. The provider's browser membership is not an API entitlement and Kingmaker does not inspect browser state.
- `kingmaker provider docs uncensored-ai`: official API page. It documents the OpenAI-compatible API root, `uncensored-lm` / `uncensored-lm-respectful`, and credits separate from Pro membership. On 2026-12-25 the page listed $0.05 per inference; recheck the provider price and your credit balance before sending.
- `kingmaker provider ask uncensored-ai uncensored-lm`: interactive terminal only; enter one text prompt, review its exact text/model/destination and the listed charge, type SEND only if you approve, then enter the provider API key in the hidden prompt. The request accepts text only, is bounded to 512 output tokens, and sends no files, history, tools or Brain Library material. The key remains in process memory for the one request. No retries or fallbacks. A provider error can still incur a charge, so review the credit ledger before trying again.
- `kingmaker provider open freebuff`: manually open the official Freebuff website. Its terms require a person to initiate and remain present. There is intentionally no Freebuff API relay, automation, ad handling or connector entitlement. The launcher does not share code, files, prompts or agent history with the service.

Sources: https://uncensored.ai/api (OpenAI SDK sample), https://freebuff.com/terms-of-service (personal human-operated sessions). Both remain subject to vendor terms and changes. No privacy, zero-retention, access, subscription, free-usage or live readiness claims are made.

Adding a new provider requires review of actual vendor docs and pricing and an explicit fixed HTTPS endpoint, model list and cost in the provider registry. The one-shot consent and transport are reused. The browser URL is separate from the API URL. Do not put keys in shell history, prompts, config, arguments, logs or source.
