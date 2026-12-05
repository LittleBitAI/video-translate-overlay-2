# Subtitle reader: execution evidence

Parts 3 and 4 of the four-part subtitle explainer: right-drag and touch
selection, the shared reader, Windows companion playback, the app-owned watch
screen, and the Android companion over native playback. The Windows, Android
emulator and Galaxy surfaces were driven for real; the browser captures render
the same built screens in Chromium. Nothing here was sent to Gemini: the only
"model" was the loopback stand-in, so the runs cost nothing from the shared
budget and used no personal key or profile.

## What ran

| Surface | Command | Built head | Result |
| --- | --- | --- | --- |
| Windows app (WebView2, debug build) | `node docs/evidence/subtitle-explainer-reader/scripts/collect.mjs 8285 9435 artifacts/reader-native-final45` | `6c88c27` | `PASS`; `windows/receipt.json` |
| Windows app, late confirmation across a reload | `node docs/evidence/subtitle-explainer-reader/scripts/late-confirmation.mjs 8286 9436 artifacts/late-final22` | `6c88c27` | `PASS`; `windows/late-confirmation.json` |
| Windows app, finished load after DOM readiness | `node docs/evidence/subtitle-explainer-reader/scripts/load-finished.mjs 8287 9437 artifacts/load-finished15` | `6c88c27` | `PASS`; `windows/load-finished.json` |
| Browser screens (vto-web, headless Chromium) | `node docs/evidence/subtitle-explainer-reader/scripts/browser.mjs 4995 artifacts/reader-browser-final29` | `6c88c27` | `PASS`; `browser/browser-receipt.json` |
| Android emulator (x86_64, Android 16, API 36) | `node docs/evidence/subtitle-explainer-reader/scripts/android.mjs emulator-5556 8790 9301 artifacts/android-acceptance-emulator-final4 src-tauri/gen/android/app/build/outputs/apk/x86_64/debug/app-x86_64-debug.apk emulator` | `6f631a3` | `PASS`; `android-emulator/receipt.json` |
| Galaxy SM-G996N (Android 15, API 35, arm64-v8a) | `node docs/evidence/subtitle-explainer-reader/scripts/android.mjs R3CR60QPS2J 8790 9302 artifacts/android-acceptance-galaxy-final2 src-tauri/gen/android/app/build/outputs/apk/arm64/debug/app-arm64-debug.apk device` | `6f631a3` | `PASS`; `android-galaxy/receipt.json` |

The Windows and browser receipts hash the executable they ran
(`video-translate-overlay.exe` `36b500d3…33590b71`, 94,891,520 bytes;
`vto-web.exe` `c273a82c…edbcb535`, 12,769,792 bytes) and record the head the
binary reports it was built from; it equals the source head in all four, and
all started from a clean working tree (`dirty: []`). The two focused runs have
their own receipts (`windows/late-confirmation.json`,
`windows/load-finished.json`, same head and executable hash, `build`
`6c88c27`). All scripts start their own loopback stand-ins and seed a
disposable data folder; nothing touches the network, a real key or the user's
profile. The runs were made from an isolated checkout of `6c88c27` so the
branch's concurrently synchronized Apple documentation commits could not make
the tree dirty during a run; the source and binaries are the ones above. The
failed attempts around this source are recorded here so none of them is
reused: `final32`/`final34`/`final40`/`final41` failed the close step because
the job worker resolved the seeded active row before the window was closed
(the script now seeds it immediately before Close); `final33` failed the
per-monitor scale probe, whose helper window reports the system DPI under
PowerShell 7.7's manifest even after the OS scale changes (the probe now also
reads the OS's own `scale_rel` and the app's window DPI and
`devicePixelRatio` remain the acceptance); `final35` and `final37`/`final38`
failed the account step because the script's raw P28 pause had no reading
session (the playback command now names the companion's own session);
`final43` failed the first right-drag at the round-18 rule because the raw P28
check and the companion's first press both named reading session 1 (the
collector now reloads the companion after the direct check, which starts a new
document and counter); and `final36`/`final39` were diagnostics of that step.
Every script failure still wrote its receipt with its steps and error; none of
those receipts is in `windows/`.

