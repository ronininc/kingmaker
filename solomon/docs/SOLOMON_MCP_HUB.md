# Solomon MCP Hub

Any MCP server the owner connects — a local command over **stdio** or a URL over **Streamable HTTP** —
becomes tiered, reviewable, network-policed catalog tools, with **no per-server code**. Each server is one
tool provider `mcp:<serverId>`; each tool is `mcp:<serverId>:<toolName>`. The agent loop, the broker and
the ToolGate (control-surface contract `server/src/runtime/control-surface/contracts.ts`) treat them like
every other tool: nothing runs without an approval, and nothing is enabled until the owner reviewed it.

## Files

| File | Role |
| ---- | ---- |
| `server/src/runtime/mcp/jsonrpc.ts` | JSON-RPC shapes, ids, NDJSON + SSE framing, the error vocabulary |
| `server/src/runtime/mcp/stdio-transport.ts` | child process (`shell:false`), hard launch refusals, minimal env, 8 KB stderr ring |
| `server/src/runtime/mcp/launch-shape.ts` | the allowlist of recognised MCP launch shapes (anything else is an UNRECOGNISED-launch RED card) |
| `server/src/runtime/mcp/http-transport.ts` | Streamable HTTP (JSON or SSE), session id + protocol header, destination policy |
| `server/src/runtime/mcp/client-session.ts` | the protocol-complete client (initialize, paging, cancel, list_changed, ping) |
| `server/src/runtime/mcp/classify.ts` | raise-only tiering + tool hash |
| `server/src/runtime/mcp/registry.ts` | `cs_mcp_servers` / `cs_mcp_tools`, review state, vault secrets, ledger |
| `server/src/runtime/mcp/session-pool.ts` | ≤ 3 live sessions (LRU), 5 min idle close, per-server breaker |
| `server/src/runtime/mcp/mcp-provider.ts` | the `ToolProvider` per server |
| `server/src/runtime/mcp/register.ts` | `registerMcpHub()`, the `mcp-add-stdio` continuation, `catalog.changed` |
| `server/src/routes/mcp-servers.ts` | `/api/mcp` |
| `app/src/dashboard/mcp/McpServersPanel.tsx`, `mcpApi.ts` | the operator UI (Settings → MCP servers) |
| `server/src/runtime/generic-mcp-connector.ts` | legacy `mcp_generic` connector, now built on the same client |

## The client (what "protocol-complete" means here)

- `initialize` with `protocolVersion: "2025-06-18"`, `capabilities: {}` and `clientInfo`; the server's
  answer is accepted only if it is `2025-06-18`, `2025-03-26` or `2024-11-05`; then
  `notifications/initialized`.
- HTTP: `Accept: application/json, text/event-stream`; the reply may be JSON or an SSE stream, parsed
  incrementally (a server→client request arriving mid-stream is answered while the call is open). The
  `Mcp-Session-Id` from initialize is resent; `MCP-Protocol-Version` is sent after initialize; `202` is the
  answer to a notification; a `404` on an established session triggers **exactly one** re-initialize and
  retry; `DELETE` ends the session on close; `401` is `MCP_AUTH_REQUIRED`; redirects are never followed.
  A best-effort GET stream receives server-initiated notifications (tools/list_changed).
- `tools/list` follows `nextCursor` for at most **20 pages / 500 tools** (then `truncated: true`).
- Every request has a deadline (20 s). On timeout or abort the server is sent `notifications/cancelled`.
- `notifications/tools/list_changed` → re-list → the registry reconciles → `catalog.changed`.
- `ping` from the server is answered. **`sampling/createMessage`, `elicitation/create` and `roots/list` are
  refused with JSON-RPC `-32601`**: an MCP server never borrows Solomon's model, never questions the owner
  through a side channel and never enumerates the owner's filesystem roots.
- Proven against the **real official SDK** (`@modelcontextprotocol/server` 2.0.0, resolved from
  `server/package.json`): stateful and stateless Streamable HTTP, and stdio.

## stdio launch rules

