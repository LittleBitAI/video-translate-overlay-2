# Subtitle reader — shared reading interface

This is the interface the Android task integrates. It is part 3 of the
four-part subtitle explainer; the backend and the visual runtime are separate
tasks, and nothing here declares the whole feature finished.

The reader lives in `src/ui/explainer/`:

| File | What it is |
| --- | --- |
| `types.ts` | The host contract, the P23-P26 view types, the submission id, `timestamp`, `won`, `offsetsInside`, `caretOffset`, `conversationCost`, `failedAttempts` and the 16 KiB visual-state bound. |
| `SelectionBand.svelte` | One subtitle line whose text can be right-dragged into an exact UTF-16 range, with the keyboard-free band also used by the injected page and the Windows companion. |
| `Explainer.svelte` | The reader: the selection step, the conversation, history, follow-ups, costs, saved visual state, focus and the panel/sheet layout. |

The watch screen (`src/ui/Overlay.svelte`) and the Windows companion
(`src/companion/Companion.svelte`) mount the same two components. Nothing in
the reader knows which host it runs in.

## Host adapter

A host passes an `ExplainerHost`:

- `request(method, path, body)` — the app's account-scoped P23-P26 client.
  The reader never builds a provider request and never sees a key.
- `videoKey()` and `digest()` — the video whose subtitles P8 served, and the
  served `subtitle_version_digest`. A request is refused when either is
  missing.
- `currentCue()` and `cueStart(seq)` — the cue under the player now, and the
  start time stored for a conversation's cue. The cue text is never taken from
  a remote page: the backend resolves the selected range from the stored
  version.
- `begin()` — a `PlayerSession` for the player the selection was made on.
- `expanded(open, selected)` — Watch pins the selected cue in the subtitle band
  and script while its captured pause is valid. Playback, history and close
  release the pin. Resuming playback leaves the reader's selected text intact,
  even when collapsed. The companion resizes its selection surface.
- `openSettings()` — opens the app's settings screen where it lives: the watch
  screen moves its own router, and the companion asks the app's screens
  window. The reader shows this action when an explanation is refused for a
  missing key; neither host unloads the reader to reach settings.

A `PlayerSession` is the only playback authority the reader has:

```ts
type PlayerSession = {
  pause(): void;          // pauses and records whether it was playing
  alive(): boolean;       // same player and pause, no intervening ad or playback
  playing(): boolean;     // current playback reported by the captured player
  wasPlaying(): boolean;  // refined while the pause lands
  resume(): void;         // only from Return to video
  retire(): void;         // navigation, account change, ad, replacement
  note?(wasPlaying: boolean): void;
};
```

`Return to video` calls `resume()` only when `alive()` and `wasPlaying()`.
Close, Escape, an account change, a deletion or a failure dismissal never call
it. A new selection that begins while the player is paused captures that
state, so its Return does not start playback either. A host that cannot prove
the same player is still on screen returns `alive() === false` — the reader
then keeps the answer readable but leaves playback paused.

## Selection

- A right-button press inside the subtitle line freezes that cue in the host
  and pauses the captured player before the reader shows. A drag paints only
  that line's text; release of a nonempty selection opens the reader and sends
  exactly one P23 request with `(digest, cue_seq, start_utf16, end_utf16,
  submission_id)`.
- An ordinary right-click, an empty or whitespace-only selection, Escape, or
  a pointer leaving the line sends nothing and resumes a player that was
  playing. The host also clears the frozen cue on either abort path, so the
  band follows the clock again instead of holding the cue the gesture began on.
- While a gesture is in progress the host keeps the cue it pressed, not the
  cue the latest report names: a report arriving mid-drag must not move the
  text or the UTF-16 offsets under the pointer.
- The press also captures the video and `subtitle_version_digest` it showed,
  and the release submits those, not the host's latest report. A replacement
  version that arrives mid-gesture then answers `stale_version` instead of
  charging for offsets against different wording.
- One `submissionId()` is minted per gesture. The backend's duplicate rule
  answers the first request for the same id. A second gesture cannot start
  during a session. While the reader is open, even in collapsed History
  without a captured player, a drag cannot pause playback or freeze the cue.
  The explicit explanation button can still switch from History to selection.
- The hit test of browsers' caret API needs the line to be hit-testable. A
  host whose overlay inherits `pointer-events: none` (so a left click reaches
  its player) turns pointers back on for the line for the duration of the
  drag only; the gesture itself is taken at the window's capture phase.
