# Studio stack: CRM, MCP delegates, Tailscale, Ollama proxy, governance mode

Kingmaker on Hoid Dismas's Mac Studio keeps its own localhost ports (`:3413` engine, `:3091` phone companion) so it can run when Solomon is down.

## Client CRM

With no client CRM configured, Kingmaker uses Ronin Inc's CRM (`https://www.ronininc.org`).

To link any external client CRM:

```sh
# state file: <Kingmaker state>/crm-connector.json
{
  "schema": "kingmaker.crm-connector/1",
  "baseUrl": "https://crm.client.example",
  "origin": "https://crm.client.example",
  "tenantId": "client-tenant",
  "tokenRef": { "keychain": { "service": "com.ronininc.kingmaker.crm", "account": "client-crm" } }
}
```

Or environment: `KINGMAKER_CRM_BASE_URL`, `KINGMAKER_CRM_ORIGIN`, `KINGMAKER_CRM_TENANT_ID`, and either `KINGMAKER_CRM_TOKEN_ENV=CLIENT_CRM_TOKEN` (the name of the secret env var) or the Keychain item above.

The bearer is never written to `connectors.json`, never logged, and never hardcoded. Requests go only to the explicit allowlisted origin.

## MCP delegates

Enabled `hermes-delegate`, `openbot-delegate`, and a configured client CRM MCP connector are synced into `GET /api/mcp/servers` at launch and every minute. A RED proposal that expires after 45 seconds is registered again. Kingmaker never approves the proposal.

## Governance mode

- `KINGMAKER_GOVERNANCE_MODE=commercial` (default): Kingmaker may call Solomon governance at `:3001` or the configured `SOLOMON_KS_*` / `SOLOMON_URL` endpoint.
- `KINGMAKER_GOVERNANCE_MODE=personal` or `obliterated`: Kingmaker stays on its local runtime and does not call or enforce Solomon gates.

Kingmaker's engine and companion ports do not move in either mode.