## Android

The fourth part hosts the same shared reader in an app-owned bundled-content
WebView over Android playback (`CompanionView.kt`). The activity's view
hierarchy carries it above the normal Tauri webview and above the
`WebChromeClient` fullscreen video view; the page's assets come only from
`WebViewAssetLoader`, every other request and every navigation is refused, and
Rust is reached through one `WebMessageListener` whose eight commands are
whitelisted in `src-tauri/src/bridge.rs`. The site page and its frames have no
such channel. The page keeps drawing its own subtitle while the reader is
closed, so the video underneath is never replaced by a separate reading route.

The Android runs drive the installed app through its own WebView debugging
protocol over adb, with the same loopback lecture and Gemini stand-in as the
Windows runs: no network host and no personal key, and the shared ledger stays
at US$4.989023 remaining. Both receipts record `build_head == source.head`
`6f631a3`, the installed APK's SHA-256 and `restored: true` (the isolated
verification data folder is detached afterwards; the Galaxy's own library, key
and sign-in are not touched). Their `source.dirty` names only this record's own
files and the acceptance script (`docs/evidence/subtitle-explainer-reader/`,
`scripts/android.mjs` and `src-tauri/README.md`); no compiled application
source path differs from `6f631a3`.

The emulator (Android 16, 1080×2400, 360×800 CSS) and the Galaxy SM-G996N
(Android 15, 1080×2400, 384×853 CSS) ran the same steps:

- a single tap on the displayed cue opened nothing and spent nothing; double
  tap paused the video and opened the enlarged frozen cue in the bottom sheet,
  each term its own target; one term tap made exactly one model call;
- the process diagram stepped to `현재 단계: 2`, the Softmax slider moved the
  temperature to `5.0` and the probabilities changed, and the gradient
  demonstration stepped to `단계 1, x = 1.800` — the three custom programs ran
  in the sandbox, one active at a time, and each control changed only its own
  demonstration;
- a non-terminating visual program showed the reader's fallback, and its
  trusted `닫기` still worked 2.2 s after the tap (the sandbox deadline);
- phrase mode picked the first and last term without spending, then one
  submit spent once;
- a real screen tap raised the system keyboard over the sheet; the typed
  follow-up reached the field, `보내기` stayed visible (the page viewport
  shrank from 853 to 495 CSS px on the Galaxy), and one send made one call
  and showed the stored answer. On Android 15 the window is not resized for
  the IME; the companion sizes the page above the keyboard (`c977cbd`), and
  `03b-reader-keyboard-device.png` shows the sheet's send and return controls
  above the keyboard;
- Return resumed the same player; Back closed the reader first and left
  playback paused; over fullscreen the first Back kept the fullscreen element
  and the second exited it;
- backgrounding the app kept the open reader on its frozen cue, and the paused
  video did not resume when the activity came back (`background`);
- replacing the page's `<video>` element retired the reader bound to the old
  player (`old_reader_retired: true`); the replacement took the slot only once
  the reader was closed, and a fresh double tap paused it and Return resumed
  that player (`player-replacement`);
- rotation kept the frozen selection: the sheet became the side panel in
  landscape and the sheet again in portrait;
- after an app restart the reader reopened the stored answer with no model
  call; the overlay's history control listed five entries and reopened one
  without spending (`restart-and-history`, `history_spent: false`);
- a provider error showed the reader's alert; the missing key showed its
  message and `설정으로 가기` navigated the one window to
  `http://tauri.localhost/preferences` while the companion stayed loaded;
