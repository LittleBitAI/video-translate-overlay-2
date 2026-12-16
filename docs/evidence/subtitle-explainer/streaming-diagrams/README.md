# Streamed explanation diagrams — live verification

This directory records the opt-in live check of streaming explanations with
diagram slots. The recorded run ran on 2026-12-16 UTC at commit
`ddc2bf42a4d5227de2c0504556954a4de01bb65b` with the device's Gemini key stored
in Windows Credential Manager. The check ran once on the working tree that
became this commit and once at the commit; both runs settled in the ledger, and
the transcripts and figures below are from the run at the commit. The run used
`gemini-3.8-flash` over `streamGenerateContent?alt=sse` for the prose,
`gemini-decision-2` for each slot, and targeted
`gemini-3.8-flash:generateContent` calls for the generated diagrams. No key,
credential, full request or provider body is kept here.

```powershell
cargo test --locked -p video-translate-overlay --lib live_streaming_diagrams_and_followup --jobs 2 -- --ignored --nocapture
```

## What was measured

Three turns made 3 streamed prose calls, 9 routing calls and 5 diagram
generation calls; four slots routed to `none` and were skipped without a
generation call:

| Turn | Concept | Routed blocks | Skipped slots | Prose deltas (first–last ms) | Input tokens | Output tokens | Cost KRW |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: |
| `stream-mla-initial` | 멀티 헤드 잠재 어텐션 | `d1` plot | 2 | 16 (13,824–17,220) | 5,516 | 2,252 | 16.5747325 |
| `stream-emergent-initial` | 창발적 속성 | `scale-and-loss` plot, `task-accuracy-threshold` plot, `emergent-property-jump` plot | 0 | 17 (14,987–28,693) | 7,396 | 3,183 | 23.67212 |
| `stream-mla-followup` | same concept, different diagram requested | `slot-mla-pipeline` flow | 2 | 16 (18,742–23,624) | 6,275 | 3,075 | 21.8978275 |

The follow-up asked `같은 개념을 다른 종류의 그림으로 다시 설명해 주세요.` and
routed to a `flow` diagram, a different class from the earlier `plot`
diagram. Each turn paused at its slots while routing and generation ran; the
recorded pauses (loading to block ready) were 278–5,287 ms, and the prose
deltas arrived over several seconds, so the SSE response streamed
incrementally through the app's HTTP path. The sanitized transcripts are
`stream-mla-initial.json`, `stream-emergent-initial.json` and
`stream-mla-followup.json` (prose delta sizes and timings, loading/ready/
skipped events, routed kinds and layouts, and the canonical envelope blocks).
`live-run.json` holds the per-turn summary above, and `turns.json` holds the
two conversations used for the screen captures.

## Metering and budget

Every dispatched call was summed into its attempt: the main streamed call,
each decision call and each diagram generation call, each at its own rate.
The ledger
`docs/evidence/subtitle-explainer/live-budget.json` reserved a conservative
whole-turn maximum before each turn and settled the reported usage after it.
The run at the commit settled `0.0428584` USD (62.14 KRW); with the earlier
working-tree run of the same check (`0.04757305` USD) and the decision-routing
benchmark (`0.01391545` USD), the user's combined `1.00` USD cap stands at
`0.1043469` USD settled. The shared 5 USD authorization stands at
`0.13237965` USD settled and `4.86762035` USD remaining, with no reservation
held.

## Screen captures

The stored live turns and a two-visual snapshot fixture were replayed in
disposable libraries on Chromium (`vto-web --stand-ins`) and on the packaged
Windows app (WebView2, maximized). The capture run made no model call.

```powershell
npm run build
cargo build --locked -p video-translate-overlay --bin vto-web --jobs 2
cargo build --locked -p video-translate-overlay --features app --bin video-translate-overlay --jobs 2 --target-dir C:/vto35
node scripts/verification/explanation-streaming-diagrams.mjs artifacts/streaming-diagram-captures C:/vto35/debug/video-translate-overlay.exe
```