- The keyboard path is the host's `자막 설명` action (`selectCurrent()`): it
  freezes the current cue and opens the same reader with a readonly textarea
  of that cue, `선택한 부분 설명` and `자막 전체 설명`. Offsets are the
  textarea's own UTF-16 `selectionStart`/`selectionEnd`; no pointer is needed.
  The 44 px phone action stays disabled without a current cue. Watch enables
  selection from history when a cue and player are available.
  An uninterrupted pause keeps its original Return behavior. A preview replaced
  by an iframe or playback restarted from the player controls requires a fresh
  capture. Returning to selection always uses the cue at the current clock.

## What the reader shows

- The selected wording and the cue's start time (`m:ss`, or `h:mm:ss`), then
  continuous prose, code and equations, and optional visual blocks rendered by
  the existing sandboxed `src/ui/visual/` runtime. Visual state comes from
  P24's `visual_state` and is saved back with P26 at most 16 KiB for the whole
  conversation. Its stored keys are `"<turn seq>:<block id>"`: a visual id is
  unique only inside its answer, so two turns that both name `v1` keep
  separate states, restored to each turn's own `Answer`.
- A follow-up textarea and button. A posted follow-up sends only the message
  and a fresh submission id; the backend adds the stored passage and earlier
  turns. Turn numbers are the backend's. A failed follow-up keeps every
  earlier answer on screen and shows the failure, then re-reads the stored
  conversation so an attempt the provider charged before it failed appears
  with its cost; a context-limit failure offers no retry.
- The conversation's cost, or `든 비용 일부를 알 수 없음` when any dispatched
  attempt has an unknown cost. Failed attempts that stored no turn are listed
  with their message and known charge.
- History (P23 list, then P24 for the chosen entry), reachable without making
  a new selection. Reopening a stored conversation, with its saved visual
  state, makes no model call. A list entry shows the selected text, the cue
  time, the turn count and the stored cost.
- Loading, `no_key`, `stale_version`, `context_too_large`, unreachable and
  provider errors with a retry only where a retry is meaningful. A
  `account_changed` reply retires the session and closes the reader. The
  account-change event also replaces the reader instance with a fresh one, so
  the next account's first report can open a session instead of finding the
  old account's retired reader.
- `영상으로 돌아가기` and `닫기` (Escape is Close). Focus moves to the close
  control when the reader opens, and back to the element that opened it when
  it closes without a replacement.

## Layout

The reader is a side panel of the video area when the window is at least
768 px wide and at least as wide as tall (`(min-width: 768px) and
(min-aspect-ratio: 1/1)`), and an expandable bottom sheet otherwise. The sheet
has a 44 px handle with `aria-expanded`, keeps `env(safe-area-inset-bottom)`
padding, caps at 85 dvh (34 dvh collapsed), and its body scrolls independently
of the header and footer. The panel covers the right side of the video area
with the same independence. Every primary control is at least 44 px, focus is
visible, and the palette and type scale are the application's
(`DESIGN.md`) — no separate theme.

## Watch screen

`src/ui/Overlay.svelte` hosts the reader for both the app's direct-media
player and its existing YouTube embed:

