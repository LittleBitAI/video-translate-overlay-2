# Library and Settings review evidence

The application, tests and collector ran at `a0885ebed60a4838df38e785103ee86ad48dc721`.
From the repository root, `python docs/verification/library-settings/check.py -v`
compares that commit with the reviewed commit. It excludes only this evidence
directory and the two indexes refreshed during merge maintenance,
`.wiki/corpus.json` and `.wiki/graph.json`. Changes to any other tracked file
invalidate the comparison. The audit also checks that the reviewed commit
contains the logs, results and screenshots and verifies their measurements and hashes.
The review handoff reports the separate rerun at the pushed commit.

## What ran

- [Offline commands and output hashes](offline.json) record a fresh run of
  the seven UI suites and the frontend build at the application commit.
  [Named tests](ui.xml), [test output](ui.log) and [build output](build.log)
  show 163 passing tests and the generated files.
- [API and browser receipt](receipt.json) retains the original
  `node scripts/verification/frontend-layout.mjs` run after
  `npm run build` and
  `cargo build --locked -p video-translate-overlay --bin vto-web --jobs 2`.
  Lines 1–457 contain the environment, build inputs and 436 comparisons.
  Lines 458–491 record all 32 local requests, including the expected refusal
  after an account change. Lines 492–2107 give the measurements and image
  hashes for 66 views. The final section identifies the process, browser,
  served assets and the revisions reported by the server and page.
- The local server used a fresh profile and stand-ins for external services.
  Chromium displayed the seeded playlist and ten recommendations with a
  synthetic email. The two Settings fixtures simulated native reads for
  a signed-out user with no keys and a signed-in user with both keys saved.
  No live account, native window or physical phone was used.

## Retained screenshots

| Viewport | Library | Empty Settings | Saved keys and account |
| --- | --- | --- | --- |
| 1280×720 | [Recommendations](1280x720-recommendations.png) | [Empty](1280x720-settings-empty.png) | [Saved](1280x720-settings-saved.png) |
| 1920×1080 | [Recommendations](1920x1080-recommendations.png) | [Empty](1920x1080-settings-empty.png) | [Saved](1920x1080-settings-saved.png) |
| 384×854 | [Playlist](384x854-recommendations.png) and [first recommendation](384x854-grade.png) | [Keys](384x854-settings-empty.png) and [footer](384x854-settings-empty-bottom-0.png) | [Keys](384x854-settings-saved.png) and [footer with safe area](384x854-settings-saved-bottom-24.png) |

At 768×760 compare the [wrapped toolbar](768x760-recommendations.png)
with the [scrolled playlist](768x760-grade.png). The rail ends at x=272
where the main pane starts. Both desktop Settings states measured 720 px
and 1080 px high at the corresponding desktop sizes. All 66 views had zero
horizontal overflow and a minimum sampled target of 44 px.

Only the 14 linked PNGs are retained. They are unchanged. The text records
omit the local checkout prefix and JUnit hostname. Log whitespace and JSON
formatting are normalized. Output hashes refer to the retained bytes.
