# YouTube key removal and InnerTube verification — execution evidence

Settings now holds one key, the Gemini key. The YouTube Data API key commands
(P20/P21), their key-store slots and their Settings form are gone, and
playlist recommendation candidates are verified with YouTube's unauthenticated
InnerTube requests (`/youtubei/v1/player` and `/youtubei/v1/next`) instead of
`videos.list` and `channels.list`.

## Tested head and environment

- Source commit: `9a500590f800a6bfeeb25e5d6d868df562d028c2`
  (`remove-youtube-key-innertube-verify`).
- Environment: Windows 11 Home 10.0.26200, rustc 1.98.1 (48a229cea
  2026-09-01), cargo 1.98.1 (797e8a9bc 2026-08-05), Node v24.18.0,
  Playwright 1.61.0, Chromium 149.0.7827.55.
- `receipts/identity.txt` names the head and the SHA-256 of the two debug
  binaries that answered the runs: `vto-web.exe`
  `ed77dce6f6b36380a029f8e8b931b87b09943ca691462213ec05bb54e6633308` and
  `vto-contract-host.exe`
  `4d133fffad44dfd259340a08cf8df45e5fb71e36f26b7527b78b18fd88e9306a`.
- Every command below ran at that commit. This README, `receipts.json`, the raw
  logs, the machine receipts and the PNGs are added in a documentation-only
  commit after it; no application, test or script file changed between them.

## Receipts on disk

| File | What it holds |
| --- | --- |
| [receipts/layout-receipt.json](receipts/layout-receipt.json) | Machine-emitted `frontend-layout.mjs` receipt: `head`, `core_head` and `screen_head` at `9a50059`, server process ownership, 31 request rows, 436 expected/observed assertions, 6 sessions with geometry and capture hashes |
| [receipts/recommendations-report.json](receipts/recommendations-report.json) | Machine-emitted `playlist-recommendations.mjs` report: `revision` and `build.head` at `9a50059`, binary hash, 28 request rows, 30 expected/actual observations, 40 served assets, 10 measurement rows |
| [receipts/identity.txt](receipts/identity.txt) | Head, tool versions and binary hashes |
| [receipts/unit-*.log](receipts/) | Raw cargo output of the focused library checks, including the opt-in live InnerTube check |
| [receipts/contract-recommendations-settings-library.log](receipts/contract-recommendations-settings-library.log) | Raw contract test output; every one of its 37 contract host launches names head `9a50059` |
| [receipts/ui-settings-tests.log](receipts/ui-settings-tests.log), [receipts/ui-account-tests.log](receipts/ui-account-tests.log) | Raw Vitest output for the Settings and account screens |
| [receipts/build-screens.log](receipts/build-screens.log), [receipts/build-binaries.log](receipts/build-binaries.log), [receipts/build-all-targets.log](receipts/build-all-targets.log) | Raw build output, including the repaired `recommend_saved` example and `cargo check --all-targets` |
| [receipts/frontend-layout-run.log](receipts/frontend-layout-run.log), [receipts/playlist-recommendations-run.log](receipts/playlist-recommendations-run.log), [receipts/summary-sync-evidence.log](receipts/summary-sync-evidence.log) | Raw output of the three verification scripts |

The library test binary holds 434 tests; the focused filters below partition
that count consistently (`3 + 1 ignored + 430`, `8 + 426`, `5 + 429`,
`8 + 426`, `1 + 433`).

## Focused checks

| Command | Result | Log |
| --- | --- | --- |
| `cargo test --locked -p video-translate-overlay --lib youtube_data --jobs 2` | 3 passed; 1 ignored (the opt-in live check); 430 filtered out | `receipts/unit-youtube-data.log` |
| `cargo test --locked -p video-translate-overlay --lib youtube_data --jobs 2 -- --ignored --nocapture` | 1 passed; 433 filtered out | `receipts/unit-youtube-data-live.log` |
| `cargo test --locked -p video-translate-overlay --lib commands:: --jobs 2` | 8 passed; 426 filtered out | `receipts/unit-commands.log` |
| `cargo test --locked -p video-translate-overlay --lib recommendations --jobs 2` | 5 passed; 429 filtered out | `receipts/unit-recommendations.log` |
| `cargo test --locked -p video-translate-overlay --lib web::tests --jobs 2` | 8 passed; 426 filtered out | `receipts/unit-web.log` |
| `cargo test --locked -p video-translate-overlay --lib sync --jobs 2` | 59 passed; 375 filtered out | `receipts/unit-sync.log` |
| `cargo test --locked -p video-translate-overlay --lib summary --jobs 2` | 27 passed; 407 filtered out | `receipts/unit-summary.log` |
| `node scripts/verification/summary-sync-evidence.mjs --round` | `Summary sync native receipt verified for c81ea98916ad35508f262bd74f17fecb1272ade7 at 9a500590f800a6bfeeb25e5d6d868df562d028c2: 1 Windows request, 0 Galaxy requests, 6.6993625 KRW.` | `receipts/summary-sync-evidence.log` |
| `cargo test --locked -p vto-contract-tests --test recommendations --test settings --test library --jobs 2 -- --nocapture` (`VTO_CONTRACT_HOST` rebuilt at the head) | library 7 passed; recommendations 1 passed; settings 9 passed; 37 host launches at head `9a50059` | `receipts/contract-recommendations-settings-library.log` |
| `npx vitest run -c vitest.ui.config.ts tests/ui/preferences.test.ts tests/ui/recommendations.test.ts tests/ui/library-layout.test.ts` | 3 files, 118 tests passed | `receipts/ui-settings-tests.log` |
| `npx vitest run -c vitest.ui.config.ts tests/ui/google-account.test.ts tests/ui/updates.test.ts` | 2 files, 23 tests passed | `receipts/ui-account-tests.log` |
| `npm run build` | built in 1.80s; exit 0 | `receipts/build-screens.log` |
| `cargo build --locked -p video-translate-overlay --bin vto-web --bin vto-contract-host --examples --jobs 2` | finished; exit 0 | `receipts/build-binaries.log` |
| `cargo check --locked -p video-translate-overlay --all-targets --jobs 2` | finished; exit 0 | `receipts/build-all-targets.log` |

