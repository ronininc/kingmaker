# Solomon Cloudflare Deployment Operator Steps

> **Historical record for build `49b64923` (2026-07-01).** The build ID, installer SHA and
> statuses below describe that build only. They are not current; the repo `VERSION` has moved on
> since. The steps still show the shape of a deploy. For a **new** build:
>
> 1. From your clone (`cd <repo root>`), build the Windows installer on a Windows host
>    (`npm run package:win` writes `desktop/dist/Solomon-Setup-1.0.0.exe`).
> 2. `npm run solomon:release:cloudflare` generates `solomon-release-metadata.json` and
>    `ronininc_solomon_FINAL_cloudflare_deploy.zip` at the repo root from that installer. Neither is committed.
> 3. `npm run solomon:release:cloudflare:validate -- ronininc_solomon_FINAL_cloudflare_deploy.zip solomon-release-metadata.json`.
> 4. Read the installer SHA-256 from the generated `solomon-release-metadata.json` and use it wherever
>    this record shows `70CE53C6…`.
> 5. `wrangler` is not a dependency of any `package.json`. Run it as `npx wrangler …`, or install it yourself.
>
> The paths below have been rewritten from the original developer machine to `<repo root>`.

Date: 2026-07-01 UTC

README North Star: PASS
Digital Twin Engine Foundation: PASS
Project Twin Implementation: PASS
Twin Intent Router: PASS
Evidence Attached To Twin: PASS
Screenshot Evidence Attached To Twin: PASS
Activity Timeline: PASS
Project Twin Restore: PASS
Project Twin Export: PASS
Digital Twin Engine Runtime Integration: PASS
Project Twin Route Integration: PASS
Digital Twin Intent Routing: PASS
UI Twin Surfacing: DEFERRED
Voice Stack: DEFERRED / NOT PROVEN
GMF: DEFERRED
Operations Command: DEFERRED
Customer Zero: PASS
Readiness: PASS
Package Test: PASS
Release Recommendation: CONDITIONAL GO

Scope: Public distribution follow-up for the current validated Solomon local product RC.

Validated local release:
- Build ID: `49b64923`
- Built At: `2026-07-01T05:12:56.743Z`
- Installer: `desktop/dist/Solomon-Setup-1.0.0.exe`
- Installer SHA256: `70CE53C6FF92D7370D530F6ECADD26038470A500C2CDB1CC532A080EA58F5E99`
- Installer timestamp UTC: `2026-07-01T05:16:27Z`
- Cloudflare zip: `ronininc_solomon_FINAL_cloudflare_deploy.zip`
- Metadata: `solomon-release-metadata.json`
- Local Cloudflare validation: PASS

## WORKS

- Local installer exists and hashes to `70CE53C6FF92D7370D530F6ECADD26038470A500C2CDB1CC532A080EA58F5E99`.
- `solomon-release-metadata.json` is synced to build `49b64923`.
- Cloudflare artifact was regenerated from the current installer.
- `npm run solomon:release:cloudflare:validate -- ronininc_solomon_FINAL_cloudflare_deploy.zip solomon-release-metadata.json`: PASS.

## BROKEN

- GitHub release asset sync for build `49b64923`: OPERATOR REQUIRED.
- Cloudflare production deploy: OPERATOR REQUIRED.
- Cloudflare cache purge: OPERATOR REQUIRED.
- Live routes and public download SHA: NOT VERIFIED FOR THIS BUILD.
- Customer Zero from live production download: NOT RUN.

## CONFIG HOLD

- External Provider Reasoning: CONFIG HOLD and unrelated to public distribution.
- Installer signing: CONFIG HOLD.

## DEFERRED

- Live-download Customer Zero is deferred until GitHub release asset and Cloudflare production serve the current SHA.

## Exact Remaining Operator Deployment Path

### 1. Sync GitHub release asset

Expected:

- Repo: `ronininc/solomon-releases`
- Tag: `SOLOMON_v1_CONTROLLED_RELEASE`
- Asset: `Solomon-Setup-1.0.0.exe`
- Replacement file: `<repo root>\desktop\dist\Solomon-Setup-1.0.0.exe`
- Expected SHA256: `70CE53C6FF92D7370D530F6ECADD26038470A500C2CDB1CC532A080EA58F5E99`

`gh` path:

```powershell
cd <repo root>
gh auth status
gh release delete-asset SOLOMON_v1_CONTROLLED_RELEASE Solomon-Setup-1.0.0.exe --repo ronininc/solomon-releases --yes
gh release upload SOLOMON_v1_CONTROLLED_RELEASE desktop\dist\Solomon-Setup-1.0.0.exe --repo ronininc/solomon-releases --clobber
```

Verify:

```powershell
$download = 'C:\tmp\Solomon-Setup-1.0.0-production.exe'
Remove-Item -LiteralPath $download -Force -ErrorAction SilentlyContinue
Invoke-WebRequest -Uri 'https://github.com/ronininc/solomon-releases/releases/download/SOLOMON_v1_CONTROLLED_RELEASE/Solomon-Setup-1.0.0.exe' -OutFile $download -UseBasicParsing
(Get-FileHash $download -Algorithm SHA256).Hash.ToUpperInvariant()
```