The capture run was repeated after the repair commit
`5fc1ba954e6a1120468d19b0b14afd6ebbcc117d`; both hosts reported that build in
the page's `wiki-build-head` meta (and the native build head on Windows).
`browser.json` and `windows.json` record each card's SVG bounds, text count,
clipping and overlap checks, and horizontal scroll inside the card. The
replayed Multi-Head Latent Attention conversation showed two cards (a plot
diagram and the follow-up flow diagram); the Emergent properties conversation
showed three plot diagrams. Every label stayed inside its SVG with no text
overlap; the wide flow diagram scrolls horizontally inside its card (overflow
679 px in Chromium and 540 px in the wider Windows window). Two plot diagrams
and the flow diagram each carried two or more steps, so the captures exercised
step navigation and recorded 1 step change each; the rest carried at most one
step.

The snapshot fixture stored two QuickJS visuals in one turn. Activating the
second visual kept the first visual's sanitized static snapshot visible with
no live controls, left only the second visual's live buttons, and reactivating
the first restored its view while the second's snapshot showed its last step.
The `browser-snapshot-*.png` and `windows-snapshot-*.png` captures record
both states.

## Repair-round runtime evidence

The review round found a Tauri 2 channel-envelope defect, an unhandled HTTP
stream read failure and missing prose block boundaries. The repairs were
verified on the real transports at `5fc1ba954e6a1120468d19b0b14afd6ebbcc117d`:

- The packaged Windows host ran a stand-in streamed follow-up end to end over
  the real Tauri IPC channel (`windows.json` `streamed`): prose at 873 ms, the
  inline diagram loader at 1,076 ms, the generated compare diagram at
  1,903 ms, the trailing prose at 2,749 ms and the final stored turn at
  2,846 ms. The stand-in received the streamed call, the decision call for the
  slot (`비교`) and the targeted diagram call (`compare`); the stored turn
  held prose, diagram and prose, and the screenshot is
  [windows-stream-final.png](windows-stream-final.png).
- The vto-web HTTP SSE boundary is covered offline by
  `web::tests::vto_web_streams_explanations_as_sse_and_keeps_the_json_result`,
  which posts a streamed initial explanation and a streamed follow-up to an
  isolated stand-in provider and checks the SSE event order, the final JSON
  result body and the stored turns.
- The Tauri channel reader now unwraps `{ message, index }` envelopes and
  orders frames by index, drops events after an account change, and a rejected
  HTTP stream read settles as an unreachable reply. Chromium checks cover
  out-of-order envelope delivery, chunk reassembly, the account-change drop
  and the broken-stream recovery (`tests/ui/stream-api.test.ts`, and the
  Explainer broken-stream test).
- Prose events carry a zero-based block number and a block end event, so a
  skipped slot or adjacent prose blocks never merge; a correction replaces
  only its own block. Rust checks are
  `prose_blocks_around_a_skipped_slot_keep_their_boundaries` and
  `a_prose_replace_keeps_earlier_blocks_and_corrects_only_its_own`; the
  Explainer check is `streamed prose blocks stay separate after a skipped slot
  and replace only their own block`.
- Incremental SSE delivery under the Windows HTTP stack is pinned by
  `streamed_prose_is_delivered_before_the_provider_response_ends`, which
  required a small stream read buffer so WinHTTP does not wait to fill a large
  one before returning.

| Surface | Multi-Head Latent Attention | Emergent properties | Snapshots | Receipt |
| --- | --- | --- | --- | --- |
| Chromium | [rail](browser-mla-rail.png), [1](browser-mla-0.png), [2](browser-mla-1.png) | [rail](browser-emergent-rail.png), [1](browser-emergent-0.png), [2](browser-emergent-1.png), [3](browser-emergent-2.png) | [second live](browser-snapshot-second-live.png), [first live](browser-snapshot-first-live.png) | [browser.json](browser.json) |
| Windows WebView2 | [rail](windows-mla-rail.png), [1](windows-mla-0.png), [2](windows-mla-1.png), [streamed follow-up](windows-stream-final.png) | [rail](windows-emergent-rail.png), [1](windows-emergent-0.png), [2](windows-emergent-1.png), [3](windows-emergent-2.png) | [second live](windows-snapshot-second-live.png), [first live](windows-snapshot-first-live.png) | [windows.json](windows.json) |

## Limits of this evidence

The live run routed slots to `plot` and `flow`; the `compare`, `matrix`,
`bars`, `sequence` and `visual` paths were checked offline (Rust validation
and stand-in provider tests, Chromium layout tests and the snapshot fixture)
rather than by a live provider call. The captures replay stored turns; the
Windows host additionally ran the local stand-in streamed follow-up described
above. The live provider run was not repeated after the repair commit; its
transcripts and ledger entries above are reused.
