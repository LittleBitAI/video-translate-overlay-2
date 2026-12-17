# Adaptive diagram orientation — before and after

The stored Multi-Head Latent Attention follow-up flow diagram (the `mla-1`
flow turn in
[`../streaming-diagrams/turns.json`](../streaming-diagrams/turns.json)) and a
branching DiT-style flow diagram built for this check were replayed on
Chromium (`vto-web --stand-ins`) and the packaged Windows app (WebView2). Each
flow card was measured at the natural rail width (narrow) and with the Watch
grid's rail column widened to 980 px so the card reports a ~900 px reading
pane, at steps 0 and 1.

The DiT fixture has 7 nodes and 8 edges in 6 layers, a two-node layer
(패치 임베딩 and 타임스텝 조건), and two skip edges (타임스텝 조건 → DiT 블록 2,
패치 임베딩 → DiT 블록 2) beside the chain. It is defined in the capture
script and seeded into a disposable library; no model call is made.

## Revisions and environment

| Surface | Revision | Engine |
| --- | --- | --- |
| Before | `88bd75fdfdb9449b91f0b3b3f9503ebe7e946617` | Chromium 149.0.7827.55, WebView2 159.0.4402.55 |
| After | `c2bac3829660d7e2005d3b53ce96d91b84484f05` | Chromium 149.0.7827.55, WebView2 159.0.4402.55 |

Both builds report their revision in `meta[name=wiki-build-head]`; the Windows
host also reports `__WIKI_NATIVE_BUILD_HEAD__`. The after run asserted the
served revision matches the commit; the before build ran with
`src/ui/visual/diagram.ts` checked out from the commit before the change.
Later commits on this branch change only this evidence, so the application
source of `c2bac38` is the source under review. Environment: Windows 11
10.0.26200, Node 24.18.0, npm 11.16.0, Playwright 1.61.0, Vite 8.3.8, Svelte
5.57.3.

The after capture was rerun after the review repair in `c2bac38`: a horizontal
flow skip edge without a label now raises the scene height so its lane stays
inside the viewBox, and a horizontal sequence row is centred on the available
width so both outer box strokes stay inside it. Both are pinned offline in
`tests/ui/visual-renderer.test.ts` (`skip lanes stay inside the SVG in both
orientations and label choices`, `sequence stages run in a row at a wide width
and stack top to bottom at a narrow width`). The rerun changed one bound by
1 px — the DiT wide SVG is 150 px tall instead of 149 px — and left every
other recorded bound identical.

```powershell
# before the change
npm run build
cargo build --locked -p video-translate-overlay --bin vto-web --jobs 2
$env:LIBCLANG_PATH="$env:LOCALAPPDATA/Programs/Python/Python310/Lib/site-packages/clang/native"
cargo build --locked -p video-translate-overlay --features app --bin video-translate-overlay --jobs 2 --target-dir C:/vto35
node scripts/verification/explanation-adaptive-diagrams.mjs artifacts/adaptive-baseline C:/vto35/debug/video-translate-overlay.exe --baseline
# after the change
npm run build
cargo build --locked -p video-translate-overlay --features app --bin video-translate-overlay --jobs 2 --target-dir C:/vto35
node scripts/verification/explanation-adaptive-diagrams.mjs artifacts/adaptive-after C:/vto35/debug/video-translate-overlay.exe
```

The wide measurement widens the app's own Watch grid
(`grid-template-columns: minmax(0, 68fr) 980px`), so the card reports 903 px
on Chromium and 888–903 px on WebView2. Narrow is the natural rail at a
1440 px Chromium viewport (379 px) and the maximized Windows window (518 px).
The script is `scripts/verification/explanation-adaptive-diagrams.mjs`.

## Measured bounds

| Diagram | Host | Width | Before SVG / overflow | After SVG / overflow | After orientation | After min box |
| --- | --- | ---: | --- | --- | --- | ---: |
| mla-1 flow | Chromium | 379 px | 1058×103 / 679 px | 379×506 / 0 px | top to bottom | 280 px |
| mla-1 flow | Windows | 518 px | 1058×103 / 540 px | 518×506 / 0 px | top to bottom | 280 px |
| mla-1 flow | Chromium | 903 px | 1058×103 / 155 px | 903×82 / 0 px | left to right | 120 px |
| mla-1 flow | Windows | 888 px | 1058×103 / 170 px | 888×82 / 0 px | left to right | 120 px |
| DiT flow | Chromium | 379 px | 953×177 / 574 px | 379×580 / 0 px | top to bottom | 151.5 px |
| DiT flow | Windows | 518 px | 953×177 / 420 px | 518×580 / 0 px | top to bottom | 221 px |
| DiT flow | Chromium | 903 px | 953×177 / 50 px | 903×150 / 0 px | left to right | 120 px |
| DiT flow | Windows | 903 px | 953×177 / 50 px | 903×150 / 0 px | left to right | 120 px |

Every measurement recorded `clipped: false` and `overlap: false` for the SVG
text bounds, and every after measurement recorded `routesOffBoxes: true` (no
path point inside a node box). Before the change the card overflowed
horizontally at every width and every box was 84 px wide; after it, each
narrow card fits the stage width at 0 px overflow and runs top to bottom, and
each wide card runs left to right with 120 px boxes. Steps 0 and 1 measured
the same bounds; both are in the receipts. The stored mla-1 flow at 518 px
matches the recorded baseline in
[`../streaming-diagrams/windows.json`](../streaming-diagrams/windows.json)
(1,058×103 px, 540 px horizontal overflow).

## Captures

| Host | Width | mla-1 flow | DiT flow |
| --- | --- | --- | --- |
| Chromium | narrow | [before](baseline-browser-mla-narrow.png) · [after](browser-mla-narrow.png) | [before](baseline-browser-dit-narrow.png) · [after](browser-dit-narrow.png) |
| Chromium | wide | [before](baseline-browser-mla-wide.png) · [after](browser-mla-wide.png) | [before](baseline-browser-dit-wide.png) · [after](browser-dit-wide.png) |
| Windows WebView2 | narrow | [before](baseline-windows-mla-narrow.png) · [after](windows-mla-narrow.png) | [before](baseline-windows-dit-narrow.png) · [after](windows-dit-narrow.png) |
| Windows WebView2 | wide | [before](baseline-windows-mla-wide.png) · [after](windows-mla-wide.png) | [before](baseline-windows-dit-wide.png) · [after](windows-dit-wide.png) |

Receipts: [Chromium before](browser-baseline.json),
[Chromium after](browser.json), [Windows before](windows-baseline.json),
[Windows after](windows.json).

## Runtime logs

The Chromium host logs one console line: the 404 for
`/videos/<key>/summary` when no summary is stored, which the screen expects
and the baseline run also logs. The receipt keeps it under `logs`;
`unexpectedLogs` is empty. The Windows host logged nothing.

## Limits

The replay used disposable libraries and stored or fixture envelopes; the
stand-in provider made no model call. The wide reading pane is the app's own
grid with a wider rail column, not a different window size. The offline test
suite (`tests/ui/visual-renderer.test.ts`) covers the same orientation and
wrapping rules in Chromium, including the ASCII token check. The server gate
round is owned by the server and is reported separately.
