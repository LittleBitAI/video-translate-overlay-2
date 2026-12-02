# Playlist recommendations evidence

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

The repository gate and final verification are server-owned and pending.

## Live evaluation

Pending the person's keys, playlist copy and approval for paid calls.
Use an isolated `app.sqlite3` under the ignored `artifacts/` directory.
The tool opens the library without a translation worker. It reads the
installed Windows key slots or the session's `GEMINI_API_KEY` and
`YOUTUBE_DATA_API_KEY` environment values. Keep its raw JSON in the
ignored evidence directory.

```sh
cargo build --locked -p video-translate-overlay --example recommend_saved --jobs 2
target/debug/examples/recommend_saved.exe artifacts/<isolated-copy> <playlist-id>
target/debug/examples/recommend_saved.exe artifacts/<isolated-copy> <playlist-id> <held-out-video-id>
```

Record the found, verified, judged and shown counts, the reported queries
and their count, and the estimated cost for each real playlist. Gemini can
bill for queries that it omits from the API response. Stop and record the
yield when fewer than ten verify, then get a spec decision before adding
any other source. The held-out run removes the video's summary from the
prompt, inserts its ID into the pool before verification and records its
rank among validated judge results before display caps.
