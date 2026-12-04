# Solomon Chrome Connector 0.4

Solomon's local backend owns requests and checks results. This extension supplies signed-in Google page previews, web research in this Chrome profile (0.4), and optional Claude/ChatGPT website helpers. Cloud models remain external services; Solomon checks their responses locally.

## Private installation on this Mac

Run `node scripts/solomon-setup-chrome.mjs` from the Solomon source checkout, or use **Set up Chrome connector** in a desktop build containing this change. Setup registers the native messaging bridge and puts **Solomon Chrome Connector** on your Desktop. It does not install an extension into Chrome.

1. In Chrome's extension manager, enable Developer mode and choose **Load unpacked**.
2. Select the **Solomon Chrome Connector folder on your Desktop**. Do not select a file, ZIP, or popup.html.
3. Open Chrome's puzzle-piece menu → **Solomon Chrome Connector**.
4. Enter the signed-in Google account email, select the Claude/ChatGPT helper switches you want, and press **Connect to local Solomon**.
5. Keep Solomon running on port 3001. A successful popup says **Connected directly to Solomon**. No localhost Chrome tab is needed for this connection.
6. Stay in the Solomon cockpit. Use its microphone or command box. Ask Solomon: **Summarize my Google Workspace**. For a client: **Search my Google Workspace for "client name"**.

The old localhost content-script connection is retained as fallback if the native host is unavailable. The native bridge is installed for Google Chrome on macOS, for the current OS user. Other platforms need separate installation support.

## Updates

The connector updates with the Solomon app; there is nothing to download. Setup records where the folder you loaded lives. Each time Solomon starts, it compares the connector bundled in the app with that folder. When the bundled one is newer, Solomon checks it against the fingerprint the app was built with (`desktop/chrome-extension-update.mjs`), copies it beside the folder and swaps it in. The old version is kept next to it, hidden, for rollback (`node scripts/solomon-setup-chrome.mjs --rollback`). The native host then tells the running connector that a newer version is on disk. The connector reloads itself at a quiet moment, once per version (`update-handshake.js`).

One click is still needed in two cases. Solomon's status line says which: the first update from a connector older than 0.3.4, which cannot reload itself, and an update that asks Chrome for new access. In both cases, open Extensions → Manage Extensions in Chrome and press the reload arrow on Solomon Chrome Connector. Solomon never bypasses Chrome's own permission prompt.

Changing any file here requires a higher `version` in `manifest.json`, because installed connectors only update to a newer version. `node scripts/solomon-extension-version-guard.mjs` fails the build otherwise. After bumping, record the new version with `--write`.

## Web research in this Chrome (0.4)

Solomon's research searches in this signed-in Chrome profile first (`web-read.js`): a normal search results page (Google by default; `SOLOMON_BROWSER_SEARCH_ENGINE` picks bing, duckduckgo, brave, or any https template with `{q}`), GitHub's own search for repository, code and issue questions (code search and private repos work because you are signed in), and your own account pages on sites you are signed into ("my GitHub notifications", "my Cloudflare dashboard"). A page that walls off Solomon's anonymous fetch (sign-in, bot wall, rate limit) is read once more here.

- One background tab at a time, closed after the read. Visible text and links only, within fixed size limits.
- Read only: nothing is clicked, typed or submitted; no cookies, storage or page script are read or run. A page showing a password field returns SIGN_IN_REQUIRED. Solomon never types passwords. CAPTCHAs are reported, never solved.
- Solomon chooses every address and screens it before Chrome sees it, the same way it screens its own fetches: Online Mode, network policy, https and public addresses only, and the inbound-only customer-data check. The extension re-checks https and refuses local addresses.
- Every read is recorded in Solomon's ledger as hashes (address, content), never the page text.
- The search APIs stay as the fallback. Settings ▸ Web research source: **browser-first** (default), **api-first**, or **api-only** (never this Chrome). When the connector is not connected, Solomon says so in the answer and uses the APIs.
- Platforms are data: built-in GitHub, Cloudflare, Vercel, Netlify and Hugging Face; add your own in `<Solomon data>/browser-platforms.json`.

This version asks Chrome for access to https sites. It cannot reload itself into new access: open Manage Extensions and press the reload arrow on Solomon Chrome Connector once.

## Current scope

- Gmail list previews, Drive file listings, Calendar's displayed schedule; maximum 12 entries per service. These are not full message/document contents or a complete account history.
- Only the requested account, verified in Google's visible account control. English Google interface is currently required.
- Fixed Google operations. No arbitrary JavaScript, business-account edits, cookie access, token extraction, or login bypass. The helper adapter only fills and submits its own fresh AI chat composer. Returned text never becomes a browser command.
- Local backend validates tenant, job, account and service, filters recognized injection text, formats previews locally and records a receipt. The Google reader does not automatically send Google content to a cloud model.
- The native messaging host accepts only this extension identity and forwards fixed jobs/results to 127.0.0.1:3001. It cannot execute arbitrary commands or contact arbitrary URLs. Helper jobs pass through the existing delegation verifier.
- A green connection status proves heartbeat only. Successful Google reads require checked page results. The center tab display is a separate user-selected live view.

## Distribution

## Website helper limitations

The website adapters are experimental: composer and reply selectors must be verified on your current account UI. Provider interface changes, login challenges, usage limits, or long responses stop the job with a reported error. Website calls do not provide API token accounting or a guaranteed token budget. Local timeout limits waiting; it cannot guarantee the provider has stopped server-side generation.

Helpers run in new background tabs, which close after collection or failure; submitted chats remain in provider history. The selected provider may apply its own personalization and tool behavior. Solomon does not execute returned code or give the helper new local permissions. User commands and results stay in Solomon's cockpit. Microphone input and tab sharing still require their normal browser permissions. Readiness heartbeat is not proof of a successful helper reply.

The ZIP is a source upload package, not an installable extension. Ordinary store installation needs Chrome Web Store publication and review. The embedded public key stabilizes the private build identity; after store registration, verify the assigned store ID/key and rebuild the native host allowlist for that identity before distribution. No private signing key is bundled.