- `spawn(command, args, { shell: false, cwd })` — arguments are never re-parsed by a shell.
- **Recognised launch shapes (an allowlist, `server/src/runtime/mcp/launch-shape.ts`).** Earlier rounds screened
  argv against a per-interpreter **denylist** of inline-code spellings (PowerShell prefixes, julia/emacs
  abbreviations, deno, runner modules …); six review rounds each found a new spelling, because a denylist over
  every interpreter's argv grammar cannot be complete. It was replaced by an allowlist of recognised MCP launch
  shapes, parsed strictly token by token with **no interpreter option anywhere before the server's own argv**:
  1. `npx [-y|--yes] <npm-spec> …`, `pnpm dlx <npm-spec> …`, `bunx [-y|--yes] <npm-spec> …`
  2. `uvx [--from <pypi-spec>] <package> …`, `pipx run [--spec <pypi-spec>] <package> …`
  3. `node|python3|python <script> …`, `deno run <script> …` — the script is an existing regular file (by realpath)
     with the runtime's extension, inside an **allowed MCP server folder**, with no interpreter option before it.
     `deno` also reads settings from the working folder (`deno.json(c)`, `package.json`, `node_modules`, `.npmrc`,
     `import_map.json` up the folder chain), so any such file on the working folder's chain must itself sit in an
     allowed folder.
  - **Not recognised (integrator decision, fixer round 91): `python3|python -m <module>` and `bun <script>`.** Several
    review rounds of python -m heuristics (stdlib / runner names, namespace vs regular packages, `__main__` and
    `__pycache__` realpaths, `site-packages` / `*.dist-info` folders, argv paths) and bun working-folder checks
    (`bunfig.toml` preloads, `.env`) each found another way the line ran something other than what the card said:
    which code a module name runs depends on `sys.path`, the working folder and installed packages, and bun reads
    preload settings from the working folder. Both are now UNRECOGNISED launches — still allowed, still a RED
    proposal, but the card opens with the UNRECOGNISED banner and the full verbatim launch line and only a typed
    operator can confirm. Run an installed Python server through `uvx` / `pipx`, a folder script with
    `python3 <script.py>`, and a bun-written script with `node` / `deno run` if it is to be recognised.
  4. `docker|podman run [--rm] [-i|--interactive] [-e|--env NAME]… <image> …` — any other option (`--privileged`,
     `-v`, `--network`, `--pid`, `--entrypoint`, `-e VAR=value` …) is not the shape
  5. an absolute path to an executable file inside an allowed MCP server folder that is not a shell, interpreter,
     wrapper or package runner, and is a **native** executable of this computer's own format and CPU (ELF on Linux,
     Mach-O on macOS, PE on Windows — the header is validated, not just the magic bytes: a text file that merely
     starts `MZ=1; …` or `\x7fELF…` is refused by the kernel and run by `/bin/sh`, and a binary for another CPU does
     not run natively). A native binary that loads code by a path RELATIVE to the working folder is not shape 5
     either: an ELF `PT_INTERP` without a leading `/` (the kernel opens the loader from the working folder), an
     `RPATH` / `RUNPATH` with a relative or empty entry (only absolute and `$ORIGIN` entries are accepted), a
     `DT_NEEDED` with a relative slash path; a Mach-O `LC_LOAD_DYLINKER` / `LC_LOAD_*DYLIB` / `LC_RPATH` that is not
     absolute or `@executable_path` / `@loader_path` / `@rpath`, or an `LC_DYLD_ENVIRONMENT`. On **Windows** the DLL
     search order includes the working folder and cannot be read from a PE header, so a program launch there is
     recognised only when its working folder is an allowed MCP server folder. A `#!` script
     is not shape 5: its interpreter line hands the file to an interpreter the launch line does not show, which may
     read settings from the working folder the proposer picked (`#!/usr/bin/env bun` loads a working-folder
     `bunfig.toml` preload; `env -S deno run` reads `deno.json`; `env -S python3 -m pkg` searches the working
     folder). A `#!` script, or any other non-native file (which the system would hand to a shell), is an
     UNRECOGNISED launch; run a folder script as `node|python3|deno run <script>` (shape 3) to have it recognised.

  Everything after the recognised prefix is the **server's own argv** and is passed through as data — never re-read
  as interpreter flags, since the interpreter and what it runs are already fixed (`node server.js -e prod` is the
  script's `-e`; `npx -y x pwsh -Command y` is package `x` given those words). Package and image names must
  be plain registry names (no URL, `git:`, `file:`, path, alias or tarball). A name or version the runner itself
  reads as a **local file** is not a registry name: npm reads a name or version ending `.tgz` / `.tar` / `.tar.gz` as
  a tarball path (`npx -y x@evil.tgz` installs and runs a tarball from the working folder), pip / uv read a wheel /
  sdist / archive name (`.whl`, `.tar.gz`, `.zip`, `.egg` …) as a path, and pipx runs a `.py` name as a script — all
  UNRECOGNISED. So is an npm version / tag starting with `.` (`npx -y x@.` / `x@..` install and run a working-folder
  DIRECTORY), a `package.json` on the working folder chain that declares `bin`, `directories` or `workspaces` (npx
  runs the local project's own bin before the registry package), a `node_modules/.bin/<spec as typed>` on the chain
  (npx looks up `.bin/x@1.0.0` for `npx -y x@1.0.0`, not only `.bin/x`), and a `__pypackages__` folder on the chain (pipx
  run executes `__pypackages__/<py>/lib/bin/<app>` from the working folder). **A registry package or image is trusted
  by name** — Solomon cannot know what an arbitrary package does. The runner-name list (interpreters, package
  managers, and well-known code-runner packages such as `tsx`, `cross-env`, `nodemon`, `concurrently`, `dotenv-cli`,
  `coffeescript`, `hy`, `coverage`) is a courtesy that catches the obvious cases, not a complete list. What is
  enforced: for shapes 1, 2 and 4, a server argv that names a shell / interpreter / runner (also as the first word
  of a quoted command string) or carries an inline-code / exec option (`-c`, `-e`, `--eval`, `--exec`, `--command`,
  `--require`, `--import`, `--loader`, `--preload` …) makes the line UNRECOGNISED (typed confirmation only) — so
  `npx -y x pwsh -Command y` is no longer presented as "package x". A runner (`npx`, `uvx`, `node`,
  `docker` …) is recognised only when it IS the one this computer's `PATH` finds — an executable merely named `npx`
  elsewhere is not presented as npx. A package runner whose working-folder chain holds a local `node_modules/<pkg>`,
  `.npmrc`, `bunfig.toml`, `.yarnrc*`, `uv.toml`, `pyproject.toml` or `pip.conf` (they change which package / which
  registry runs) is not recognised. The working-folder chain is walked both as written AND by its realpath (a runner's
  getcwd() is the real folder, so a symlinked working folder would otherwise hide an `.npmrc` / `uv.toml` /
  `deno.json` above the link's target), and the hub classifies and spawns with the working folder's realpath taken
  at the spawn-time re-check. Env: a recognised launch may configure only credential-named variables (`…_TOKEN`,
  `…_API_KEY` … — values sealed or `vault:` references) and `LANG`/`LC_*`/`TZ`.
- **Allowed MCP server folders**: the hub option `serverDirs`, `SOLOMON_MCP_SERVER_DIRS` (a path list) and
  `<data root>/mcp-servers`. The launch's working folder is never made one by being chosen (the proposer
  chooses it); it counts only when it already is (by realpath) an allowed folder or inside one.
- **Anything else is an UNRECOGNISED LAUNCH — not refused, not screened.** It still becomes the RED proposal, but
  the card OPENS with "UNRECOGNISED LAUNCH — this does not match any recognised MCP server launch shape (<reason>),
  so I cannot tell you what it will do. Confirm it only if you wrote this exact command yourself, and only on the
  screen." followed by the complete launch line. The shape (`recognised:<kind>:<target>` — for a script (shape 3) or
  program (shape 5) `recognised:<kind>:<realpath>#sha256:<hex of the file's bytes>` — or `unrecognised`) is part
  of the approval-bound args and is **re-checked at confirmation** (a script that vanished, a shadowing file dropped
  into the folder … refuses the confirmation) **and again at every spawn**: when what the line is no longer matches
  the confirmed `config.launchShape` (a later `.npmrc`, `bunfig.toml`, `node_modules` shadow, or a script swapped for
  a symlink out of the allowed folder, a script / program whose BYTES changed in place, or a working folder that now
  resolves the script to another file), nothing is spawned (`MCP_SPAWN_REFUSED`), the server's status becomes
  `changed` (sticky, ledgered as `mcp.server_launch_changed`; its provider reports CONFIG_HOLD) and it is not started
  again until it is removed and re-added for review. The spawn then execs the **realpath the re-check hashed**
  (shape 5: the program; shape 3: the script, in its argv slot), so a symlink re-pointed between the check and the
  spawn cannot redirect it (`pinnedStdioLaunch`). An unrecognised launch can be confirmed only by a **typed operator**
  (the on-screen card with its challenge words) — a spoken yes is refused, because an argv cannot be meaningfully
  read aloud. The server is persisted with `config.launchShape` and the panel labels it.
- **Hard refusals that hold whatever the shape** (`validateStdioLaunch`): a POSIX shell / `cmd` as the command
  (also behind `env`) with `-c` (or any flag bundle containing `c`), `--command`, `fish -C`, `cmd /c|/k|/r`, or a
  shell-metacharacter argument; `env -S`/`--split-string` and any other `env` option except `-i` (`env` is parsed
  exactly as `env` parses it: every pre-command `x=y` is an assignment); a **Windows batch file** (`.cmd` / `.bat` in
  any case, with trailing dots / spaces or an NTFS `:stream` suffix — Windows runs it through `cmd.exe`, which
  re-parses every argument, and a bare name never resolves to one); NUL / newline in the command, NUL in an
  argument, more than 64 arguments or one over 4096 characters; a malformed env name.
- Loader / startup-hook env names are refused (`LD_*`, `DYLD_*`, `NODE_OPTIONS`, `NODE_PATH`, `PYTHONPATH`,
  `PYTHONSTARTUP`, `PERL5OPT`, `RUBYOPT`, `BASH_ENV`, `ENV`, `PATH`, `JAVA_TOOL_OPTIONS`, …): they make the
  child run code the confirmed command line does not show (also `GIT_*`, `DOTNET_*`, `CORECLR_*`, `CLASSPATH`,
  `JAVA_HOME`, `R_PROFILE*`, `PAGER`/`EDITOR`, `JULIA_DEPOT_PATH`/`JULIA_LOAD_PATH`/`JULIA_PROJECT`/`JULIA_PKG_*`,
  `EMACS*`, `ALTERNATE_EDITOR`, …).
- Install-steering / config-root env names are refused (`UV_*`, `PIP_*`, `PIPX_*`, `POETRY_*`, `CONDA_*`,
  `YARN_*`, `PNPM_*`, `BUN_*`, `DENO_*`, `GEM_*`, `CARGO_*`, `GOPROXY`/`GOFLAGS`/…, `DOCKER_*`, `HOME`,
  `USERPROFILE`, `APPDATA`, `XDG_*`, CA-bundle overrides like `NODE_EXTRA_CA_CERTS`/`SSL_CERT_FILE`): they
  change WHICH package, index or config the launcher uses, so `uvx mcp-server-git` would install something else.
- The program is resolved to an **absolute path at proposal time** (a bare name through `PATH`; a relative
  path is refused), and the working folder is explicit and absolute; both are what the card shows and what
  the approval is bound to.
- The child env is **only** `PATH`, `HOME`, `LANG`, `TMPDIR` plus the configured variables. The child `PATH` keeps
  only **absolute** entries: an empty (`a::b`, leading / trailing `:`) or relative (`.`, `bin`) entry is searched in
  the child's working folder by every lookup it makes (`#!/usr/bin/env node` in npx ran a `./node` planted there). A configured
  value `vault:<credentialId>` is resolved at spawn through the credentials vault (audited) — only when the
  credential records THIS tenant as its owner (no owner = refused), is an API key or token (never a saved
  site password / login), and is not another MCP server's sealed secrets.
  **`SOLOMON_*` variables are never passed** — not inherited, not configurable.
- stderr is kept in an 8 KB ring buffer for diagnostics. A child exit closes the transport
  (`MCP_TRANSPORT_CLOSED`).

## Network policy (the `mcp` outbound channel)

- A **loopback** URL (`localhost`, `127.0.0.0/8`, `::1`) is always allowed — a local MCP server works
  offline. stdio servers never touch the network.
- Anything else must pass, in order: the URL shape screen (`screenUrl`: http/https, public ports, no
  userinfo); **no non-public IP literal** (`169.254.169.254`, `10/8`, `192.168/16`, …);
  `assertOutboundChannelAllowed('mcp', url)` — **OFFLINE and SAFE_LOCAL block it**, STANDARD requires the
  channel to be approved and TLS; and a DNS screen (every resolved address must be public).
- **DNS pinning**: the hostname is resolved once when a transport starts, and every request of that
  transport (POST/SSE, the GET stream, DELETE) connects only to the validated address (`createPinnedFetch`:
  a lookup that answers nothing else; TLS SNI and certificate identity still use the real hostname). A
  later DNS answer (rebinding to `169.254.169.254` / `10.x`) is never used; a new session re-screens.
- To use a remote MCP server in STANDARD mode, `mcp` must be in `SOLOMON_APPROVED_OUTBOUND_CHANNELS`
  (desktop main owns that list). A refused destination is `MCP_POLICY_BLOCKED` and no byte leaves.
- The legacy `mcp_generic` connector lane asserts the same `mcp` channel, is bounded by the connector
  transport timeout, and its transport failures count toward the connector breaker.

## Risk tiering (raise-only)

`tier = max(annotation tier, name/description tier)`:

- **Annotations** (the server's untrusted claims): `readOnlyHint: true` → READ; `destructiveHint: true` →
  RED; `openWorldHint` → YELLOW (external write); anything else → YELLOW.
- **Name/description** (`classifyGhostTool` + a destructive/money/secret pass): a read verb → READ;
  a mutating or unknown verb → YELLOW; delete/remove/destroy/drop/… → RED; password, payment/money,
  CAPTCHA, OAuth, sign-up, terms → **PROHIBITED** (never enabled; Solomon prepares, the owner performs).
- Annotations can **never loosen** the name-verb result: `readOnlyHint` on `delete_x` is RED;
  `readOnlyHint` on `send_email` is YELLOW. A READ tier needs both reads to agree.
- Every MCP tool is `touchesPrivateData: true` and `untrustedDescription: true`, so even a READ call needs
  the broker's approval (AUTO for an owner principal, per the broker policy).
- An operator tier override may only **raise** the tier.

## Review model (tool poisoning / rug-pull defence)

- `toolHash = sha256(canonicalJson({name, description, inputSchema, annotations}))`.
- A newly discovered tool is `review_state 'new'` and **disabled**.
- Review (operator_typed) approves the tool **at the hash the operator was shown** and enables it: the panel
  sends `{toolId, toolHash}` for the row it rendered, and a definition that changed in between (a rug-pull
  via `list_changed` between render and click) is refused with "changed since you looked; re-review" —
  never approved unseen. Enabling without the hash is refused. "Enable all read-only" approves READ-tier
  tools that are `new` (or approved, unchanged and switched off), each at the hash classified READ; a
  `changed` tool is never bulk-approved.
- Any change to the hash (a description edit, a schema change, new annotations) → `'changed'` and
  **disabled** until reviewed again. Vanished tools are removed.
- The provider re-checks the registry on every call (enabled, approved, hash unchanged, not PROHIBITED).

## Execution

- The ToolGate (authority spine) is the only caller of `provider.execute`. The provider refuses any call
  without `ctx.approvalId`, any call for another tenant, and any unreviewed/changed tool — with **zero MCP
  traffic**.
- The result becomes plain text (≤ 4000 chars) that passed `runToolResultRails` and is wrapped by
  `markUntrusted`; instruction-like text is **flagged**, never obeyed; `untrusted: true` always.
- `verified = !isError`, with the honest detail `'tool-reported'` (the server said so; Solomon did not
  observe the effect).
- Deterministic grammar: `use|call|run <tool> [on|with|from <server>]` for enabled tools with no required
  arguments.
- `status()`: LIVE (reviewed tools on; connects on first use), DISABLED (nothing reviewed, or the breaker
  is open), CONFIG_HOLD (auth required, or blocked by the network policy).

## Sessions (8 GB budget)

At most **3** live sessions (least-recently-used idle one evicted), closed after **5 minutes** idle, one
breaker per server (**3** transport failures → open for **60 s**; tool-level errors never count, and
neither does `MCP_POOL_BUSY` — every local slot busy past the wait bound is our congestion, not the server's). The kill
switch calls every provider's `shutdown()`, which closes the session and its child process.

## Secrets

`config_json` never holds a secret: HTTP header values and stdio env values (plain ones too, at rest) are sealed in the operator's
credentials vault (`server/src/storage/credentials-vault.ts`, AES-256-GCM, separate key) and the row holds
only `secret_ref = vault:<credentialId>`. A credential-looking command-line argument or URL query parameter
is refused (it would otherwise be stored in clear). Removing a server revokes its vault credential. The
registry suite scans every file under the runtime root (SQLite DBs, WAL, logs) for the plaintext.

## Adding a server

- **HTTP**: `POST /api/mcp/servers {transport:'http', label, url, headers?}` — needs `operator_typed`
  (the desktop nonce or a real bearer session). Persisted, then test-connected.
- **stdio**: `POST /api/mcp/servers {transport:'stdio', label, command, args, env, cwd?}` — the launch spec passes
  the hard refusals, is classified against the recognised launch shapes, and becomes a **RED broker proposal**
  (origin `mcp-add-stdio`, "it executes code"). The card reads "Run the program `<absolute path>` with arguments
  `[…complete list…]` in the folder `<absolute cwd>`, with environment variables `NAME="plain value"`,
  `NAME (value sealed)`, `NAME (stored credential "<display name>")` …, on this computer as a local MCP server named
  "<label>" — a recognised MCP launch: <shape> (launch digest …)", or, for an unrecognised launch, opens with the
  UNRECOGNISED LAUNCH warning. The real program comes first, the proposer-chosen label last. The argument list is **never truncated**,
  and every char outside printable ASCII (U+0085 NEXT LINE, an EN DASH, a zero-width space …) is shown escaped as
  `\uXXXX`, so nothing on the line is invisible. Env
  values are shown **in clear** unless the NAME says it is a credential (`…_TOKEN`, `…_API_KEY`, `…_SECRET`,
  `…PASSWORD`, `…_KEY`, …) or the value is a `vault:<id>` reference; a credential-looking value under a plain
  name, or a plain value over 512 characters, is refused (a seal the name did not announce could hide what
  steers the server). The shown values are part of the approval-bound args, and the continuation refuses if
  what would run differs from them. Credential values are staged in memory only (the proposal carries their
  names and a digest, never values). The owner
  confirms on the proposal card with the typed challenge; the continuation consumes the approval, seals the
  env, persists the server and runs test-connect. A local process may propose (prefixed "A local program is
  asking me to…"); only the owner can confirm.

## API (`/api/mcp`, tenant always server-bound)

| Method | Path | Principal |
| ------ | ---- | --------- |
| GET | `/servers` | session |
| POST | `/servers` | http: operator_typed; stdio: RED proposal |
| POST | `/servers/:id/test` | operator_typed |
| POST | `/servers/:id/refresh` | operator_typed |
| DELETE | `/servers/:id` | operator_typed (vault cleanup) |
| GET | `/servers/:id/tools` | session |
| POST | `/tools/review` `{tools: [{toolId, toolHash}], enable, tierOverride?}` (legacy `toolIds[]` can only disable) | operator_typed |
| POST | `/servers/:id/enable-read-only` | operator_typed |

Without the principal verifier every mutation answers `503 authority_unavailable` (fail closed).

## Ledger

`mcp.server_added`, `mcp.server_removed`, `mcp.tools_changed`, `mcp.tool_reviewed` (ACTION records, no
secrets), each written in the same governed transaction as the registry change.

## Connector permission grants

`mcp_generic` is a permission-grant connector; grant confirmation is principal-derived (see
`docs/SOLOMON_CONNECTOR_PERMISSION_GRANTS.md`).

## Known limits

- MCP OAuth (protected-resource discovery, dynamic client registration) is **deferred**: a 401 is shown as
  "auth required"; a static bearer header is the supported credential.
- Tools only: resources, prompts and completion are not consumed yet.
- The legacy HTTP+SSE (2024-11-05 two-endpoint) transport is not implemented; a 2024-11-05 server that
  speaks Streamable HTTP is accepted.
- A script / program is hashed at the spawn-time re-check and then exec'd by path: someone who can WRITE inside an
  allowed MCP server folder could still rewrite the file's bytes in the instant between the hash and the exec (the
  realpath is pinned, the bytes are not re-read by the kernel from the hashed copy). Allowed folders are the owner's.
- The sha256 binding covers the script / program file itself, not the modules a script imports from its allowed
  folder (the allowed folder is the owner's code; a change there is not detected by the hash).
- Windows: `node.exe` / `python.exe` and the runners they start look up programs and DLLs in the working folder in
  some cases (libuv / CreateProcess search the current folder first); only shape 5 is restricted to an allowed
  working folder on Windows. Batch files are refused outright.
- Solomon does not expose itself as an MCP server (the `external_agent` principal is reserved for that).
- The Ronin CRM and `crm-connector-mcp` bindings still use `GenericMcpConnector` directly (their API is
  unchanged; they now get the protocol-complete client).

## Verify

```bash
npm run test:mcp-client-conformance     # real SDK: stateful, stateless, stdio
npm run test:mcp-registry-provider      # registry, provider, routes, pool, secrets
npm run test:generic-mcp-connector      # legacy lane (+ stateful SDK, OFFLINE, timeout, breaker)
npm run test:connector-permission-grants
```
