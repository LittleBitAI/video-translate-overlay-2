# Library, Settings and Watch layout

## Workbench repair on ac957dd14adb022d72c838393ce8639e0be7d197

[Measurements](measurements.json) records the tested source revision, binaries,
screens, environments, isolated profiles, requests and expected and observed
values. Run `python docs/evidence/frontend-layout/check.py -v` at the evidence
commit to check the source diff, captures, offline output and registered flows.
The evidence commit adds only material in this directory. The review report
gives a separate run on the evidence commit itself.

[Chromium](browser) checked 43 screens and [Windows WebView2](windows)
checked 57 plus four child views. Both used 32 local requests with stand-ins
and independent profiles. The checks cover summary reuse, playlist membership,
ten recommendations and refusal after an account switch. No live translation,
external video or Google sign-in was exercised. Both hosts measured zero
horizontal overflow and a minimum sampled control height of 44 CSS pixels.

Compare the [wrapped toolbar](browser/800x760-library.png) with the
[scrolled rail](browser/800x760-grade.png). The header follows the toolbar
height and remains attached to the playlist list. The menu edge allows less
than one pixel of rounding at the document end. Other views include the
[single card](browser/1280x720-single.png), [grid](browser/1920x1080-library.png),
[editor](browser/1280x720-edit.png), [add panel](browser/1280x720-add.png)
and [Settings](browser/1920x1080-settings.png).

Windows used actual client sizes 1024×760, 1280×720, maximized 1920×1017
and restored 1024×760. WebView2 also emulated 1920×1080, 800×760 and
384×854. Chromium used those three sizes plus 1024×760 and 1280×720.
The native app can show an update notice above the page. Compare
[phone Settings](browser/384x854-settings.png) with the
[native phone viewport](windows/emulated-384x854-settings.png).
Phone sizes are CSS viewports. No handset was used.

[Offline output](offline.log) includes the seven suites and production build.
The [browser scenario](library-browser/result.json) and
[Windows scenario](library-windows/result.json) each passed six observations.
The Windows driver used a disposable desktop and verified the rebuilt executable
against the hash recorded in the Windows layout run. Two earlier attempts on
9a7e030 timed out waiting for the first subtitle. The scenario now pauses at
one second and checks the seek before reading the saved cue.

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