- the site page's `video_explanations` was refused by the capability ACL, its
  frame had no bridge and no IPC, the companion refused `put_api_key` and its
  fetch to `https://example.com` failed (`blocked: Failed to fetch`; every
  non-bundled request is answered 403);
- signing out retired the open reader; deleting the video retired it and the
  reopened page showed no cue.

### Device and emulator observations

The Galaxy receipt's `device.kind` is `device` (SM-G996N, Android 15, arm64);
the emulator's is `emulator` (sdk_gphone64_x86_64, Android 16, x86_64). In each
run's 24 captures, `*-device.png` is the device's own screen (`adb exec-out
screencap`), while the other PNGs are the companion WebView's surface over CDP,
so they show the page without the system bars and the keyboard. The Galaxy's
own screen shows the sheet over the paused video, the keyboard over the sheet,
and the fullscreen reader above the video. The gestures are adb-injected touch
and key events at the screen's coordinates, not a person's hand: they exercise
the production input paths but are not a manual usability review. The phone was
left on its normal profile with the debug build installed (same application id
and debug signing key, version 0.1.10); the release update path can replace it
without losing data.

## Source binding

The runtime observations name the code they were made from, not a source
range a later merge can silently diverge from:

- The observed head is `6c88c27e602d8ca2db43af2971c9ac21405733f8` (tree
  `a8f499cb37cccf996821b71a2dcd00950c7bf985`); the four receipts record it as
  `source.head`, `dirty: []`, and the executable's embedded build head equals
  it. The round-19 reader fix is `6c88c27` (the pause acknowledgement bound to
  its companion page as well as its reading session, and the gate, record and
  delivery of one playback command as one turn); `167f87a` adds only the
  collector's companion reload after the direct P28 check, and `a66f811` the
  round-18 reading-session acknowledgement and returned-session rule. The
  round-17 fix `179e512` (the reading-session and library-entry binding) and
  its observed head `c514005` are ancestors; the commits from `c514005` to
  `6c88c27` change the reader source, the acceptance script and their
  documentation, and no runtime result is reused from an earlier head.
- The Android receipts name `6f631a310ff2d5f844a44c4beb13b1f871868f18`
  (tree `d33605cfdda5660787b08cdd3237c22778f1fc5e`) as `source.head`, and
  each APK's embedded build head equals it (`build.agrees: true`); their
  `source.dirty` lists name only this record and its acceptance script. The
  x86_64 APK is
  `0c49e463564e702ed4555e2d4346c6dac0926191f6dbea3bd1f9fef7d8abaa27`
  (555,525,307 bytes) and the arm64 APK is
  `e7a86262cdeb686315978a03d9be66deecef7ef58ffd0bb5ac674f09ebd2221e`
  (550,856,393 bytes). The Android reader paths this part changed — `src/companion/`,
  `src/ui/explainer/`, `src/overlay/`,
  `src-tauri/src/{android,app,bridge,lib,screens}.rs`,
  `src-tauri/gen/android/app/src/main/java/dev/vto/overlay/`,
  `src-tauri/gen/android/app/build.gradle.kts`,
  `src-tauri/gen/android/app/src/main/AndroidManifest.xml`,
  `tests/ui/companion-android.test.ts`, `tests/overlay/reporter.test.ts` —
  reached `6f631a3` through the implementation commit `27db88f` and its three
  follow-ups (`e8a06f4` seeds only the verification profile; `c977cbd` sizes
  the page above the keyboard; `6f631a3` adds the background and replacement
  acceptance steps). The evidence commit that adds this record changes only
  `docs/evidence`, `src-tauri/README.md` and the acceptance script, so the
  diff over those source paths from `6f631a3` to the evidence head is empty.
