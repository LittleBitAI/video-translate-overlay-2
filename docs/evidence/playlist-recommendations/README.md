# Playlist recommendations evidence

## Review round 1 repairs and inspectable receipts

The repaired application and collectors were committed as
`c951eecebed054099f5971308db83ef3aca0d93c` before the focused executions.
The receipts below are tracked, sanitized outputs. They include the environment,
measured server revision and binary hash, expected and observed values, source
inventories and command output. The receipt commit adds only evidence and this
record. Application and collector source inventories therefore also describe
that descendant.

| Receipt | What a reviewer can inspect |
| --- | --- |
| [API and browser](receipts/browser.json) | 30 expected/observed assertions, HTTP statuses, 10 captures, served document/script/style hashes, Chromium and host environment, server build identity and application/collector inventories |
| [Focused executions](receipts/focused-checks.json) | Exact commands, environments, exit codes, binary hashes and hashes of the retained output files |
| [HTTP tests](receipts/unit-http.log), [recommendation tests](receipts/unit-recommendations.log), [contract](receipts/contract.log), [UI](receipts/ui.log) | Complete focused test output, including each named result and the contract hosts' measured revisions |
| [Backend build](receipts/build.log), [screen build](receipts/screens-build.log), [browser run](receipts/browser.log) | Complete build and browser execution output |
| [Before repair](receipts/before-repair.json) | Failing regression checks, their output files and the initial stale-host launch refusal, which supplies no passing or behavioral evidence |
| [Existing paid trials](receipts/live-evaluation.json) | Sanitized results and identities for eight earlier real calls, their expected/observed stage counts, query occurrences, costs and held-out rank |
| [Earlier browser report](receipts/reused-browser-0773214.json) | Original historical report, explicitly superseded by the fresh API/browser execution |

`scoped_http_reads_accept_matching_generations_and_reject_stale_generations`
passed over actual HTTP requests for recommendation, summary and playback
reads, both with the standalone account state and a configured synthetic
account provider. `supplied_http_generations_must_be_unsigned_integers`
passed its table of malformed query/body values and ambiguous duplicate values.
The common query conversion fixes the reported recommendation route and two
other account-scoped reads, summary and playback.

The recommendation contract passed after retaining every nonempty query
occurrence. Its original three-query fixture now expects 62.93 KRW. A table
also covers no queries, repeated text, different text and empty or non-string
entries. The only query-deduplication site was in discovery metering. The API
description and backend design carried the same mistaken wording, and the
README now explicitly includes repeated text.

The paid calls are reused with their original identities. They all reported
zero search queries, so the metering repair changes none of those estimates.
Their runner calls the production library API directly, so HTTP query decoding
does not apply to them. Exact historical OS versions were not recorded, and
the first failed DIT receipt lacks a measured revision and command. Those
limits are explicit in the export. The current offline and browser receipts
record their environment directly. The new recommendation and account evidence
uses loopback stand-ins and a synthetic account provider.

Run the read-only evidence audit at the candidate head.

```sh
node scripts/verification/playlist-recommendations.mjs --audit
```

It compares both source inventories with the current head, checks the
API/browser assertions and verifies the ten tracked screenshot hashes.
The fresh screenshots are byte-for-byte identical to the approved captures.
The cleanup audit retained all existing checks and the new regression tables.
No test was removed or skipped. The task owner reported the pre-review server
gate passed. The server owns subsequent round checks and final verification.

## Rendered states

Chromium rendered the built application at 1280×720 and 384×854 against
the real loopback API with isolated Gemini and YouTube stand-ins. The
playlist has one stored summary and one link without a summary. The
running capture on the phone reopened the playlist while the desktop's
request was still out.

| State | 1280×720 | 384×854 |
| --- | --- | --- |
| Button | ![](shots/1280x720-button.png) | ![](shots/384x854-button.png) |
| Running | ![](shots/1280x720-running.png) | ![](shots/384x854-running.png) |
| Result cards | ![](shots/1280x720-result-cards.png) | ![](shots/384x854-result-cards.png) |
| Fewer than ten | ![](shots/1280x720-fewer-than-ten.png) | ![](shots/384x854-fewer-than-ten.png) |
| Missing key | ![](shots/1280x720-missing-key.png) | ![](shots/384x854-missing-key.png) |

The person approved all five captured states at both sizes on 2026-12-03.
They also rated the live DIT recommendation a useful follow-up.

The browser script measured a recommendation button of at least 44 px
high and no horizontal overflow in all ten captures. It made a second run
after dismissing eight of the first ten candidates.