- Direct media: `begin()` captures the `<video>`, `pause()` records
  `!paused`, and `alive()` requires the same connected element and no ad
  (a player duration that differs from P8's lecture length by more than 1 s).
- YouTube embed: `begin()` captures the embed adapter; `pause()`/`play()` post
  `pauseVideo`/`playVideo` to the nocookie iframe, `playing()` reads the
  embed's reported player state, and an embed that is no longer connected is
  not alive.
- The `설명` and `기록` controls sit on the video overlay (accessible names
  `자막 설명` and `설명 기록`). When the video image is narrower than 480 CSS
  px, the job status panel moves below the frame so the controls stay on one
  row and the subtitle keeps its automatic-size bottom clearance. This is the
  same rule the phone layout already used; the video image's width is the
  criterion.

## Windows companion

On Windows the site page runs in the `site` window's webview and is not
trusted with explanation access. The app adds a second, app-owned child
webview over that window (`src-tauri/src/app.rs`, `COMPANION`), loading the
bundled `companion.html` with a transparent background. The site window
keeps its injected overlay and the app's ordinary subtitles when the
companion cannot initialize.

The site overlay receives only the two narrow commands:

- P27 `player_report` (`src-tauri/src/companion.rs`): the page reports
  the active video's geometry, the cue identity (`cue_seq`, digest), the
  player id, navigation generation, playing/ad state, viewport, device pixel
  ratio and font size, and an optional action (`open_select`, `open_history`,
  `retire`). The command reads the invoking webview's own address and refuses
  a report whose `page_url` resolves to a different video, so a page cannot
  borrow another video's subtitles. The one accepted pair with different keys
  is a lecture page forwarding the player in its YouTube frame (the page's own
  key is not YouTube, the player's is), and only while that page holds a
  **confirmation**: the person answered, in an app-owned native dialog that a
  page can neither show nor click, that this page may show this video's
  companion. The dialog names the invoking page's host and the stored video's
  title, and the app asks it only for the one cross-page pair, only from the
  site webview's own address, and only while the pair is not already
  confirmed. Two actions ask: `create_job`, and the reader's own opener actions
  (`open_select`, `open_history`) for a video the library already stores — the
  second is how a saved embedded video reopens its reader and history after a
  restart with no new translation. Lifecycle reports and `retire` never ask.
  Yes records the pair (webview address, video key); No records nothing and
  leaves the page's own overlay subtitles in place. Asking the app for a job —
  even the free reuse of a stored ready video — is not the answer and grants
  nothing. A stored video nobody confirmed — whatever YouTube URL it names —
  has no grant and is refused with 403, as is a YouTube page naming a
  different video. The grant belongs to the site webview's current document:
  a new document — reload, link, redirect or history navigation — revokes it
  before any of the new document's scripts run (the page-load `Started` event,
  WebView2 ContentLoading), while a same-document navigation (fragment,
  pushState) keeps it. So a reloaded or reopened page asks again (direct
  YouTube pages need none). A pending answer is bound to the document that
  asked: the app reads that document's generation before showing the dialog
  and records the pair only while the generation is still current, so an
  answer that arrives after its document was reloaded or navigated away grants
  nothing. A report whose document was replaced while it was being resolved is
  refused with 403 instead of opening the reader or showing its cue on the
  replacement document's companion. P27 reads the invoking webview's address
  and its document generation before it dispatches the worker, so a report that
  waits behind validation or the library still carries the document that sent
  it; a caller-bound report without a document is refused. That generation
  travels with every companion mutation — the band/reader payload, the hide
  and the retire — and the app re-reads it at the companion slot, after any
  wait for that slot, discarding a mutation whose document was replaced in the
  meantime; the stale report gets the same 403. Companion ownership includes
  the account generation the report was accepted under: `invalidate_account`
  drops the cached report and hides the companion before any page hears of the
  change, and every pending mutation re-reads the account at the slot, so a
  report that waited through a sign-out neither delivers nor reopens the
  retired account's reader. It also includes the player session — the mounted
  overlay's id and its navigation counter — because a page can replace its
  `<video>` element without a navigation: the replacement overlay has a new
  id under the same document and account, and the old overlay's delayed
  retirement is sent as it is destroyed. The slot records the player that last
  reported into it, and a hide or retire whose player id differs from that
  session is discarded, so the replacement's reader (with its draft and
  pending Return) stays; a mutation with no player is the app's own
  navigation, which retires regardless. A same-player navigation does not
  detach a mutation: it invalidates the pending resume, not the reader. A
  player session the page retires is closed for good: the slot remembers the
  players that retired, and any later mutation from them — a report, hide or
  retire — is discarded. A retirement is recorded even when it arrives after
  another reporter owns the slot and therefore may not clear the displayed
  reader: recording the retirement and clearing the slot are separate, so the
  removed player's held report or opener cannot return after the replacement
  reader closes. A player that merely loses the slot to another
  reporter is not closed: a lecture page's own overlay and an embedded
  player's forwarded reports alternate under the same document, and both stay
  live. While the reader is open, an ordinary report from a different player
  may not take the slot either, even one the slot has never seen: a delayed
  report from the player the page replaced would deliver a player change, and
  the companion would dismiss the replacement's reader with its draft and
  pending Return. The same holds while a right-drag press is in progress: the
  press claims the slot on the companion's own P28 channel before the pointer
  moves, because the companion opens its reader locally before the app sees
  the panel update, and a delayed report delivered in that interval would
  move the frozen cue under the pointer or dismiss the just-opened reader.
  The claim names the player the gesture or reader belongs to; a report
  already in flight can still reach the slot first, so the claim restores
  that player's whole report — its cue, geometry and ownership — as the
  slot's current one, and the companion ignores the stale payload. Its cue,
  reader, placement and pending Return keep belonging to the player the
  person pressed on. Claim updates carry the companion page instance and its
  sequence: the app ignores an older update (a release held behind a newer
  press, a band update behind the reader opening) and an update from a page
  it replaced, and a claim for a retired player or one whose report is no
  longer current changes nothing. A new player takes the slot while the
  reader is closed and no gesture claims it (or when no report is saved), so
  the rule protects the open reader and the gesture without locking the
  companion to a player the page has left. A reloaded companion is a new
  document: its page-load `Started` advances the companion document
  generation, and the slot drops the departed page's claim and panel when it
  next observes that generation, letting the replacement page's first update
  adopt its own page instance and sequence; a delayed `mode` or `pause`/`play`
  dispatched by the departed document carries the old generation and is
  discarded. The page-load callback runs on the UI thread while a reporting
  worker may hold the slot and wait there for a window query, so it changes
  only an atomic generation and never waits for the slot; the handoff happens
  on the worker side. A command's ownership — the account, the companion
  document and the player's advertisement-transition generation with its
  library entry — is read when its message arrives on that same UI thread,
  from the binding the slot records when it accepts the player's report, so a
  message that waits behind a reload or a transition cannot adopt the state
  that replaced it. When
  the companion page signals ready, the saved report's document, account and
  library-entry generation are re-read after placement, before the replay is
  sent, so a replacement during the placement gets neither the previous cue
  nor its opener. `create_job` reads its generation at the command's entry,
  before its backend work, so a reload during the job lookup or the dialog
  earns no pair. A finished page load
  retires only the companion an earlier document left: the reader the finished
  document opened during its own load is that document's and stays, and a
  cleanup worker whose document has since been replaced does nothing (the
  slot records the document that last reported into it). The command requires
  the account ticket before anything changes, retire included, resolves the
  served text from the backend (it never accepts transcript text), and cannot
  create or read an explanation, spend, or read a credential. The reply
  carries the resolved cue, whether the band or panel is wanted, and whether
  the app will draw the subtitles itself. A report with no served cue (an ad,
  a pause between cues, a replaced subtitle version) still carries the
  player's identity, navigation, playing/ad state and the page's
  `was_playing` acknowledgement, so the companion can invalidate a pending
  resume instead of holding the state from before the gap. A video whose job
  does not exist yet, or whose library entry was deleted (410), is reported
  the same way without a cue; the command hides the companion for that report
  instead of the page retiring its reporter, so later subtitles report again.
  A deletion also evaluates `vto-video-deleted` into every webview; the
  companion closes its band, reader and reading session (dropping the pending
  resume) only for the video key it was showing. The app keeps a deletion
  generation per library entry: a report reads it at its entry, before the
  library lookups, and `invalidate_video` advances it when the entry is
  removed. A report that resolved its cue or opener before the deletion is
  therefore refused with 410 `video_deleted` — before delivery and again after
  any wait for the companion slot — and restores nothing; a report read after
  the deletion carries the new generation and is served, so a re-made video
  reports again. `invalidate_video` also drops the cached report when it was
  that entry's and hides the companion, so a ready replay after the deletion
  has nothing to restore.
