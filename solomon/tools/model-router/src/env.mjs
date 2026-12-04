// Child processes get a minimal environment. Provider keys that happen to be
// exported in the operator's shell (OPENAI_API_KEY, ANTHROPIC_API_KEY, ...)
// never reach the router or a forwarder: a forwarder receives exactly one
// credential, over IPC, from the supervisor.

const KEEP = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "SystemRoot",
  "TEMP",
  "TMP",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "SMR_HOME",
  "SMR_PORT",
  "SMR_NATIVE_OPENAI_BASE",
  "SMR_NATIVE_CHATGPT_BASE",
  "SMR_FORWARDER_IDLE_MS",
];

export function minimalEnv(extra = {}, source = process.env) {
  const env = {};
  for (const name of KEEP) if (source[name] !== undefined) env[name] = source[name];
  return { ...env, ...extra };
}
