# YouTube key removal and InnerTube verification — execution evidence

Settings now holds one key, the Gemini key. The YouTube Data API key commands
(P20/P21), their key-store slots and their Settings form are gone, and
playlist recommendation candidates are verified with YouTube's unauthenticated
InnerTube requests (`/youtubei/v1/player` and `/youtubei/v1/next`) instead of
`videos.list` and `channels.list`.

## Tested head and environment

- Source commit: `73930f66a2d97be49953c8aa2777ea00e234f8d9`
  (`remove-youtube-key-innertube-verify`).
- Environment: Windows 11 Home 10.0.26200, rustc 1.98.1 (48a229cea
  2026-09-01), Node v24.18.0, Playwright 1.61.0, Chromium 149.0.7827.55
  (`receipts.json`).
- The captures and the live line were recorded on that commit. This README,
  `receipts.json` and the PNGs are added in a documentation-only commit after
  it; no application file changed between them.

## Focused checks

| Command | Result |
| --- | --- |
| `cargo test --locked -p video-translate-overlay --lib youtube_data --jobs 2` | 3 passed (formatted counts, owner-only disclosed subscribers, the six player filters) |
| `cargo test --locked -p video-translate-overlay --lib commands:: --jobs 2` | 8 passed, including `routes_cover_every_command` without P20/P21 |
| `cargo test --locked -p video-translate-overlay --lib recommendations --jobs 2` | 5 passed |
| `cargo test --locked -p video-translate-overlay --lib web::tests --jobs 2` | 8 passed |
| `cargo test --locked -p vto-contract-tests --test recommendations --test settings --jobs 2` | recommendations 1 passed; settings 9 passed (the new `settings_report_only_the_gemini_key_and_the_youtube_key_routes_are_gone` included) |
| `npx vitest run -c vitest.ui.config.ts tests/ui/preferences.test.ts tests/ui/recommendations.test.ts tests/ui/library-layout.test.ts` | 3 files, 118 tests passed |
| `cargo test --locked -p video-translate-overlay --lib sync --jobs 2 && cargo test --locked -p video-translate-overlay --lib summary --jobs 2 && node scripts/verification/summary-sync-evidence.mjs --round` | sync 59 passed; summary 27 passed; `Summary sync native receipt verified for c81ea98916ad35508f262bd74f17fecb1272ade7 at 73930f66a2d97be49953c8aa2777ea00e234f8d9: 1 Windows request, 0 Galaxy requests, 6.6993625 KRW.` |
| `npm run build` | built in 895ms |

The contract host was rebuilt from the same commit (`cargo build --locked -p
video-translate-overlay --bin vto-contract-host --jobs 2`). The recommendations
contract fixture serves the two InnerTube replies at the loopback Gemini base
URL, asserts that no API key is sent, and checks that every candidate reaches
`/youtubei/v1/player` while one `/youtubei/v1/next` request per channel covers
both candidates of a shared channel.

## Live InnerTube check

```powershell
cargo test --locked -p video-translate-overlay --lib youtube_data --jobs 2 -- --ignored --nocapture
```

```text
LIVE innertube video_id=kCc8FmEb1nY title_chars=52 channel=Andrej Karpathy channel_id=UCXUPKJO5MZQN11PqgIvyuvQ subscribers=1810000 duration_seconds=6980 description_chars=4928
test youtube_data::live_tests::live_innertube_verifies_a_public_lecture ... ok
test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 433 filtered out; finished in 1.05s
```

The opt-in test
(`src-tauri/src/youtube_data_live_tests.rs`) asked YouTube about one real
public lecture with no sign-in and no API key: one
`/youtubei/v1/player` request (playability, title, description, channel and
author, 6,980 seconds) and one `/youtubei/v1/next` request with `hl=en` whose
`subscriberCountText` (`1.81M subscribers`) parsed to 1,810,000. Each request
is bounded to 10 s, follows no redirect and reads at most 4 MiB.

## Browser captures

`node scripts/verification/frontend-layout.mjs` passed on the commit:
`PASS browser 73930f66a2d97be49953c8aa2777ea00e234f8d9 31 requests 436
assertions`. It measured Settings at 768x760, 800x760, 1024x760, 1280x720,
1920x1080 and 384x854, with and without a saved Gemini key: zero horizontal
overflow, every control at least 44 px, the Gemini section spanning the API
key band (`[16, 1249]` at 1280x720, matching the account band), and the
1280x720 and 1920x1080 Settings screens within the viewport height in both
key states.

`node scripts/verification/playlist-recommendations.mjs` passed on the
commit: `Captured 10 playlist states with the isolated stand-in API.` The
missing-key state shows the Gemini guidance with no YouTube key prompt and a
disabled 추천 button; after the Gemini key is saved the run verified, judged
and showed 10 cards from the InnerTube stand-in replies (`found` 10, `verified`
10, `judged` 10, `shown` 10, `grounded` true), and 2 after eight dismissals.
Both states had no overflow at 1280x720 and 384x854.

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