- P28 `companion_action` (`ready`, `mode`, `pause`, `play`): the app-owned
  companion's own lifecycle. `mode` names the companion page instance that
  sent it and that page's sequence, whether a right-drag press is in progress,
  whether the reader covers the video, and the player that gesture or reader
  belongs to; the app applies only a newer update from the page it is
  listening to, so a held release cannot clear a newer press and a held band
  update cannot shrink the open reader. The app refuses another player's
  ordinary report while that claim is active, and restores the claiming
  player's whole accepted report — cue, geometry and ownership — if a
  delayed report already in flight took the slot before the claim landed (the
  companion ignores such a payload, so its frozen cue, reader and pending
  Return are unchanged). A claim whose report is no longer current for the
  document, account or library entry, or whose player retired, changes
  nothing. The claim is cleared by releasing the gesture or closing the
  reader. `pause`/`play` carry the player id, navigation, account generation,
  companion document, the player's reading session and the library entry that
  were current when the command was invoked, plus the player's
  advertisement-transition generation, which advances whenever an accepted
  report shows an advertisement starting or ending. The companion counts a new
  reading session for each press on a player and names the same one in the
  press pause, its claim and the Return play; a pause may arrive before its
  claim and starts the session it names, and a play closes the session it
  names. The pause and play also name the companion page instance that issued
  them, because a reloaded page restarts its reading counter while the site
  player and its reports survive. The page's acknowledgement of a pause
  carries the reading number and page the pause named with the playback state
  from just before it; the companion applies that state to a session only
  when both match, so neither a delayed report from an earlier session nor a
  departed document's report that reuses the current number can make the
  later session's Return resume an already-paused player. The app forwards a
  pause/play to the site overlay as `__vtoPlayback` in every frame only while
  that player's own accepted reading session is still current: the same
  navigation, no advertisement showing, no advertisement transition since the
  capture, the same library entry whose deletion generation is unchanged, the
  player's newest reading session, the session's document and account
  unchanged, and the player not retired — so a Return held behind a sign-out,
  a navigation, a companion reload, an advertisement that started or ended, a
  later press on the same player, the entry's deletion or a retirement is
  discarded instead of starting playback. Gate, acceptance record and
  delivery to the site page are one per-playback turn, so two workers that
  pass the gate as a pause and its Return cannot submit their scripts in the
  reverse order. Because an accepted Return closes its reading session, a
  pause held behind that Return is refused as well: it may not stop the
  playback the Return started, while the next press numbers and starts the
  next session.
  The slot's current reporter is not
  part of that rule: a delayed report of another player may take the slot
  while the press claim for the captured player is on its way, and the claim
  restores that player; the press's own pause must still be delivered. The companion's
  capability (`capabilities/companion.json`) holds P28, `get_google_account`,
  `get_subtitles` (P8), the reader's P23-P26 commands, and `open_preferences`,
  which only asks the app's screens window for its settings screen; nothing
  in it reads or changes the key, settings or another page. The site
  overlay's capability adds P27 but no explanation, history or credential
  command; the page cannot spend or read a conversation because P23-P26 are
  not in it.

