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
- `stream(method, path, body, onEvent)` — optional streamed transport for P23
  create and P25 turns (`api.ts` uses a Tauri Channel in the app and SSE on
  `vto-web`). Without it the reader waits for the ordinary JSON reply.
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
- Streaming answers. While a turn streams, the reader shows the arriving prose
  as it arrives (`prose_delta`), an inline loading line at each diagram slot
  (`diagram_loading`) until its block is ready (`block_ready`) or the slot is
  dropped (`slot_skipped`), and keeps earlier turns on screen during a
  live-streamed follow-up under its question. Events belonging to a retired,
  closed, replaced or re-selected reader are dropped without touching state.
  The final stored conversation replaces the live draft; a failure clears it
  and shows the failure as below.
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

Watch owns one reader. The workbench placement supersedes the generic panel
and sheet placement above. At widths of 768 CSS pixels and up, the summary,
explanation and history tabs share the right rail. Below that breakpoint the
same content opens in a collapsible drawer below the video, with its control
at the top right. A selection opens the explanation tab directly. There is
no second set of explanation controls in the player.

Stage connects Watch to the current Overlay host. Browser playback uses the
local player session. Native playback takes the current cue and clock from
the site via Rust. The script dock follows the reported position and sends a
cue's start time back to that player. Fullscreen hides the subtitle cost.
The hosted player keeps video detection available for untranslated entries.

Select mode shows the frozen cue and its word buttons. Keyboard focus and
Shift with the arrow keys extend a phrase on the buttons themselves. The
selection uses half-open UTF-16 offsets into the original Korean text,
including spaces between tokens. Return resumes only the same valid session
that was playing at press time. Close and Escape retire it without resuming.

## Native playback and trust

The first YouTube open still goes through the account gate. On sign-in or
skip the conditional store update replaces only the matching pending URL.
A successful update refreshes Watch through the library event and P9. A
later open wins over a late completion. Stage loads the validated video ID
in the YouTube embed with the existing session, or the privacy-enhanced
embed without one. Windows submits Page.navigate through WebView2 with an
HTTPS referrer and logs completion errors asynchronously. Android supplies
the Referer to loadUrl. Restriction 101, 150 or 153 replaces the top-level
embed with a marked watch page whose CSS isolates the player. That page
does not retry the embed. Other sites retain their own navigation.

The site has only create_job, get_job, get_subtitles and player_report.
P27 is untrusted. Rust resolves the saved video and served subtitle digest
and fills in the cue from storage. Optional position and duration are integer
milliseconds in the range 0 through 2147483647. A report binds the account,
site document, main document, stage URL, saved entry generation, player,
navigation and session. Watch receives accepted reports on both platforms.
An inactive report retires the matching player. Replacement, deletion,
account changes and ad transitions invalidate stale playback and selection.

P28 checks the calling WebView label before dispatch. Main and companion
have independent document generations, page identities and mode sequences.

| Caller | Actions |
| --- | --- |
| main | mode with panel and pressed false, pause, play, seek |
| companion | ready, mode with panel false, pause, play, select |
| site | none |

The transparent Windows child has only allow-companion-action. Rust clips
it to the subtitle rectangle and tells it when the reader is open. A right
press freezes the served cue and pauses the player. Rust checks the video
key, digest and cue sequence against the frozen report and rejects empty,
out-of-bounds or split-surrogate ranges. On release it transfers the reading
session to main, exits fullscreen if needed and delivers the captured cue,
bounds, player, navigation, reading number, originating page and previous
playing state. Watch uses the captured digest even if the subtitle version
changed during the drag. Only Watch can request an explanation.

The reading counter advances across both callers. A handoff reuses the
band's pause. Playback actions run in order and recheck ownership before
dispatch through __vtoPlayback. Seek is limited to the reported duration
and invalidates a pending Return. Android draws subtitles on the site.
A double tap sends open_select to Watch through P27. It opens the picker
without creating an explanation or launching a floating WebView.
