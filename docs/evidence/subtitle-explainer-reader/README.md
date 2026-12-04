# Subtitle reader: execution evidence

Part 3 of the four-part subtitle explainer: right-drag selection, the shared
reader, Windows companion playback and the app-owned watch screen. The Windows
and app-owned surfaces were driven for real; the browser captures render the
same built screens in Chromium. Nothing here was sent to Gemini: the only
"model" was the loopback stand-in, so the run cost nothing from the shared
budget and used no personal key or profile.

## What ran

| Surface | Command | Revision | Result |
| --- | --- | --- | --- |
| Windows app (WebView2, debug build) | `node docs/evidence/subtitle-explainer-reader/scripts/collect.mjs 8194 9355 artifacts/reader-native-final3` | build head `d37e1c4` | `PASS`; `windows/receipt.json` |
| Browser screens (vto-web, headless Chromium) | `node docs/evidence/subtitle-explainer-reader/scripts/browser.mjs 8192 artifacts/reader-browser-final` | same build | `PASS`; `browser/browser-receipt.json` |

Both scripts start their own loopback stand-ins and delete/seed a disposable
data folder; both write a receipt with every check and the SHA-256 of each
capture.

## Browser captures

`browser/` holds the app-owned watch screen at 1280×720 and 384×854, before
and after the reader opens:

- `browser-1280-before.png` / `browser-384-before.png`: the watch screen with
  the Korean cue and the `설명` / `기록` actions (44 px).
- `browser-1280-after.png`: the reader as a right side panel with the selected
  wording, timestamp, prose, the sandboxed visual's `다음` control at step 2,
  the cost, the follow-up input and both `닫기` and `영상으로 돌아가기`.
- `browser-384-sheet.png` / `browser-384-collapsed.png`: the same conversation
  as an expanded bottom sheet and collapsed to its handle.

The receipt records `sheet: true`, `overflow: false`, `visual: true` and the
shown cost (`든 비용 3.5원` from the stand-in's usage). The watch screen's
YouTube iframe was answered locally by a route stub that speaks the same
`listening` / `infoDelivery` postMessage protocol, so the capture never
reaches YouTube or any other network host. The direct-media watch path is
covered by `tests/ui/explainer.test.ts`; this capture shows the existing embed
path, both through the one `Explainer` component.

## Windows captures

`windows/` holds the app-owned companion over the isolated site window:

- `site-band.png`: the site window's own overlay (the two explanation actions
  stay in the page only as the keyboard entry).
- `after-band-narrow.png`: the companion band, sized to the page's subtitle
  box at 1280×800. The companion child webview is transparent outside the
  band and the panel; captures show only that webview, so transparent pixels
  render white here and the lecture behind is not part of the image.
- `after-reader.png`: the shared reader in the companion after the right-drag;
  `after-visual.png`, `after-follow-up.png` after the generated control and the
  stored follow-up.
- `after-fullscreen-band.png`, `after-dpr-band.png`: the band after the player
  entered fullscreen (page 1920×1080; companion band 707×89) and after the
  emulated DPR change to 1.5 (companion 545×72). The band follows the page's
  CSS geometry, including the device-pixel ratio.
- `after-restart.png`: after the app was killed and relaunched, the history
  conversation reopened with its saved visual state and no new model call.

The receipt for the run records:

- one right-drag → exactly one model call; the second (keyboard) explanation
  is call 3 with the follow-up call 2; history reopen and restart add none;
- the page's `video_explanations` invocation refused by the ACL;
  `player_report` and `companion_action` are the page's/companion's only
  channels;
- P28 `pause` and `play` delivered to the site overlay
  (`__vtoPlayback`, captured in the page), and Return resumed only after the
  pause;
- Close and Escape left the player paused; a cancelled drag sent no request
  and resumed the player it had paused; an account sign-out closed the reader
  and left it paused;
- the saved visual state `{"v1":{"step":2}}` and the stored follow-up
  `가중치의 합이기 때문입니다.` survived the restart with the call count still
  at three.

## Limits

- The Gemini replies, usage and costs are the loopback stand-in's; they show
  the interface, not model quality or real billing.
- The Windows screenshots are the companion webview's own surface, not a
  desktop composite; the site window is captured separately.
- The DPI change was emulated with CDP `Emulation.setDeviceMetricsOverride`
  (`deviceScaleFactor: 1.5`), which is what the companion's page sees; the OS
  window scale was not changed.
- The browser capture uses a local iframe stub in place of YouTube's embed
  page; the app's embed path (iframe, postMessage, pause/resume commands) is
  the production one.
- The Android task's reader integration is not covered here.
