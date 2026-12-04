# Subtitle reader: execution evidence

Part 3 of the four-part subtitle explainer: right-drag selection, the shared
reader, Windows companion playback and the app-owned watch screen. The Windows
and app-owned surfaces were driven for real; the browser captures render the
same built screens in Chromium. Nothing here was sent to Gemini: the only
"model" was the loopback stand-in, so the run cost nothing from the shared
budget and used no personal key or profile.

## What ran

| Surface | Command | Built head | Result |
| --- | --- | --- | --- |
| Windows app (WebView2, debug build) | `node docs/evidence/subtitle-explainer-reader/scripts/collect.mjs 8203 9353 artifacts/reader-native-final9` | `fd15c72` | `PASS`; `windows/receipt.json` |
| Browser screens (vto-web, headless Chromium) | `node docs/evidence/subtitle-explainer-reader/scripts/browser.mjs 4975 artifacts/reader-browser-final6` | `fd15c72` | `PASS`; `browser/browser-receipt.json` |

Both receipts hash the executable they ran (`video-translate-overlay.exe`
`908966ca…35b69163`, 94,801,408 bytes; `vto-web.exe` `ff4096f3…f247dc0845`)
and record the head the binary reports it was built from; it equals the source
head in both, and both started from a clean working tree (`dirty: []`). Both
scripts start their own loopback stand-ins and seed a disposable data folder;
nothing touches the network, a real key or the user's profile.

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
shown cost (`든 비용 3.5원` from the stand-in's usage), plus one paid
explanation call (`cost_krw` 3.4571625) and no second charge when the stored
conversation is read back. The watch screen's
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
- `after-fullscreen-band.png`: the companion band over the page's fullscreen
  player (page 1920×1080; band 707×89). `after-fullscreen-composite.png` is the
  OS compositor's own image of the whole screen: the lecture and the
  app-owned band together.
- `after-dpr-band.png`: after the page's emulated device ratio changed to 1.5,
  the band still follows the page's CSS geometry (companion 545×72).
- `after-dpi-native.png`: the desktop composite at a real per-monitor OS scale
  of 125% on the second display. The site window reports DPI 120 through
  `GetDpiForWindow`; the page's `devicePixelRatio` is 1.25 without emulation;
  the band's CSS box (479.2×62.4) equals the page's subtitle CSS box
  (478.5×61.8, within the 1 px tolerance already asserted); and the child
  `WRY_WEBVIEW` is 598×77 physical pixels against 599×78 wanted at 1.25.
- `after-restart.png`: after the app was killed and relaunched, the history
  conversation reopened with its saved visual state and no new model call.

The receipt for the run records:

- the whole app ran with a disposable signed-out profile; the key was a
  stand-in value of the right shape, and the site window opened the loopback
  lecture only after the first open was refused with the account gate;
- closing the site window while a job was running hid it (the window's
  visibility from outside, not just the page's DOM) and opening the same video
  again showed the window and its controls; the temporary active job was
  cleared afterwards;
- the site page's `video_explanations` invocation was refused by the ACL;
  `player_report` and `companion_action` are the page's/companion's only
  channels;
- P28 `pause` and `play` delivered to the site overlay (`__vtoPlayback`,
  captured in the page), and Return resumed only after the pause;
- a report or retire naming another page's video returned `403 wrong_page`
  before the companion changed (the embedded YouTube form is covered by
  `src-tauri/src/companion.rs`, which needs no window);
- with the stand-in key deleted, a selection made with saved subtitles was
  refused (428 no key); `설정으로 가기` moved the app's screens window to
  `/preferences` (its `Gemini 개인키` heading was read there) while the
  companion kept its reader document and `window.vtoReport` a function
  (`settings_recovery`);
- one right-drag → exactly one model call; the follow-up was call 2 and the
  keyboard explanation call 3; history reopen and restart added none
  (`restart.calls` is the same three);
- Close and Escape left the player paused; a cancelled drag sent no request,
  closed nothing and resumed the player it had paused; an account sign-out
  closed the reader and left the player paused;
- the saved visual state is `{"0:v1":{"step":2}}` (turn 0, block `v1`), and
  the stored follow-up `가중치의 합이기 때문입니다.` plus that visual state
  survived the restart history reopen.

## Limits

- The Gemini replies, usage and costs are the loopback stand-in's; they show
  the interface, not model quality or real billing.
- The Windows screenshots are the companion webview's own surface, except
  `after-fullscreen-composite.png` and `after-dpi-native.png`, which are the
  desktop compositor's captures of the site window and its companion together.
- The 125% test used the second monitor's real per-monitor scale through
  DisplayConfig; the scale was restored to 100% and the receipt records the
  restored probe (`dpi_probe_restored` 96).
- The browser capture uses a local iframe stub in place of YouTube's embed
  page; the app's embed path (iframe, postMessage, pause/resume commands) is
  the production one.
- The evidence commit differs from the built head only in `docs/evidence`;
  the executable hashes and embedded build head above name the code that ran.
- The Android task's reader integration is not covered here.