| Run | Found | Verified | Judged | Shown |
| --- | ---: | ---: | ---: | ---: |
| First | 10 | 10 | 10 | 10 |
| After dismissing eight | 10 | 2 | 2 | 2 |

Reproduce with the built screens and stand-in server.

```sh
npm run build
cargo build --locked -p video-translate-overlay --bin vto-web --jobs 2
node scripts/verification/playlist-recommendations.mjs
```

The script writes new PNGs and `report.json` to
`artifacts/playlist-recommendations/browser/` and closes its server.

## Focused checks

The IPC contract host was built alongside `vto-web` and the live evidence
runner. The contract tests used the rebuilt host through
`VTO_CONTRACT_HOST`.

| Command | Result |
| --- | --- |
| `cargo test --locked -p vto-contract-tests --test recommendations --test settings --test library --test summary --jobs 2` | 14 passed |
| `cargo test --locked -p vto-contract-tests --test translation --jobs 2` | 5 passed |
| `cargo test --locked -p video-translate-overlay --lib recommendations:: --jobs 2` | 2 passed |
| `cargo test --locked -p video-translate-overlay --lib recommendations_and_dismissals_stay_local --jobs 2` | 1 passed |
| `cargo test --locked -p video-translate-overlay --lib commands::tests:: --jobs 2` | 3 passed |
| `cargo test --locked -p video-translate-overlay --lib gemini:: --jobs 2` | 6 passed |
| `cargo test --locked -p video-translate-overlay --lib web::tests:: --jobs 2` | 5 passed |
| `cargo test --locked -p video-translate-overlay --bin vto-web --jobs 2` | 1 passed |
| `npx vitest run -c vitest.ui.config.ts tests/ui/recommendations.test.ts tests/ui/library.test.ts tests/ui/library-layout.test.ts tests/ui/preferences.test.ts` | 60 passed |
| `npm run build` | Build passed |

These are the pre-review focused results. The task owner subsequently reported
the server gate passed; repaired-source results are in the receipts above.

## Live evaluation

### DIT, 2026-12-03

The person selected DIT for the first live trial. It contained one ready
video, `Diffusion Transformers (ViT, DiT, MMDiT)` (`jNPmSjrxGtY`).
The trials used the installed account library's SQLite backup. The first
trial ran the application code at `e9f2f41`. A read-only `videos.list`
preflight returned HTTP 200 with the DIT video.

| Step | Result | Input tokens | Output tokens | Estimated KRW |
| --- | --- | ---: | ---: | ---: |
| Prepare DIT summary, first call | Gemini's reply passed validation. The copy could not save it because its older account journal lacked `sync_summary_record`. | 4,587 | 433 | 2.6045625 |
| Prepare DIT summary, second call | Saved the summary on the isolated copy between 07:26:26 and 07:26:28 KST. | 4,587 | 464 | 2.6719875 |
| DIT recommendations, first trial | Discovery returned usage. The run recorded an error before sending candidates to YouTube or to the judge between 07:26:28 and 07:26:33 KST. | 531 | 1,012 | 2.3935875 |
| DIT recommendations, retry | The diagnostic build at `2564e06` recorded seven Google redirect links in the reply text and absent grounding metadata. The existing guard stopped the run before verification between 07:32:12 and 07:32:16 KST. | 531 | 1,273 | 2.9612625 |
| DIT recommendations, corrected trial | Build `37881b4` resolved inline links and completed verification and judging between 07:37:25 and 07:37:32 KST. It reused the single saved summary. | 2,458 | 1,332 | 3.788125 |
| DIT recommendations, broader prompt | Build `5d7af2a` reused the summary and returned 24 direct YouTube links in its text between 07:47:40 and 07:47:45 KST. The run stopped before verification because it had neither grounding metadata nor a grounding redirect. | 585 | 1,298 | 3.0352125 |

Before the second summary call, the trial copy received the table definitions
from the current sync schema. A second copy opened with the loopback stand-ins
stored a summary through P19 with HTTP 200. SQLite confirmed a journal row
and recorded usage. The installed library was opened read-only for backup.

| Playlist | Found | Verified | Judged | Shown | Reported query count | Reported queries |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| DIT, first trial | 0 | 0 | 0 | 0 | 0 | None reported |
| DIT, retry | 0 | 0 | 0 | 0 | 0 | None reported |
| DIT, corrected trial | 7 | 3 | 1 | 1 | 0 | None reported |
| DIT, broader prompt | 0 | 0 | 0 | 0 | 0 | None reported |

