# Apple verification evidence

The published [0.1.10 release](https://github.com/LittleBitAI/video-translate-overlay-2/releases/tag/v0.1.10) uses source
`b3a9dc7f60ce47cd7d5874a5ec9567ba82583aad`. The publisher has no local Mac,
no iPhone and no paid Apple Developer membership. The selected Apple channel
is experimental manual installation: ad-hoc signed Mac DMGs and an unsigned
iPhone IPA that recipients must sign themselves. These checks do not establish
Apple feature parity or physical iPhone installation. See the
[distribution contract](../../design/apple-distribution.md).

It was published on 2026-12-05 as a normal release, with five installation
files, `SHA256SUMS.txt` and `verification.json`. The tag resolves to the exact
source above. The [retained verification attachment](verification.json) lists
the file sizes, hashes, checks and limitations.

## Native Mac installers

[Native run 47468525171](https://github.com/LittleBitAI/video-translate-overlay-2/actions/runs/47468525171)
built the final source on native Apple Silicon and Intel hosted Macs; all three
jobs passed.
The workflow runs a native Keychain roundtrip, builds release app/DMG bundles,
verifies the DMG, mounts it read-only, copies the app out, and checks its ad-hoc
signature with `codesign --verify --deep --strict`. It launches that installed
copy, checks process survival after 15 seconds and captures the screen.

| Host | Evidence | Result |
| --- | --- | --- |
| macOS 15.8.2, ARM64 | [Screenshot](macos-arm64-startup.png), [reports](macos-arm64/) | Installer checks and startup passed; screenshot visually inspected |
| macOS 15.7.9, x86_64 | [Screenshot](macos-x64-startup.png), [reports](macos-x64/) | Installer checks and startup passed; screenshot visually inspected |

Both inspected Mac screens render the Korean video, library and
settings navigation, URL entry and video placeholder. These checks exercise
the DMG contents, but do not simulate a quarantined browser download or a
user's Gatekeeper approval. There is no Developer ID certificate or Apple
notarization. First launch requires per-app approval in Privacy & Security.

The speech library uses a portable CPU baseline. The retained CMake report
must contain all five `OFF` values: `GGML_NATIVE`, `GGML_AVX2`, `GGML_FMA`,
`GGML_F16C` and `GGML_BMI2`. Mac GPU acceleration is not enabled.

## iPhone simulator and device package

The same native run built a debug simulator app, installed it on an available
iPhone simulator, launched `dev.vto.overlay`, checked the running process and
captured the [screen](ios-startup.png). Visual inspection confirmed the address
entry, video placeholder, Korean bottom navigation and screen insets rendered.
Retained [launch and process reports](ios/) identify the successful startup.

The separate release IPA was built for a physical-device target. Xcode's
`lipo` check found only `arm64`; `vtool` reported platform `IOS`, minimum OS
`15.0`, SDK `18.5`. Local ZIP/plist/Mach-O inspection independently confirmed
`dev.vto.overlay`, version `0.1.10`, `iPhoneOS`, ARM64 and no embedded provisioning
profile. The IPA is intentionally unsigned; it cannot be installed by tapping
a GitHub download link. It needs recipient signing, for example with
[Sideloadly](https://sideloadly.io/) or [AltStore Classic](https://altstore.io/).
[Apple's free-account limits](https://developer.apple.com/help/account/basics/about-your-developer-account)
include seven-day provisioning. No publisher Apple credentials are required
or collected. There is no TestFlight or App Store listing.

## Regression checks

The complete repository gate passed on the final source in
[run 47468408170](https://github.com/LittleBitAI/video-translate-overlay-2/actions/runs/47468408170).
It includes dependency installation, backend contracts/Rust tests, overlay
tests, screen tests and the frontend build.

Actual macOS WebKit passed all 82 overlay tests and 203 screen tests in
[run 47466601957](https://github.com/LittleBitAI/video-translate-overlay-2/actions/runs/47466601957)
at `d9dd961`, whose frontend matches the final source. Earlier Mac checks exposed
a native select height mismatch and asynchronous test assumptions; the repaired
UI keeps semantic native selection and a 44-pixel control. This browser suite
does not substitute for native WKWebView or physical-device testing.

Windows and Android were packaged together from a clean checkout of the final
source. The Android report confirms `dev.vto.overlay`, version `0.1.10`, version
code `1010`, ARM64 and the unchanged certificate SHA-256
`fa6da2233c2062b48baf20b3562eacacce774da80f2e4bb3d20ec3a6a527ec28`.
The Windows installer product version was checked by the packaging script.

## Anonymous public downloads

A fresh unauthenticated Python HTTP opener fetched the public release metadata
and downloaded all seven assets after publication, following GitHub's file
redirects. All asset states were `uploaded`, sizes matched, and downloaded
SHA-256 values matched the local candidate. The release is neither a draft nor
a prerelease. See [download results](public-downloads.json) and the consolidated
[SHA-256 list](SHA256SUMS.txt). This verifies delivery, not native installation
or update retention. The original clean-checkout package manifest remains in
the local release artifacts; documentation updates after publication do not
change the tagged source or shipped binaries.

## Unverified behavior and unavailable features

- Real iPhone signing, installation, upgrades/data retention, inference speed,
  thermal/memory behavior, audio/playback and background reliability were not
  tested. A simulator result does not establish any of these properties.
- Native Apple video download, transcription, translation, subtitle timing,
  summaries, explanations, persistence across restarts and full user journeys
  were not exercised by the startup checks. The Keychain test is independent
  of the settings UI. No production API key or paid Gemini call was supplied
  to hosted CI.
- Google account sign-in and LAN synchronization are unavailable on Apple.
  The separate external-site subtitle explanation window is Windows-only.
  iPhone processing requires the foreground; Android service behavior is not
  promised on iPhone.
- Native upgrade/data-retention checks were not repeated on this release.
  Automatic approval review blocked local Android test-emulator creation and
  execution with `blocked by policy`; no emulator was started as a workaround.
