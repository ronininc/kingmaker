// Async module loader hook for tests/conversation-terminal-feed/run.ts.
//
// This MUST be a separate file registered via node:module's `register()` (the async,
// worker-thread-backed loader API) rather than the inline synchronous `registerHooks()` API.
// registerHooks()'s sync `load` forces Node's `#loadSync` path, which cannot correctly bridge
// to tsx's own (async) TypeScript-transform loader when a hook falls through via `nextLoad` for
// a .ts specifier — Node throws ERR_INVALID_RETURN_PROPERTY_VALUE because the synchronous chain
// receives tsx's async result before it resolves. `register()` keeps the whole chain async and
// composes correctly with tsx's loader.
export async function load(url, context, nextLoad) {
  if (url.includes('governed-conversation-service')) {
    return {
      format: 'module',
      shortCircuit: true,
      source:
        "export function runGovernedConversationTurn(){ throw new Error('FORCED_TEST_THROW'); }\n"
        + "export function captureVoicePreviewsAsync(){ /* voice-only; noop in this test */ }\n",
    };
  }
  return nextLoad(url, context);
}