- The reader source paths are `src/companion/`, `src/ui/explainer/`,
  `src/ui/api.ts`, `src/overlay/`, `src-tauri/src/app.rs`,
  `src-tauri/src/companion.rs`, `src-tauri/src/commands.rs`,
  `src-tauri/src/lib.rs`, `src-tauri/src/web.rs`,
  `src-tauri/capabilities/companion.json`, `companion.html`,
  `vite.overlay.config.ts`, and the reader and watch UI tests. The binding to
  a later reviewed head is the empty diff over those paths:

  ```
  git diff --stat 6c88c27..HEAD -- src/companion src/ui/explainer src/ui/api.ts src/overlay src-tauri/src/app.rs src-tauri/src/companion.rs src-tauri/src/commands.rs src-tauri/src/lib.rs src-tauri/src/web.rs src-tauri/capabilities/companion.json companion.html vite.overlay.config.ts tests/ui/companion.test.ts tests/ui/explainer.test.ts tests/ui/watch.test.ts
  ```

  The evidence commit that adds this file, and the branch's concurrently
  synchronized Apple documentation/evidence commits, add no reader source or
  test change after `6c88c27`; the command prints nothing.
- From the previous observed head `78b68f3` to `179e512`, the merged Apple
  commits touched `src-tauri/src/app.rs` and `commands.rs` only by
  `#[cfg(windows)]`/`#[cfg(desktop)]` attributes and iOS capability
  registration (which compile identically on Windows) and
  `src/ui/Library.svelte` (not a reader path). Every reader interaction,
  geometry capture and browser screen was observed again at `6c88c27` in the
  four runs above; no runtime result is reused from an earlier head.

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
- `after-companion-reload.png`: the reader the reloaded companion page opened
  after the first reader closed and the webview was reloaded. The replacement
  page's own right-drag made the fourth model call and its reader covered the
  whole site window (companion 1280×800, two full-size `WRY_WEBVIEW`
  children) where the band had been 478×62.