The child webview is attached to the `site` window and follows its client
area. That window holds two webviews, so Tauri no longer reports it as a
`WebviewWindow`; the app addresses the page's webview by its `site` label
(`get_webview`) for navigation, focus, clearing data, foreground notices and
P28 delivery, and the window itself separately (`get_window`) to show and
focus it. Reopening a video after the site window was closed during a job
brings the window back, not only its child page. The overlay reports the
subtitle band in CSS pixels with the device pixel ratio and zoom already
applied; a band reported by a frame has its viewport moved into the window's
coordinates with it, and that origin is carried through P27's payload and the
app's placement, so a visible subtitle is not clamped away against the frame's
origin. The app converts logical window coordinates, clamps the band inside
the viewport, and sizes the webview to the band while selecting and to
the whole window while the reader is expanded; with no served cue the band
webview is hidden rather than left transparent over the page's controls.
The companion draws the selected line in the band (so the page's own caption
stays hidden there) and the same shared reader in panel mode. The captured
account generation, video key and digest, player identity, navigation
generation, reading-session number and prior playback state belong to the
reading session; a late reply from another generation is ignored, and the
backend remains the owner of durable conversations. Returning to video
resumes only the same player captured by the selection; Close, Escape, a
navigation, a replaced player, an account change, an advertisement transition
— even one that ends before Return —, a later selection on the same player,
a Return already delivered for that selection, or the library entry's deletion
leaves it paused. The site page cannot submit a selection, read history,
spend, or read a key.

The page-load, navigation, window-resize, DPI and fullscreen handling is in
`app.rs`; the acceptance evidence under `docs/evidence/subtitle-explainer-reader/`
lists the native states actually observed.

## What the Android task provides

Android mounts these same two Svelte components and implements the same
`ExplainerHost` against its own player and service client. It does not
re-create the reader, the histories, the follow-up rules, the costs or the
visual rendering. It must supply:

- the account-scoped `request` and the P8 video key/digest of the subtitles
  it displays;
- a `PlayerSession` that pauses and resumes only the player the selection was
  made on, and reports it not alive after an ad, a replacement, navigation or
  an account change;
- the expanded/closed layout call, with 44 px controls, visible focus and the
  bottom-sheet arrangement in portrait;
- `openSettings()` on its own window's settings screen, without unloading the
  reader.

The Android layout can use the whole window for the sheet; the desktop
companion's band mode is Windows-specific and not part of the shared
interface.
