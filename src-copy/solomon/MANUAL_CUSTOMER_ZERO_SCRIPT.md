# Manual Customer Zero Script

Purpose: verify the packaged Solomon customer experience against the defects found in manual testing. Use this script after installing the current packaged build.

## Preconditions

- Fresh Windows user/profile preferred.
- No uploaded files.
- No CRM records.
- No OpenAI API key.
- No Anthropic API key.
- No Ronin-hosted inference URL.
- Internet connection available on the device.

## 1. Launch And Identity Check

1. Launch Solomon from the installed shortcut.
2. Wait for the command center to load.
3. Verify the center idle/listening display uses the same canonical Solomon logo asset as the brand surface.
4. Fail if the center display shows a drawn lightning glyph, mirrored logo, inverted logo, simplified mark, or placeholder symbol.

Expected: the authentic Solomon logo appears in the center command console while idle/listening.

## 2. Wake Command Voice Check

1. Open the floating voice panel.
2. Confirm provider status is visible: local ASR, browser speech fallback, manual fallback, and raw audio retention `none`.
3. Confirm the configured wake command is visible. Default: `Hey Solomon`.
4. Do not click `Listen` for the primary voice test.
5. Say the configured wake command.
6. Confirm Solomon visibly changes to wake detected/listening/request capture state, or reports that wake/listening is unsupported in the packaged runtime.
7. If Windows or Chromium asks for microphone permission, allow it.
8. Speak: `What is the stock market doing this week?`
9. Watch the transcript area, wake state, voice state, and evidence workspace.

Expected:
- Solomon activates from the configured wake command without clicking.
- Solomon visibly attempts wake/listening capture.
- If speech recognition is available, transcript text appears.
- For safe research questions, governed evaluation starts automatically after transcript capture.
- If local ASR, wake listening, speech recognition, or permission is unavailable, Solomon clearly reports the unsupported/blocked/start-failed state.
- The failure copy should be human-readable, for example: `Voice unavailable. Speech recognition is unavailable in this packaged runtime. Check microphone permission, install local voice support, or continue by typing.`
- Manual `Listen` and `Send` remain available for fallback and accessibility.
- Raw audio is not retained by default.

Fail if the wake command does not activate listening/request capture and no unsupported, blocked, or start-failed state is visible.

Manual fallback check after wake result is recorded:

1. Click `Listen`.
2. Speak a short request.
3. Confirm transcript capture or truthful unsupported/blocked state.

## 3. Typed Fallback Check

1. In the main command bar, type: `What happened in AI this month?`
2. Press `Send`.

Expected:
- `/api/evaluate` runs.
- Native internet retrieval is used without provider keys.
- The answer is source-backed and does not read like generic business boilerplate.
- System Summary must not say `Internet Not used` after evidence-backed retrieval.

## 4. Source Quality Check

Ask: `What happened in AI this month?`

Expected:
- Accepted sources are external publisher/documentation sources relevant to the question.
- Rejected/unused sources include explicit reasons.
- Search result pages are not accepted as final authority.
- `example.com`, `example.org`, `example.net`, or `.example` domains are not accepted as factual evidence.
- `ronininc.org` is not accepted for unrelated current-events questions unless the user asks about Ronin or Solomon.

Fail if Solomon accepts an own-site/Ronin page for unrelated AI/current-events questions.

## 5. Evidence Workspace Check

1. After an internet-backed answer completes, inspect the center command console area.
2. Verify the logo is replaced by the Evidence View.
3. Inspect visible source cards.

Expected each card shows, where available:
- title
- publisher/domain
- URL
- accepted/rejected status
- rejection reason for rejected sources
- passage or summary
- retrieval timestamp
- confidence impact
- used in conclusion YES/NO

Expected:
- Accepted sources are emphasized.
- Rejected sources are visible but muted/collapsed by default.
- Raw extracted text is collapsed behind `Open Text Extract`.
- If preview/screenshot is missing, the card says `Preview unavailable - text evidence captured only.`

Fail if fake screenshots, hardcoded publishers, placeholder evidence cards, or invented preview images appear.

## 6. Evidence Commands

After the evidence workspace is visible, test:

- `show source one`
- `enlarge source one`
- `show source images`
- `why was this rejected?`
- `read the source`
- `summarize all sources`
- `collapse evidence`

Expected:
- Commands operate on the current evidence set.
- Commands do not rerun research unless explicitly requested.
- Commands do not mutate evidence or audit facts.
- `why was this rejected?` uses recorded rejection metadata.

## 7. No-Data CRM Path

1. Confirm no files are uploaded and no CRM records are present.
2. Ask a general internet question again.

Expected:
- Solomon does not require uploaded CRM data.
- Solomon retrieves native internet evidence and produces a governed answer.
- No uploaded-file or CRM context is claimed.

## 8. Audit And Truth Envelope

Open the latest decision record.

Expected:
- Truth Envelope is present.
- Native internet/source mode is truthful.
- Accepted/rejected source counts match visible evidence.
- Audit hash/session proof is present.
- Project Twin behavior is preserved where applicable.

## Manual Result

Record:

- Build ID:
- Installer SHA256:
- Windows account/profile:
- Wake command voice result: PASS / FAIL / BLOCKED BY OS PERMISSION / UNSUPPORTED BY PACKAGED CHROMIUM
- Manual mic fallback result: PASS / FAIL / BLOCKED BY OS PERMISSION / UNSUPPORTED BY PACKAGED CHROMIUM
- Native internet result: PASS / FAIL
- Evidence workspace result: PASS / FAIL
- Source-quality result: PASS / FAIL
- Audit/Truth Envelope result: PASS / FAIL
- Local ASR status: PASS / CONFIG HOLD / MISSING
- Raw audio retention: NONE / OTHER
- First exact failure if any:
