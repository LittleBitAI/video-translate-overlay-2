# Library, Settings and Watch layout

The 48 PNGs cover three screens, four CSS viewport sizes, two hosts and two revisions.
[Measurements](measurements.json) pair each capture with its geometry. Each box records
x, y, width, height, computed padding and gap. Control samples also start with the
first ten characters of the label. Overflow is excess document width in pixels.
The baseline measured against the window width and the new run against client
width, excluding the scrollbar. A reserved 15 px scrollbar reduces desktop content width.

| Viewport | Library before, first card width | Library after, columns × card width | Gap | Settings heading x, before → after |
| --- | ---: | ---: | ---: | ---: |
| 1024×760 | 681 | 3 × 221.66 | 16 | 26 → 16 |
| 1280×720 | 937 | 4 × 226.25 | 16 | 26 → 16 |
| 1920×1080 | 980 | 7 × 213.84 | 16 | 26 → 16 |
| 384×854 | 352 browser, 337 desktop | 1 × 352 browser, 337 desktop | 8 | 16 → 16 |

Both hosts aligned the desktop rail and first card at y=129. The grid began at
x=296 after the 16 px inset, 256 px rail and 24 px gap. At 1920 the grid used
1593 px. The Settings grid gap was 24 px and the two first-row actions ended at
y=413. Update and privacy controls measured 44 px high. All 24 after views
had zero horizontal overflow. The desktop Watch frame started at x=16.

## Method and limits

Playwright drove Chromium against vto-web with stand-ins and the Tauri debug
app through WebView2 CDP. Each run used a fresh local profile, one Systems
playlist and 14 example.org links. Each viewport exercised navigation, Library
edit and return, and opening and cancelling YouTube logout. The phone view
opened the first accordion row. The Watch capture shows the empty stage.
Sizes are content viewports set with Playwright, including the maximized-size
and phone cases. They do not measure OS window chrome or a physical handset.

The browser baseline used 04e9771. The existing native host reported ff5957b
and had the same src/ui tree. The after runs used the Vite output from this
change. MSBuild FileTracker failed to create long paths while building the
Whisper Vulkan helper, so the desktop run loaded the built HTML, CSS and
modules into the existing app's main WebView2 document through Playwright.
The shared module was inlined as a data URL. Native IPC remained active and
seeded the library. This checks the rendered frontend and native interactions,
without verifying a newly packaged executable.