Expected:

```text
70CE53C6FF92D7370D530F6ECADD26038470A500C2CDB1CC532A080EA58F5E99
```

### 2. Authenticate Cloudflare tooling

Interactive login:

```powershell
wrangler login
wrangler whoami
```

Token login:

```powershell
$env:CLOUDFLARE_API_TOKEN='<cloudflare_pages_token>'
$env:CLOUDFLARE_ACCOUNT_ID='<cloudflare_account_id>'
wrangler whoami
```

The target Pages project must be visible as `solomon-download`.

### 3. Deploy the validated artifact to Cloudflare Pages

```powershell
cd <repo root>
$siteDir = 'C:\tmp\solomon-cloudflare-site-49b64923'
Remove-Item -Recurse -Force $siteDir -ErrorAction SilentlyContinue
Expand-Archive -Force ronininc_solomon_FINAL_cloudflare_deploy.zip $siteDir
wrangler pages deploy $siteDir --project-name solomon-download --branch main --commit-message "Solomon 1.0.0 build 49b64923" --commit-dirty=true
```

### 4. Purge Cloudflare cache

Dashboard path:

1. Cloudflare Dashboard
2. Select `ronininc.org`
3. Caching
4. Configuration
5. Purge Cache
6. Purge Everything, or purge the URLs below

API purge-everything template:

```powershell
$zoneId='<cloudflare_zone_id>'
$headers = @{ Authorization = "Bearer $env:CLOUDFLARE_API_TOKEN"; 'Content-Type' = 'application/json' }
$body = @{ purge_everything = $true } | ConvertTo-Json
Invoke-RestMethod -Method POST -Uri "https://api.cloudflare.com/client/v4/zones/$zoneId/purge_cache" -Headers $headers -Body $body
```

Minimum custom URLs if not purging everything:

```text
https://ronininc.org/
https://www.ronininc.org/
https://ronininc.org/manifest.json
https://www.ronininc.org/manifest.json
https://ronininc.org/downloads
https://www.ronininc.org/downloads
https://ronininc.org/release-notes.html
https://www.ronininc.org/release-notes.html
https://ronininc.org/public-notices
https://www.ronininc.org/public-notices
```

### 5. Verify live routes after deployment

```powershell
$expectedSha = '70ce53c6ff92d7370d530f6ecadd26038470a500c2cdb1cc532a080ea58f5e99'
$headers = @{ 'Cache-Control'='no-cache'; 'Pragma'='no-cache' }
$routes = @(
  'https://ronininc.org',
  'https://www.ronininc.org',
  'https://ronininc.org/manifest.json',
  'https://ronininc.org/downloads',
  'https://ronininc.org/release-notes.html',
  'https://ronininc.org/public-notices'
)
foreach ($url in $routes) {
  $response = Invoke-WebRequest -Uri $url -UseBasicParsing -Headers $headers -MaximumRedirection 10
  "$url -> $($response.StatusCode) length=$($response.Content.Length) hasSha=$($response.Content.ToLowerInvariant().Contains($expectedSha))"
}
```

Expected:

- Apex and `www` return the current Ronin/Solomon release page.
- `manifest.json` returns 200.
- `/downloads` returns 200 or valid release page route content.
- `/release-notes.html` returns 200.
- `/public-notices` returns 200 or valid release page route content.
- Current SHA `70ce53c6ff92d7370d530f6ecadd26038470a500c2cdb1cc532a080ea58f5e99` is visible.
- No stale placeholder page.

### 6. Verify production download SHA

Use the production page/link after Cloudflare deployment.

```powershell
$download = 'C:\tmp\Solomon-Setup-1.0.0-production.exe'
Remove-Item -LiteralPath $download -Force -ErrorAction SilentlyContinue
Invoke-WebRequest -Uri '<production_download_url_from_ronininc.org>' -OutFile $download -UseBasicParsing
(Get-FileHash $download -Algorithm SHA256).Hash.ToUpperInvariant()
```

Expected SHA:

```text
70CE53C6FF92D7370D530F6ECADD26038470A500C2CDB1CC532A080EA58F5E99
```

### 7. Run Customer Zero from live download

Only after the live production page exposes the current SHA and download path:

1. Download installer through the production Downloads page/link.
2. Verify SHA equals `70CE53C6FF92D7370D530F6ECADD26038470A500C2CDB1CC532A080EA58F5E99`.
3. Install from that downloaded file.
4. Run Customer Zero with no uploads, no CRM, no OpenAI key, no Anthropic key.
5. Verify native internet retrieval, executive/narrated summary, evidence workspace, source inspection, Truth Envelope, audit, and Project Twin behavior.

## Required Status

- GitHub Release Asset SHA: OPERATOR REQUIRED
- Cloudflare Production Deploy: OPERATOR REQUIRED
- Cloudflare Cache Purge: OPERATOR REQUIRED
- Live Routes: NOT VERIFIED FOR THIS BUILD
- Public Download SHA: NOT VERIFIED FOR THIS BUILD
- Customer Zero From Live Download: NOT RUN
- Final Recommendation: NO-GO for public distribution until GitHub asset, Cloudflare production, and live-download Customer Zero pass
