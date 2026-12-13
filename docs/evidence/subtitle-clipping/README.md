# Korean subtitle clipping on Windows

At 3:57 in `jNPmSjrxGtY`, SQLite cue 50 (234080–238460 ms) ends in
“맞먹습니다.” The read-only query also returned the longer cue 51
(239160–244560 ms). Both appear in the browser tests in `tests/subtitle-lines.ts`.

At `043c9a4`, after matching the text styles, Windows still reserved a
15 px scrollbar gutter. The 1248×62 child had only 1233 px for the band.
The text wrapped and extended 46.77 px below the child even though the
paragraph's scroll and client heights agreed. Compare [the clipped band](with-gutter.png)
with [the same cue after removing the gutter](restored.png).

The [measurements](result.json) record the build revision and executable
SHA-256 from the run at `5a1b81f`. The local collector used a fresh
`WIKI_NATIVE_PROFILE` and WebView2 data directory, a loopback 260-second black
MP4, and copies of the saved cues with their original times. It opened the
site through Tauri, sought and played the video muted at 0.125×, then captured
the companion WebView2 surface over CDP after the site handed off rendering.
No translation was requested.

| Window | Companion capture |
| --- | --- |
| 1024×760 | [two lines](restored-1024.png) |
| 1280×720 | [two lines](restored-1280.png) |
| 1280×800 | [one line](restored.png), [two lines](wrapped.png) |
| Maximized, 1920×1017 client area | [two lines](maximized.png) |
| Fullscreen, 1920×1080 | [playing](fullscreen.png), [right button held](drag.png) |

Each site's subtitle box stayed inside the visible image above the controls.
Both surfaces passed the scroll versus client size checks. The four values
in `edges` are the left, top, right and bottom distances from the DOM text
range to the child viewport in CSS pixels. All are positive. The fullscreen
captures look identical. During the drag the player paused and the DOM range
covered offsets 0–52, including the first and last glyphs. The collector
cancelled the drag with Escape before releasing the button.

The Chromium tests cover the full 1920×1080 viewport and 384×854 phone
viewport as well as the two restored sizes. Run them with
`npx vitest run -c vitest.ui.config.ts tests/ui/companion.test.ts tests/ui/subtitles.test.svelte.ts`.
