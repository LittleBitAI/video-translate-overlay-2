# Library, Settings and Watch layout

## Review repair on 4bee0fc391df2e82f5d486ae42ada72b073dc13f

[Measurements](measurements.json) contains two independent runs. Each has its
own temporary profile, executable hashes, build identities, expected and observed
HTTP results, assertions and capture hashes. The images are under [browser](browser)
and [windows](windows). [Focused output](offline.log) records the build and UI checks.
The native run also used a local copy of the collector with the playback and
child position assertions included in this evidence commit.

The Rust HTTP server ran with stand-ins and a loopback media fixture. Both runs
checked 32 requests including a missing summary, generation and reuse, playlist
membership, ten recommendations and rejection after an account change. These
checks cover the local service and saved results. They do not exercise paid
generation, external streaming or account login.

Chromium checked 1024×760, 1280×720, 1920×1080 and 384×854. Each size covers
the library grid or accordion, selected playlist recommendations, editing,
adding, settings and a loaded lecture with the saved summary. After scrolling
to the end on the phone, both screens left 16 px above the tabs with either
0 or 24 px of simulated bottom safe area. The tab bar measured 56 and 80 px.
The application shell reserves 72 px and the body supplies the safe area once.

Win32 resized the actual window to 1024×760 and 1280×720 client sizes,
maximized it on a 1920×1080 display (1920×1017 client), then restored it to
1024×760. WebView2 loaded the packaged assets. The main view and the child
player have separate captures. The subtitle grid belongs to the browser view
when playing inline. The Windows child played a local 640×360 clip for about
0.46 seconds in each sample and matched the intended rectangle within 2 px.
All measured screens had zero horizontal overflow and sampled controls were
at least 44 px. Desktop grid gaps, right insets and settings heading offsets
were 16 px.

The short Cargo target directory avoids the previous MSBuild path limit.
The native build used the installed Python clang library. Commands for a
clean checkout with dependencies installed follow.

```powershell
npm run build
cargo build --locked -p video-translate-overlay --bin vto-web --jobs 2
$env:LIBCLANG_PATH="$env:LOCALAPPDATA/Programs/Python/Python310/Lib/site-packages/clang/native"
$env:CARGO_TARGET_DIR="C:/vto35"
$env:CARGO_PROFILE_DEV_DEBUG="0"
cargo build --locked -p video-translate-overlay --features app --bin video-translate-overlay --jobs 2
node scripts/verification/frontend-layout.mjs
node scripts/verification/frontend-layout.mjs C:/vto35/debug/video-translate-overlay.exe
```

## Historical comparison before review repair

The original after captures include the duplicate phone padding. The old
desktop captures only show simulated viewports in an earlier host.

The 48 PNGs cover three screens, four CSS viewport sizes, two hosts and two revisions.
[Measurements](baseline.json) pair each capture with its geometry. Each box records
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