The first two trials stopped before resolving
links, verifying candidates or judging them. The retry trace recorded one
candidate, finish reason `STOP` and 2,520 characters of text. `groundingMetadata`,
`citationSources` and `toolUsePromptTokenCount` were absent. The corrected trial
also omitted those fields and returned six inline redirect links. Billed
queries may be higher than those reported in the response. [Google Search grounding billing](https://aistudio.google.com/docs/google-search#counting-billed-search-queries)

At `37881b4`, the fix resolved links before deciding whether the response was
grounded. That version permitted verification after a grounding redirect
resolved and refused ordinary links without grounding evidence. The spec
author subsequently directed removal of that guard. The corrected live trial
at `37881b4` passed three candidates to the judge. The
judge kept one A-grade video from Julia Turc, with 86,900 subscribers reported
by YouTube. Its reason connects the playlist's diffusion transformers lecture
to diffusion-based language models. The credential note is unconfirmed.
[Transformers & Diffusion LLMs: What's the connection?](https://www.youtube.com/watch?v=SFi9KsnidNc)

Chromium reopened the persisted result from the isolated SQLite backup at
both required sizes. The local browser route displayed only the DIT library
rows, and the recommendation endpoint returned the original stored card.
The render used loopback stand-ins for key setup and made no paid calls.

| 1280×720 | 384×854 |
| --- | --- |
| ![](shots/dit-1280x720.png) | ![](shots/dit-384x854.png) |

The corrected trial verified three candidates, below the agreed threshold of
ten. The person rated its recommendation a useful follow-up and chose to spend
the remaining normal trial on a broader DIT search. The trial prompt asked for
separate queries on foundational lectures, implementation tutorials, research
talks, and closely related applications. The 24 links were observed in text
before the grounding check. They were not verified. The app restored the prompt
from the corrected trial after this experiment. The broader trial's estimated
cost reflects all reported tokens and zero reported search queries.

`cargo test --locked -p video-translate-overlay --lib recommendations:: --jobs 2`
passed all four targeted unit tests. With `VTO_CONTRACT_HOST` pointing to
the rebuilt host, `cargo test --locked -p vto-contract-tests --test recommendations --jobs 2`
passed the contract test.

### Dory, 2026-12-03

The person chose to continue with Dory after seeing the DIT yield. Both Dory
trials ran at `4dcdfba` on the same isolated SQLite backup with the restored
prompt, Gemini as the discovery source and the same verification filters.
The two summary calls prepared the existing videos before either trial.

| Step | Time (KST) | Input tokens | Output tokens | Estimated KRW |
| --- | --- | ---: | ---: | ---: |
| Save summary for `Dory - NVIDIA's Looped Transformer` (`vSCYL8ySh9g`) | 07:51:16–07:51:18 | 4,365 | 431 | 2.5197375 |
| Save summary for `Ask the Experts: Dory Looped Transformer Model \| Nemotron Labs` (`_MEqhFwnp8o`) | 07:51:18–07:51:21 | 11,475 | 453 | 5.1449625 |
| Normal trial using both summaries | 07:51:21–07:51:25 | 896 | 740 | 1.9343 |
| Held-out trial using the first summary | 07:51:25–07:51:30 | 503 | 1,132 | 2.6444375 |

| Trial | Found | Verified | Judged | Shown | Reported query count | Reported queries |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Dory, normal, stopped by the removed guard | 0 | 0 | 0 | 0 | 0 | None reported |
| Dory, held-out, stopped by the removed guard | 0 | 0 | 0 | 0 | 0 | None reported |

Both discovery replies had one candidate with finish reason `STOP`. Neither
included grounding metadata, citations or inline grounding redirects. The normal
reply contained zero direct YouTube links and the held-out reply contained two.
The grounding check failed in both trials before any candidates reached
YouTube verification. The normal trial saved a failure for retry on the copy.

The held-out trial excluded `_MEqhFwnp8o` from the summary input. Discovery
failed before the runner could insert that ID into the verification pool. The
judge received no request, so there is no held-out rank.
The person chose to wait for the spec author's guidance before another paid
trial. The successful DIT receipt contains one displayed card and stage
counts. Reconstructing the full verified candidate pool requires evidence
that the receipt does not contain.

The two recommendation trials cost an estimated 4.5787375 KRW. The two
summary calls brought the total to 12.2434375 KRW. Billed search queries may
be higher than the zero reported queries. Raw receipts are in the ignored
`artifacts/playlist-recommendations/live-evaluation-e9f2f41/` directory.

### Guard removal following the spec author's answer

Revision 3 remains in force. The author's answer requires IDs from reply
text, citations and resolved redirects to reach YouTube verification with or
without grounding metadata. `stages.grounded` records grounding metadata,
reported queries or a resolved grounding redirect as a diagnostic. Empty text
without citations remains a failure. Nonempty replies with no IDs or no
eligible candidates complete with zero cards.

The person approved both reruns. They ran once each at
`0773214234d69a7a3d32458059acb0c921600369`, with
`VTO_RECOMMENDATION_TRACE=1`, the current prompt and the same isolated SQLite
copy. The binary's SHA-256 was
`0352a854f7560f5f6fa63b759af195ac88c2d482a5e16c5da97bab05f8070cd6`.

| Rerun | Time (KST) | Found | Verified | Judged | Shown | Grounded | Reported query count | Reported queries | Input tokens | Output tokens | Estimated KRW |
| --- | --- | ---: | ---: | ---: | ---: | --- | ---: | --- | ---: | ---: | ---: |
| Dory, normal | 18:56:06–18:56:12 | 11 | 0 | 0 | 0 | false | 0 | `[]` | 896 | 839 | 2.149625 |
| Dory, held-out | 18:56:12–18:56:24 | 25 | 6 | 2 | 2 | true | 0 | `[]` | 2,684 | 1,881 | 5.064125 |

Both exited successfully. The normal run used both saved summaries and stored
a zero-card result. Its trace contained no grounding metadata or redirects.
The held-out run used only `vSCYL8ySh9g` as summary input and inserted
`_MEqhFwnp8o` into verification. Its discovery reply omitted grounding metadata
and returned six inline grounding redirects. Redirect resolution established
the recorded `grounded=true` diagnostic.

The held-out video's judge rank was **1 among 2 kept results**, from a verified
pool of 6 including the held-out video. It received grade A and passed the
quote check with `How looped transformer models trade inference compute for accuracy`.
The `found` count is measured before inserting the held-out ID. The rank is
measured after grade and quote validation and before display caps.

The two reruns cost an estimated 7.21375 KRW in total, from the reported tokens
and zero reported search queries. Billed search queries may be higher. Raw
receipts have the prefixes `dory-normal-guard-removed` and
`dory-holdout-guard-removed` in the existing ignored evidence directory. A
read-only SQLite check confirmed that the normal result persisted and the
held-out evaluation left that stored result intact.

The author accepts fewer than ten verified candidates as the measured yield.
These two approved runs complete the live evaluation with that yield.

### Focused checks after guard removal

The following checks ran on the final application sources at `0773214`.
`VTO_CONTRACT_HOST` named the host rebuilt at that commit.

| Command | Result |
| --- | --- |
| `cargo test --locked -p video-translate-overlay --lib recommendations:: --jobs 2` | 4 passed |
| `cargo build --locked -p video-translate-overlay --bin vto-contract-host --bin vto-web --example recommend_saved --jobs 2` | Build passed |
| `cargo test --locked -p vto-contract-tests --test recommendations --jobs 2` | 1 passed |
| `node scripts/verification/playlist-recommendations.mjs artifacts/playlist-recommendations/guard-removal-browser` | Captured 10 playlist states with the isolated stand-in API |

The contract now also checks successful verification without grounding,
persisted `grounded=false`, tokens-only estimates for zero reported queries,
successful zero-card results when no IDs are found or none verify, and the
retryable failure for whitespace-only output. The unit test's obsolete guard
expectations were replaced with those current behaviors. The browser script
asserts the new diagnostic alongside the existing stage counts.

The cleanup audit retained the parser, trace, shortlisting, contract, sync
isolation, library layout, async screen and key-control checks. They guard
distinct current behaviors. No test was removed and no skip was introduced.
The focused raw logs are in the ignored
`artifacts/playlist-recommendations/guard-removal-checks/` directory. The
server owns subsequent round checks and final verification.

### Running the evaluation

Use an isolated `app.sqlite3` under the ignored `artifacts/` directory.
The tool opens the library without a translation worker. It reads the
installed Windows key slots or the session's `GEMINI_API_KEY` and
`YOUTUBE_DATA_API_KEY` environment values. Keep its raw JSON in the
ignored evidence directory.

With `VTO_RECOMMENDATION_TRACE=1`, the tool emits discovery response shape
and counts to stderr. It excludes reply text, URL values and credential values.

```sh
cargo build --locked -p video-translate-overlay --example recommend_saved --jobs 2
target/debug/examples/recommend_saved.exe artifacts/<isolated-copy> <playlist-id>
target/debug/examples/recommend_saved.exe artifacts/<isolated-copy> <playlist-id> <held-out-video-id>
```

Record the found, verified, judged and shown counts, the reported queries
and their count, and the estimated cost for each real playlist. Gemini can
bill for queries that it omits from the API response. Record the measured
yield when fewer than ten verify. The held-out run removes the video's summary from the
prompt, inserts its ID into the pool before verification and records its
rank among validated judge results before display caps.
