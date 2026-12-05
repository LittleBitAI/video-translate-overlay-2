# Apple distribution and verification

The next release must contain installable, verified Apple builds before it
announces macOS or iPhone support. A successful cross-compile, a simulator
screenshot, and an unsigned IPA do not establish that contract. The publisher
has Windows hardware and no local Mac or iPhone.

## Distribution channels

| Platform | Delivery | Required release evidence |
| --- | --- | --- |
| Windows and Android | Existing GitHub installer and APK | Existing signing continuity, upgrade/data retention, repository gate |
| Apple Silicon macOS | `video-translate-overlay-VERSION-macos-arm64.dmg` on GitHub | Native ARM build and execution; signature and notarization checks for normal Gatekeeper installation |
| Intel macOS | `video-translate-overlay-VERSION-macos-x64.dmg` on GitHub | Native Intel build and execution; signature and notarization checks |
| iPhone | TestFlight initially; App Store for general distribution | Signed physical-device archive, Apple processing, real-device acceptance |

The GitHub release links to the actual iPhone distribution channel. Uploading
an IPA to GitHub alone does not provide general iPhone installation. There is
deliberately no iOS GitHub asset in the in-app update selector. TestFlight and
App Store manage their own updates.

[Tauri's App Store procedure](https://v2.tauri.app/distribute/app-store/) requires
Apple Developer enrollment and App Store Connect setup. Normal macOS delivery
uses [Developer ID signing and notarization](https://tauri.app/distribute/sign/macos/).
Do not enroll in a paid program, purchase device testing, change signing
identities, or invent a TestFlight link on the publisher's behalf.

## Verification without local Apple hardware

| Layer | Execution | What it establishes |
| --- | --- | --- |
| Existing regression gate | Existing Windows GitHub CI | The complete gate in `.wiki/adapter.toml`; no individual test substitutes for it |
| Native macOS | `Apple verification` on `macos-15` and `macos-15-intel` | Keychain roundtrip, actual application build, process survival after launch, screenshot and OS/source identity |
| iOS simulator | Xcode build, `simctl install`, launch, process lookup, screenshot | Simulator packaging and startup on an iPhone simulator, without distribution credentials |
| Physical-device target | Unsigned ARM64 iOS archive and IPA, Mach-O platform inspection | Device-target compilation and packaging; no device launch or installability claim |
| WebKit regression | `Apple WebKit verification` on macOS | Existing overlay and screen tests with `VTO_TEST_WEBKIT=1`; distinct from native WKWebView and real Safari acceptance |
| Release acceptance | Signed candidate on hosted Mac and a remotely accessible iPhone or external TestFlight tester | Installation, upgrade, real media playback, credentials, jobs, foreground/background transitions and user-visible output |

The workflow uses a pinned Tauri CLI. Cross builds select the SDK through
`src-tauri/target.toolchain.cmake`, including when Xcode rebuilds Rust with a
restricted environment. Debug profiles
on hosted Macs are isolated using `WIKI_NATIVE_PROFILE`; CI never touches the
publisher's installed library or production API keys. Artifacts are CI debug
outputs, not approved release downloads.

Run `Apple verification` explicitly with `workflow_dispatch` for native
platform repairs and the final release candidate; it does not rebuild every
native target for each frontend-only repair. Ordinary frontend pushes retain
the existing repository gate and the automatic Mac WebKit checks. The unsigned
device IPA archive replaces the weaker standalone physical-target Rust check.

Startup screenshots require visual inspection. A surviving process does not
prove a correctly rendered page. The initial workflow does not automate
translation, playback, touch gestures, or a real Google sign-in. Native Keychain
tests use disposable values and check that Gemini, YouTube and isolated profile
entries remain separate. No actual API key is supplied to CI.

Apple explicitly states that
[simulators do not replace physical-device release testing](https://developer.apple.com/documentation/xcode/testing-a-release-build).
An external tester or remotely accessible real device can supply that evidence;
the publisher need not personally own one. Keep hardware identity, OS, source
revision, exact artifact hash, steps, results and limitations with the evidence.
Do not claim performance, thermal behavior, GPU correctness or background
reliability from the simulator.

## Acceptance before a version update

1. Pass the complete existing repository gate on the final source revision.
2. Pass native builds and inspect startup evidence on both Mac architectures.
3. On Apple native runtimes, exercise settings, save/restart/delete API keys,
   library persistence, a known video, model download/checksum, actual
   transcription and translation, Korean subtitle timing, summary, explanations
   and their interactive visuals. Keep the real-service run bounded and record
   cost. Fixtures prove deterministic behavior separately.
4. Verify WKWebView navigation, embedded video IPC permissions, inline and
   fullscreen playback, touch selection, safe-area layout and return to settings
   on the iPhone simulator. Test interruption and restart without losing jobs.
5. Complete Apple Google registration and secure account persistence, LAN
   permission/discovery, and Windows-to-Apple synchronization. Existing account
   and sync bindings currently configure only Windows and Android.
6. Sign the final candidates. Verify `codesign`, `spctl`, notarization/stapling,
   and a clean Mac install. Export and upload the actual iOS distribution archive
   through App Store Connect and confirm processing before announcing its link.
7. Use a real iPhone remotely or through a tester to verify the delivered build,
   playback/audio, interruption/background behavior, memory, inference duration,
   local-network access and data retention across an update. iOS has no Android
   foreground service; its background behavior needs its own measured contract.
8. Align all version fields, prepare the existing Windows/Android assets plus
   verified Mac assets, hashes and concise feature notes. Publish the authorized
   GitHub update only after the applicable checks pass. Verify anonymous asset
   downloads and the actual TestFlight/App Store destination.

## Current implementation boundary

This work adds Apple Keychain API-key storage, static-library output for Xcode,
iPhone-sized speech-model selection, restricted iOS overlay permissions, macOS
bundling defaults, macOS external download opening and architecture-specific
update assets. Existing Windows/Android app identifiers and credentials are
unchanged. It does not yet establish Apple feature parity or release readiness.

The publisher confirmed on 2026-12-05 that there is no paid Apple Developer
membership. No Apple signing secrets were configured in repository Actions.
Mac bundles explicitly use ad-hoc signing; this does not provide notarization
or publisher verification, and users must approve the downloaded app in macOS
Privacy & Security. No automatic removal of quarantine attributes is provided.
iPhone TestFlight/App Store distribution is unavailable under this constraint.
An experimental unsigned IPA could instead be self-signed by each installer
using a regular Apple ID and a tool such as
[AltStore Classic](https://github.com/altstoreio/FAQ/blob/main/altstore-pal-v.-altstore-classic.md)
or [Sideloadly](https://sideloadly.io/index.html). This requires a computer and,
with free signing, renewal every seven days; capabilities may be limited. It
needs explicit release-channel labeling and a real-device installation test.
No such IPA has been prepared or verified yet. Simulator verification can
continue without membership. Version `0.1.9` remains unchanged until a verified
candidate is ready; no new approved tag or release is created by this workflow.
