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
SHA-256 from `903c530`. The browser, API and Windows checks were repeated
after the library test began waiting for the playlist highlight transition.
The application source is unchanged since `be4c162`. The local collector used a fresh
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

## Review round 1

An interval or reader action could report the next cue with the previous
cue's box. Before the repair, the interval test measured a 34.875 px box
where the next render needed 61.75 px. The ten cases in
`tests/overlay/reporter.test.ts` advance the clock between renders and compare
the first report with the next render, including gaps and advertisements.

The [browser and API receipt](browser-api.json) records a separate Windows
run with Chromium and the built Watch screen. The collector started
`target/debug/vto-web.exe --stand-ins` with a fresh data directory seeded
by `scripts/verification/seed.py`. The isolated fixture used a loopback
video URL, a 260-second black MP4 and copies of cues 50 and 51. The local
server reported its own process ID and build revision at `/build`. Both
matched the launched process and checkout. The page's build metadata
also matched that revision.

Before and after playback, the collector requested the job by page URL
and subtitles by video key over HTTP. Both job responses were ready and
both subtitle responses matched the saved Korean text, sequence numbers
and times. The SHA-256 of the JSON response also matched the response
received by Watch when the collector filled in the address and clicked
Open. It played and paused the video, resized the browser and sought to
237 and 240 seconds at each size.

| Watch viewport | 3:57 | 4:00 | Text area, scroll and client size |
| --- | --- | --- | --- |
| 1024×760 | [50](1024-50.png) | [51](1024-51.png) | 555×65 |
| 1280×720 | [50](1280-50.png) | [51](1280-51.png) | 787×85 |
| 1920×1080 | [50](1920-50.png) | [51](1920-51.png) | 1222×121 |
| 384×854 | [50](384-50.png) | [51](384-51.png) | 362×43 |

The browser rectangles list left, top, right and bottom in CSS pixels.
Each glyph range fit inside its box, and each box fit inside the visible
video with at least 48 px or 10% of the image height below it, whichever
was larger. The phone check used a browser viewport.

Run `node docs/evidence/subtitle-clipping/check.mjs` from the repository
root to check the measurements, API replies and revision binding. The check
allows only this evidence directory and wiki metadata to differ from the
measured commit. The Windows captures were repeated after the timing fix
and produced byte-identical PNGs. The earlier clipped example is retained
for comparison.
