# Apple verification evidence

No new approved release has been published. The publisher has no local Mac,
no iPhone and no paid Apple Developer membership. These results establish
specific development checks, not Apple feature parity or physical iPhone
installability. See the [acceptance procedure](../../design/apple-distribution.md).

## Native Mac startup

[Run 47462630337](https://github.com/LittleBitAI/video-translate-overlay-2/actions/runs/47462630337)
at source `fe61aae` built and launched the actual debug app on both architectures.
The native Keychain test passed on both. The process survived the startup check,
and both downloaded screenshots were visually inspected: the video, library and
settings navigation and URL-entry screen rendered successfully.

| Host | Screenshot | Result |
| --- | --- | --- |
| macOS 15.8.2, ARM64 | [Apple Silicon](macos-arm64-startup.png) | Startup and rendering passed |
| macOS 15.7.9, x86_64 | [Intel](macos-x64-startup.png) | Startup and rendering passed |

Both startup logs report `Google identity verification unavailable`. Account
sign-in and LAN sync still need Apple bindings. Real video playback,
transcription/translation, remote-site overlays, update installation and data
retention were not exercised by these startup checks. CI-created app bundles
are debug artifacts without release-installation evidence.

## Regression checks

The complete existing repository gate passed at source `fe61aae` in
[run 47462630265](https://github.com/LittleBitAI/video-translate-overlay-2/actions/runs/47462630265).
This includes dependency installation, backend contracts/Rust tests, overlay
tests, screen tests and the frontend build. Later changes need their own
applicable checks; this result does not certify arbitrary later revisions.

Local Windows checks on 2026-12-05 passed the two repaired overlay files in
Chromium (37 tests) and WebKit (37 tests), plus the screen suite in Windows
WebKit (203 tests). Windows WebKit is not Mac Safari or iOS WKWebView.

The actual Mac WebKit
[run 47463291943](https://github.com/LittleBitAI/video-translate-overlay-2/actions/runs/47463291943)
at `d15e002` passed all 82 overlay tests and 200 of 203 screen tests. It caught
the native select's 23-pixel height and a test that expected a fleeting loading
message after retrying a rejected visual. The retry test now observes a second actual worker and the
final fallback. The first appearance adjustment was insufficient on Mac; the
select now disables the fixed native appearance and retains its semantic
select behavior with an app-drawn chevron. A separate asynchronous history
test now allows the same ten-second visual initialization wait as the other
visual tests. The affected 22 library/history tests passed in Windows WebKit;
Mac confirmation passed at source `d9b5290` in
[run 47465131553](https://github.com/LittleBitAI/video-translate-overlay-2/actions/runs/47465131553):
all 82 overlay and 203 screen tests passed on macOS WebKit.

## iPhone boundary

The first simulator build exposed Android CMake configuration leaking into
Xcode. The target dispatcher now selects the Apple SDK. A later compile exposed
desktop webview visibility/geometry calls unavailable on iOS; they are now
restricted to their applicable platform. At source `595e32f`, the simulator
build, installation, launch, process check and screenshot steps passed in
[run 47464605544](https://github.com/LittleBitAI/video-translate-overlay-2/actions/runs/47464605544).
Screenshot inspection and the physical-target candidate remain pending at this
point. No simulator result establishes real-device performance, background
reliability or signing/installability.

TestFlight/App Store delivery requires Apple membership. A self-signed sideload
candidate would be a separate experimental installation channel, with weekly
renewal for free Apple IDs and an outstanding physical-device test.
