# Workflow intake boundary

The GitHub file reader here is an unregistered adapter candidate, not an installed connector or runnable skill. There is no direct Kingmaker command for it and it cannot qualify a plugin.

Use Kingmaker's existing connector registry and CLI/MCP bridge. Intake must identify and pin the CLI interface, record the actual MCP tool schemas from the existing hub, and run REA review of the exact source. When a native executable is included, obtain the static Ghidra receipt through the existing REA R&D or Scripture Armor route for that executable; source-only inputs cannot produce a binary receipt. Do not execute retrieved code during intake. Do not mark it installed without actual registration evidence.

A reviewed recipe belongs in the method store as an executable skill that calls the admitted tools. A README, a copied skill document, a fetched workflow file or a CLI help screen alone does not prove the method can run. After one-time tool/method enrollment, approved routine scope can run without a new intake approval; external writes still follow the host's existing authorization.

The adapter accepts the existing MCP host's already-admitted `get_file_contents` binding and actual tool schema. It does not register a server, use the anonymous REST reader as fallback, or take a credential. A directory read at a pinned SHA establishes the expected blob SHA and size; the subsequent text read must match both and carry the same repository/commit/path resource URI. Files are returned as source only. The host still has to supply its real admitted binding before this route can be used.

The owner runtime can bind a chosen GitHub tenant/server/repository/exact
commit using `bindOwnerGitHubWorkflowIntake`. It uses the native server
and tool catalogs, pins the first-party GitHub MCP endpoint, and invokes
only its registered source-reader through the host's admitted dispatcher.
It never enrolls a server, collects a token, or reuses laptop credentials.
A native hub invocation binding and separately authorized Studio enrollment
are still needed; this candidate is not registered on the live Studio.

Sculta has a separate owner-selected route: `createScultaIsolatedRunner`
with a real admitted Node executable hash and the independently installed
0.4.7 package. The committed runtime file hashes are derived from the pinned
tarball, not copied vendor binaries. Supply the resulting runner as
`scultaMcpRunner` on the typed integrity-reviewed method only. It opens a
fresh job-private stdio session, validates tool metadata, calls one strict
host-generated primitive with the fixed part.glb output, and closes.
The wrapper never registers raw eval/inspect/tx/export, handles .blend, or
falls back outside the sandbox. No package installation, approval, or native
proof is implied by the source and staging receipt.