- `after-fullscreen-band.png`: the companion band over the page's fullscreen
  player (page 1920×1080; band 707×89). `after-fullscreen-composite.png` is the
  OS compositor's own image of the whole screen: the lecture and the
  app-owned band together, with no other application in it. The capture
  helper first makes the site window the foreground window (attaching to the
  foreground thread's input queue and switching to it), raises it topmost for
  the pixels, and refuses to return an image unless the OS reports this
  window's root as the foreground root; the receipt records
  `foreground: true`.
- `after-dpr-band.png`: after the page's emulated device ratio changed to 1.5,
  the band still follows the page's CSS geometry (companion 545×72).
- `after-dpi-native.png`: the desktop composite at a real per-monitor OS scale
  of 125% on the second display, with the same foreground check
  (`foreground: true`, window DPI 120). The page's `devicePixelRatio` is 1.25
  without emulation; the band's CSS box (479.2×62.4) equals the page's
  subtitle CSS box (478.5×61.8, within the 1 px tolerance already asserted).
  `dpi_band_physical.want` is 599×78 at that scale, but the helper's child
  enumeration returned `child: null` (it listed the band's 478×62 box, the
  same value the round-17 receipt records); the acceptance is the CSS box
  equality, the window DPI 120 and both pages' `devicePixelRatio` 1.25. An
  earlier attempt failed exactly here when another
  application held the foreground: the helper threw instead of writing a
  receipt, and the collector exited non-zero. The first full run of round 14
  (`artifacts/reader-native-final25`) failed the same way at the fullscreen
  composite because Windows Search held the foreground; that run was repeated
  from the same clean head (`final26`) and passed, so no result is reused from
  the failed attempt.
- `after-restart.png`: after the app was killed and relaunched, the history
  conversation reopened with its saved visual state and no new model call.
- `before-load-finished.png`: the reader open over the band while the page's
  load event is still held by one delayed image response (`readyState`
  `interactive`). `after-load-finished.png`: after that response was released
  and the page reached `complete`, with the same reader still open.
- `embedded-confirmation.png`: the app-owned Yes/No dialog the lecture page's
  request to show a stored YouTube video produced. The page cannot draw or
  click it; the acceptance answers it from outside the app.
- `embedded-reopen.png`: the same dialog after the site document was reloaded
  and the reader's history control asked to reopen the stored video — the
  cost-free reopening path, with no `create_job` behind it.
- `embedded-reconfirm.png`: the dialog after a second reload, asked again by
  `create_job` for the same stored video (the research page's experiment).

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
  before the companion changed. The embedded YouTube form is covered without a
  window by the Rust tests: a lecture page's frame report is accepted only for
  the video the person confirmed in the app's own dialog, refused with 403 for
  a stored video nobody confirmed, for another lecture, and for a YouTube page
  naming another video; a confirmation is not borrowed by another page or
  video (`create_job_asks_the_person_before_granting_a_foreign_youtube_video`
  and `a_lecture_page_reports_the_youtube_player_only_after_the_confirmation`);
- the embedded confirmation ran in the app too: from the loopback lecture
  page, `create_job` for a stored YouTube video's URL asked the app-owned
  dialog (`embedded-confirmation.png`, title `자막 표시 확인`), whose No
  answer left the report refused (403) and whose Yes answer let the same
  report through, with the companion following the stored YouTube cue;
- reloading the confirmed site document is a new document: the first
  cross-page report returned `403 wrong_page` with no dialog
  (`embedded_reload.after_reload`). The same `open_history` report the
  history control sends then asked the dialog again (`embedded-reopen.png`)
  and, answered Yes, reopened the reader with the stored action and cue
  (`embedded_reload.reopen.payload`) — no `create_job` and no translation.
  After a second reload `create_job` asked again
  (`embedded-reconfirm.png`), reused the stored ready job and the confirmed
  report was accepted (`embedded_reload.reasked`);
- the focused late-confirmation run leaves the dialog open while the site
  document reloads and then answers Yes (`windows/late-confirmation.json`,
  `answer` Yes). The app log records
  `embedded confirmation discarded: the document that asked was replaced`,
  the replacement document's report is refused (`403 wrong_page`,
  `after_answer`), and the pending `create_job` ask that the deferred
  navigation re-delivers for the replacement document is declined (one entry
  in `extra_dialogs`, No). No grant is recorded for the replacement document;
- the focused finished-load run opens the reader after DOM readiness while
  one image response is held (`windows/load-finished.json`): `before_reader`
  is `readyState: interactive` with one pending response, the reader is open
  (`reader_opened.reader: true`), and after `release` (one response) the page
  reaches `complete` with the reader still open (`after_load_finished.reader:
  true`). The app log records `companion kept: the finished load belongs to
  the document that owns the reader`; the load-finished cleanup did not
  dismiss the current document's reader;
- a deleted video's `410` from the job lookup is treated as absence: the
  companion is hidden instead of keeping its last cue
  (`a_deleted_video_hides_the_companion_instead_of_erroring`), and the
  companion page drops its band, reader and pending resume when the app
  evaluates `vto-video-deleted` for the video it shows
  (`tests/ui/companion.test.ts`);
- with the stand-in key deleted, a selection made with saved subtitles was
  refused (428 no key); `설정으로 가기` moved the app's screens window to
  `/preferences` (its `Gemini 개인키` heading was read there) while the
  companion kept its reader document and `window.vtoReport` a function
  (`settings_recovery`);
- one right-drag → exactly one model call; the follow-up was call 2 and the
  keyboard explanation call 3; after the companion was reloaded, a second
  held right-drag on the replacement page was call 4; history reopen and
  restart added none (`restart.calls` is the same four calls);
- the companion webview was reloaded after the first reader closed, the
  ordering the review named: the replacement page replayed the band
  (`reload_band`: companion 478×62, one full-size `WRY_WEBVIEW` child), its
  right-drag held one second (`reload_press_hold_ms` 1000) opened its reader,
  and the reader covered the whole site window (`reload_reader`: companion
  1280×800 equals the site page, two full-size `WRY_WEBVIEW` children);
- Close and Escape left the player paused; a cancelled drag sent no request,
  closed nothing and resumed the player it had paused; an account sign-out
  closed the reader and left the player paused, and the companion's `ready`
  action invoked after the sign-out delivered nothing — the band and reader
  stayed absent (`account_ready_replay`), because the cached report belonged
  to the retired account; a pause for the player the slot last showed,
  echoing the reading session that player's own press named
  (`account_pause_session`, reading 3), was delivered while the account was
  current (`account_pause_control`), and after the sign-out the P28 `play`
  for that same session returned `{"playback":"play"}` but no
  `__vtoPlayback` message reached the page and the video stayed paused
  (`account_held_play`) — its captured account, companion document or
  reading session was no longer current;
- the press pause the companion sends before its mode claim is delivered for
  the player's own accepted session (the early P28 `pause`/`play` steps and
  each drag's pause act on the page). The companion's own pause carries its
  page token to the site: `seen_after_pause` records the drag's pause with
  `"page":"mhvp9ro80ymx9w8tua"`, while the script's direct P28 controls carry
  `"page":null`. The delayed-report-before-claim race
  is not reproducible deterministically in this run; its focused test is
  `a_claim_restores_the_owner_a_delayed_report_took_before_it_landed`, which
  sends the pause between the delayed report and the claim and requires the
  captured player to receive it;
- the pause, its claim and the Return of one reading session name the same
  session number, and a later press starts the next one, so a Return held
  across a later selection on the same player is refused and the later
  session's Return is delivered: `a_playback_belongs_to_the_players_newest_reading_session`
  (the shared rule, including a pause held past its own session's Return and
  the next press after it), `a_played_resume_needs_its_reading_session_and_entry`
  (the slot's document/account/entry/reading table),
  `a_return_held_across_a_later_selection_on_the_same_player_is_refused`
  (the finding's ordering at the slot and through `companion_action`'s
  command path), `a_pause_held_past_its_reading_sessions_return_is_refused`
  (the round-18 ordering at the slot and through the same command path), and
  `a_return_captured_from_a_deleted_entry_cannot_resume_its_replacement`
  (the entry generation captured at the command's entry). The companion
  assigns the number: `tests/ui/companion.test.ts` asserts one pause and its
  claim and Return share it, and that two selections on the same player name
  different sessions. The page's pause acknowledgement carries that number
  and the companion page instance back
  (`a playback acknowledgement echoes the reading session and companion page
  its pause named` in the site overlay), and the companion applies it only to
  the session it names: a held report from an earlier session, or from a
  departed document whose counter restarted at the same number, cannot make
  the later session's Return resume an already-paused player
  (`a pause acknowledgement held from an earlier reading session cannot make
  Return resume a paused player`,
  `a reloaded companion’s reused reading number cannot accept the previous
  document’s acknowledgement`, with the matching path in
  `a pause acknowledgement from the reader’s own reading session updates the
  Return state`);
- the gate, acceptance record and site delivery of one playback command are a
  single turn, so two workers that pass the gate as a pause and its Return
  cannot submit their scripts in reverse order: a pause held inside its
  dispatch keeps the Return from recording or dispatching until it is out
  (`a_pause_accepted_before_its_return_cannot_be_delivered_after_it`; the
  test fails when the turn is removed). The native run cannot suspend a
  worker at that point, so this ordering is the window test's; the native
  drag's pause, its Return and the account controls exercise the same
  production path in order;
- the advertisement-transition ordering is Rust-proven by
  `an_advertisement_transition_advances_the_players_session` and
  `a_queued_return_cannot_play_after_an_advertisement_starts_or_ends`; the
  native run has no timed advertisement transition and cannot hold a worker
  across one, so its `account_held_play` step shows the post-retirement
  refusal of a command whose session is stale;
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
  DisplayConfig. The receipt records the OS's own scale beside the probe
  window's DPI: `dpi_probe_before.scale_rel` 0, `dpi_scale.requested` 1,
  `dpi_probe_after.scale_rel` 1 and `dpi_probe_restored.scale_rel` 0. The
  probe's helper window reports the process DPI awareness (system under
  PowerShell 7.7's manifest) and stays at 96 even after the scale changes, so
  the acceptance is the OS scale plus the site window's DPI 120 and both
  pages' `devicePixelRatio` 1.25, which the receipt also records.
- The browser capture uses a local iframe stub in place of YouTube's embed
  page; the app's embed path (iframe, postMessage, pause/resume commands) is
  the production one.
- The evidence commit differs from the built head only in documentation
  (`docs/evidence` and the research page's observed result); the reader
  source paths are identical to the ones the binaries were built from (see
  Source binding), and the executable hashes and embedded build head above
  name the code that ran.
- A confirmation does not survive an app restart or a new site document: a
  reload, link, redirect or history navigation revokes it before the new
  document's scripts run, and a reloaded embedded player asks the dialog again
  (`embedded_reload`); a same-document navigation (fragment, pushState) keeps
  it, because WebView2 raises no ContentLoading there. The native reload step
  reloads the loopback site document; the restart step still reopens the
  direct page, and a direct YouTube page needs no confirmation.
- The Windows fixture is loopback: the embedded-confirmation step asks the real
  dialog for a stored YouTube video and reports it from the lecture page, not
  from a live youtube.com iframe. The frame-forwarding path itself is covered
  by `src/overlay/page.ts` and the browser tests, not by this native run.
- The focused late-confirmation run records one platform artifact: with the
  navigation deferred behind the open dialog, WebView2 re-delivers the page's
  pending `create_job` invocation once for the replacement document. The
  script declines that dialog and records it in `extra_dialogs`; it grants
  nothing and is not a second selection by the person.
- The finished-load focused run reports the kept reader through the companion
  DOM and the app's own log line; the held image is a loopback response the
  script releases, so the page's load event timing is deterministic for this
  run but not a measured network condition.
- The queued-report ordering (a P27 report delayed before its document read)
  and the ready-time replay gap are proven by the Rust tests
  (`a_queued_report_cannot_act_on_the_replacement_documents_companion`,
  `a_caller_report_without_its_document_is_refused_in_every_form`, and the
  slot/ownership tables), not by a timed native suspension; the native runs
  cover the reload-with-dialog and finished-load orderings. The companion
  page reload handoff and the playback ownership are proven at the slot by
  `a_reloaded_companion_page_takes_over_while_the_departed_pages_updates_are_stale`,
  `a_held_resume_cannot_play_after_its_account_retires_or_page_reloads`,
  `a_played_resume_needs_its_reading_session_and_entry`, the two held
  reading-session orderings, and the pause acknowledgement, page identity and
  returned-session orderings (`a pause acknowledgement held from an earlier
  reading session cannot make Return resume a paused player`,
  `a reloaded companion’s reused reading number cannot accept the previous
  document’s acknowledgement`, the overlay's
  `a playback acknowledgement echoes the reading session and companion page
  its pause named`, `a_pause_held_past_its_reading_sessions_return_is_refused`
  and `a_pause_accepted_before_its_return_cannot_be_delivered_after_it`), and
  exercised natively
  after the first reader closes (`reload_band`/`reload_reader`) and after the
  sign-out (`account_held_play`). The native run cannot hold a worker across
  the retirement, so the held ordering itself is the Rust test; the native
  step shows the delayed command is refused at the slot. The same holds for
  the advertisement-transition ordering and for the claim-before-pause
  ordering: both are proven by the Rust tests (the slot tables, the
  `a_queued_return_cannot_play_after_an_advertisement_starts_or_ends` fake
  with a report landing between capture and execution, and the claim test's
  pause), and the native run exercises their production paths without a timed
  suspension. The companion page-start callback's freedom from the slot lock
  is proven by `a_companion_page_start_never_waits_for_the_slot` (the slot is
  held while the callback runs on another thread with a timeout); the native
  run cannot deterministically provoke the UI-thread cycle. The native run
  also cannot reorder a held pause acknowledgement or a pause behind its
  Return; those orderings are the Rust and browser tests above, while the
  native receipts show the page receiving the reading number each playback
  command named (`p28_pause_result.seen`, `account_pause_control`).
- A same-document player replacement is proven by the Rust tests, not by a
  timed native suspension: the old overlay's delayed retirement and the
  replacement's open reader
  (`a_delayed_mutation_from_a_replaced_player_cannot_close_the_replacement_reader`),
  the old player's delayed ordinary report after the replacement opened its
  reader
  (`a_delayed_report_from_a_replaced_player_cannot_reclaim_the_open_reader`,
  `a_delayed_mutation_from_a_superseded_player_cannot_reclaim_the_companion`),
  the boundary that a new player takes the slot only while the reader is
  closed (`a_new_player_takes_the_slot_only_while_the_reader_is_closed`), and
  the rule that a displaced player's retirement is recorded even while it
  cannot clear the replacement reader, so its held report and opener cannot
  return after Close
  (`a_retirement_is_recorded_even_when_it_cannot_clear_the_slot`), and the
  right-drag claim that holds the slot for the player the person pressed on
  before the asynchronous panel mode lands, restoring that player's whole
  report — payload, geometry and ownership — if a delayed report got in
  first, ignoring an obsolete or another page's mode update, and releasing the
  claim on abort or close
  (`a_right_drag_claim_refuses_the_replaced_players_report_until_released`,
  `a_claim_restores_the_owner_a_delayed_report_took_before_it_landed`,
  `a_claim_restores_the_snapshot_of_the_player_it_names`,
  `an_obsolete_or_foreign_mode_update_changes_nothing`,
  `a_press_or_band_update_does_not_move_focus`, and the P27-level
  `an_obsolete_mode_cannot_resurrect_a_released_claim_or_shrink_the_reader`;
  the companion's own state and mode sequence are covered by
  `tests/ui/companion.test.ts`). The native run holds the first right-press
  for one second (`press_hold_ms`) so the asynchronous native press claim
  completes while the gesture is still down: a focus move from that claim
  would cancel the drag before the release. A
  deletion that lands while a P27 report is being resolved is proven by
  `a_report_resolved_before_its_video_was_deleted_is_refused_after_it`. The
  native run exercises the ordinary player lifecycle and the video-deletion
  event, and its configured-embed steps alternate the lecture page's own
  overlay with the embedded player under one document (which exercises the
  rule that losing the slot to another reporter does not close it). The
  Android run swaps the `<video>` element while the reader is open
  (`player-replacement`): the old player's own retirement closes the reader
  bound to it, and the replacement takes the slot only after that close, then
  a fresh selection pauses and resumes it. A retirement or report held across
  that swap remains what the Rust tests above prove, not a timed native
  suspension.
- The Android model replies, usage and costs are the loopback stand-in's; they
  show the interface, not model quality or billing. The gestures, rotation,
  Back, the keyboard and the background/foreground step are adb-injected
  (`input tap`, `input text`, `settings put system user_rotation`, `input
  keyevent KEYCODE_BACK`, `input keyevent KEYCODE_HOME` and an activity
  start), and the keyboard was raised by the injected tap on the field; the
  player replacement is a scripted DOM `<video>` swap. The run does not
  measure how the app feels in a person's hand. The `*-device.png` captures are the
  device's own screen; the other Android PNGs are one WebView's surface over
  CDP. The forced visual timeout is the sandbox's own deadline (2.2 s
  observed), not a device thermal or memory stall. The Android run's model
  calls went to the stand-in through the loopback address, so they cost
  nothing and used no key; the ledger was read, not changed.