The recommendations contract fixture serves the two InnerTube replies at the
loopback Gemini base URL, asserts that no API key is sent, and checks that
every candidate reaches `/youtubei/v1/player` while one `/youtubei/v1/next`
request per channel covers both candidates of a shared channel. The settings
contract test asserts that `GET /settings` has no YouTube key fields, that
`PUT` and `DELETE /settings/youtube-key` answer 404, and that no command name
carries a YouTube key.

## Live InnerTube check

```powershell
cargo test --locked -p video-translate-overlay --lib youtube_data --jobs 2 -- --ignored --nocapture
```

```text
LIVE innertube video_id=kCc8FmEb1nY title_chars=52 channel=Andrej Karpathy channel_id=UCXUPKJO5MZQN11PqgIvyuvQ subscribers=1810000 duration_seconds=6980 description_chars=4928
test youtube_data::live_tests::live_innertube_verifies_a_public_lecture ... ok
test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 433 filtered out; finished in 1.11s
```

The opt-in test (`src-tauri/src/youtube_data_live_tests.rs`) asked YouTube
about one real public lecture with no sign-in and no API key: one
`/youtubei/v1/player` request (playability, title, description, channel and
author, 6,980 seconds) and one `/youtubei/v1/next` request with `hl=en` whose
`subscriberCountText` (`1.81M subscribers`) parsed to 1,810,000. Each request
is bounded to 10 s, follows no redirect and reads at most 4 MiB. The raw
output is `receipts/unit-youtube-data-live.log`.

## Browser captures

`node scripts/verification/frontend-layout.mjs` passed on the commit:
`PASS browser 9a500590f800a6bfeeb25e5d6d868df562d028c2 31 requests 436
assertions`, and its machine receipt is
`receipts/layout-receipt.json` (`core_head` and `screen_head` at `9a50059`,
server PID 30916 on 127.0.0.1:18635, 6 sessions). It measured Settings at
768x760, 800x760, 1024x760, 1280x720, 1920x1080 and 384x854, with and without
a saved Gemini key: zero horizontal overflow, every control at least 44 px,
the Gemini section spanning the API key band (`[16, 1249]` at 1280x720,
matching the account band), and the 1280x720 and 1920x1080 Settings screens
within the viewport height in both key states.

`node scripts/verification/playlist-recommendations.mjs` passed on the
commit: `Captured 10 playlist states with the isolated stand-in API.`, and its
machine report is `receipts/recommendations-report.json` (`revision` and
`build.head` at `9a50059`, 30 observations, 28 requests, 40 served assets, 10
measurements). The missing-key state shows the Gemini guidance with no
YouTube key prompt and a disabled 추천 button; after the Gemini key is saved
the run verified, judged and showed 10 cards from the InnerTube stand-in
replies (`found` 10, `verified` 10, `judged` 10, `shown` 10, `grounded`
true), and 2 after eight dismissals. Both states had no overflow at 1280x720
and 384x854.

| Capture | Confirms |
| --- | --- |
| [1280x720-settings-empty](shots/1280x720-settings-empty.png) | One full-width Gemini section in Band 1 at 1280x720, no saved key, no YouTube key section |
| [1280x720-settings-saved](shots/1280x720-settings-saved.png) | Saved Gemini key and signed-in account, all four resting sections on one 1280x720 screen |
| [384x854-settings-empty](shots/384x854-settings-empty.png) | Phone Settings without a key, stacked sections |
| [384x854-settings-saved](shots/384x854-settings-saved.png) | Phone Settings with a masked saved key |
| [1280x720-recommendations-missing-key](shots/1280x720-recommendations-missing-key.png) | Recommendations panel shows Gemini key guidance, no YouTube key prompt |
| [1280x720-recommendations-result-cards](shots/1280x720-recommendations-result-cards.png) | Ten cards verified through the unauthenticated InnerTube stand-ins |
| [384x854-recommendations-missing-key](shots/384x854-recommendations-missing-key.png) | Same missing-key state on the phone viewport |
| [384x854-recommendations-result-cards](shots/384x854-recommendations-result-cards.png) | Phone result cards at 384x854 |

## Limits

- The browser runs used the loopback stand-in YouTube InnerTube replies; the
  live check is the only evidence against the real service, and it covers one
  public lecture. Private, live, upcoming and short candidates are covered by
  the unit and contract fixtures only.
- The Android `VtoPlugin.kt` key-slot edit was not compiled or run here: no
  Android toolchain or device is part of this run.
