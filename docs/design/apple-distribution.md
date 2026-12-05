# Apple distribution and verification

The publisher has Windows hardware, no local Mac or iPhone, and no paid Apple
Developer membership. On 2026-12-05 the publisher chose experimental manual
installation: ad-hoc signed Mac DMGs and an unsigned iPhone IPA that each user
must sign with their own Apple ID. This channel has narrower acceptance than
general Apple distribution. A simulator screenshot or unsigned IPA does not
establish physical iPhone installation or full Apple feature parity.

## Distribution channels

| Platform | Delivery | Required release evidence |
| --- | --- | --- |
| Windows and Android | Existing GitHub installer and APK | Existing signing continuity, upgrade/data retention, repository gate |
| Apple Silicon macOS | Experimental `video-translate-overlay-VERSION-macos-arm64.dmg` on GitHub | Native ARM build, Keychain test, DMG integrity, ad-hoc signature, installed-copy startup and inspected screenshot |
| Intel macOS | Experimental `video-translate-overlay-VERSION-macos-x64.dmg` on GitHub | Same checks on a native Intel host |
| iPhone | Experimental `video-translate-overlay-VERSION-ios-unsigned.ipa` on GitHub | Simulator startup and inspected screenshot; device ARM64 archive and Mach-O platform check; physical installation explicitly unverified |

Uploading an IPA to GitHub alone does not provide general iPhone installation.
There is deliberately no iOS GitHub asset in the in-app update selector. Users
must re-sign updates themselves and retain the same account and bundle identity.
TestFlight and App Store remain future channels requiring membership.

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
publisher's installed library or production API keys. The final workflow builds
release DMGs and a release device IPA; the simulator app is a debug build.
Only reviewed files from the final source revision enter the approved release.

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

## General distribution acceptance (future)

These checks describe full Apple support. The selected experimental channel
does not claim to satisfy them. Its release must pass the repository gate,
both native Mac installer/startup checks, Mac WebKit regressions, simulator
startup and device-target packaging checks, and explicitly state the missing
physical-device and feature checks in the notes and verification attachment.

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
unchanged. It does not establish Apple feature parity. Google account sign-in,
LAN synchronization and the Windows external-site subtitle explanation window
are unavailable on Apple platforms. iPhone processing requires the foreground.

The publisher confirmed on 2026-12-05 that there is no paid Apple Developer
membership. No Apple signing secrets were configured in repository Actions.
Mac bundles explicitly use ad-hoc signing; this does not provide notarization
or publisher verification, and users must approve the downloaded app in macOS
Privacy & Security. No automatic removal of quarantine attributes is provided.
iPhone TestFlight/App Store distribution is unavailable under this constraint.
The selected experimental unsigned IPA must be self-signed by each installer
using a regular Apple ID and a tool such as
[AltStore Classic](https://github.com/altstoreio/FAQ/blob/main/altstore-pal-v.-altstore-classic.md)
or [Sideloadly](https://sideloadly.io/index.html). This requires a computer and,
with free signing, renewal every seven days; capabilities may be limited. It
needs explicit release-channel labeling; physical installation remains an
outstanding test. [Apple's free-account limits](https://developer.apple.com/help/account/basics/about-your-developer-account)
include seven-day provisioning and at most three installed apps per device.
The workflow creates artifacts only; publication is a separate authorized
action after source, versions and hashes have been checked. See the retained
[verification record](../evidence/apple/README.md) for actual release results.
