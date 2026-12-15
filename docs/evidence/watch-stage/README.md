# Watch stage verification

## Single study rail and native playback

The [study receipts](study/) cover source `51ce285b00cd4b47f2a1472d6788a51481de49b9`.
Only evidence follows this source revision. Run `node docs/evidence/watch-stage/study/check.mjs`
to compare the source tree with HEAD and check the recorded observations offline.
The earlier records below belong to a separate change.

- [Desktop](study/desktop.json) records the isolated Windows app, executable
  digest, running revision, profile digest, WebView2 version and placement.
  The collector sought to the second cue, paused a playing local video by
  right-dragging the band, found the reader in Watch, fully clipped the stage,
  restored it and clipped it again. Return resumed playback while the site
  was still hidden. Both fullscreen checks hid the cost. The final three
  navigation checks used locally fulfilled pages with DNS blocked for both
  hosts. Each row lists player, video, header, sidebar and comments in that
  order, with x, y, width, height and visibility.
- [Library](study/library-windows.json) records the same binary across two
  launches with a new isolated profile. The local adapter runs the registered
  library scenario and records each observation after its assertions pass.
- [Focused checks](study/checks.json) retains machine output for Rust, the
  isolated API host, Chromium and Android. The browser reads the head from
  the served HTML and measures each viewport. Native messages in Chromium
  use test doubles. The API contracts launch temporary stores with local
  services and check the running host revision. The Android package contains
  the source hash in its ARM64 library. Windows denied symlink creation, so
  the compiled library and NDK runtime were copied before Gradle packaging.
  No physical phone was used.
- [Previous Windows receipt](study/previous-desktop.json), [library output](study/previous-library.txt),
  [YouTube observations](study/previous-youtube.txt) and [probe](study/previous-probe.md)
  retain the earlier `d50ba38` run. Only the live network measurements are
  reused. The probe skipped first sign-in and used a synthetic session cookie
  for the second host. Both requests sent the HTTPS referrer and both players
  reported ready state 4 and OK. Injected restriction messages exercised real
  watch-page isolation. No real account login or naturally restricted lecture
  was tested. Local paths, unrelated requests and subtitle excerpts were
  omitted from the logs. The repair did not rerun the live network probe.

Commands for the source commit, with the desktop target directory set to
the short build directory and the Android build using its default target:

```powershell
cargo build --locked -p video-translate-overlay --features app --bin video-translate-overlay --jobs 2
node scripts/verification/watch-stage.mjs 8671 9571 artifacts/r1-stage1
node scripts/verification/watch-library-windows.mjs artifacts/r1-library1 9572
cargo test --locked -p video-translate-overlay --features app --lib --jobs 2 -- commands:: app::window_tests:: companion:: bridge:: store::tests::a_late
$env:VITE_WATCH_HEAD=(git rev-parse HEAD)
npx vitest run -c vitest.ui.config.ts tests/ui/companion-android.test.ts tests/ui/companion.test.ts tests/ui/watch.test.ts tests/ui/explainer.test.ts --maxWorkers=1 --reporter=verbose
cargo build --locked -p video-translate-overlay --bin vto-contract-host --jobs 2
$env:VTO_CONTRACT_HOST=(Resolve-Path C:/vto35/debug/vto-contract-host.exe).Path
cargo test --locked -p vto-contract-tests --test browser --jobs 2 -- --show-output
cargo tauri android build --debug --apk --target aarch64 --features app
$jni='src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a'
Copy-Item -LiteralPath target/aarch64-linux-android/debug/libvto.so -Destination "$jni/libvto.so" -Force -ErrorAction Stop
Copy-Item -LiteralPath "$env:NDK_HOME/toolchains/llvm/prebuilt/windows-x86_64/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so" -Destination "$jni/libc++_shared.so" -Force -ErrorAction Stop
./src-tauri/gen/android/gradlew.bat -p src-tauri/gen/android assembleArm64Debug testArm64DebugUnitTest --rerun -x rustBuildArm64Debug --max-workers=2
```

## Earlier stage placement verification

Both receipts cover source commit `76ab75a8e0eb88b91f96f2849a1c4c41459ca719`.
The following commit adds only this directory. Check that boundary with
`git diff --exit-code 76ab75a HEAD -- . ':(exclude)docs/evidence/watch-stage'`.

The Windows collector wrote `windows.json` as receipt.json. It compared the
running executable's embedded revision with Git and checked the disposable
profile before controlling playback. The four placements compare the visible
rectangle in CSS pixels with child window coordinates in physical pixels
(left, top, width, height). The last case extends the transcript to force
overflow and scrolls its pane. The stage crosses the top bar, while the child
starts at the bar's bottom. Route arrays record width, height, pixel ratio,
hidden and fullscreen. The video and saved subtitles are local fixtures.

`checks.json` retains test names and outcomes from the Rust test logs and
Chromium JSON report, the contract host digest, and the Gradle and Kotlin
results. The package check read the embedded revision from the ARM64 library
inside the APK. Sign-in uses a simulated native request in Chromium. No live
login, physical phone or monitor scale change was exercised.

### Commands

The Windows build used the configured desktop registration and libclang.
The collector needs a fresh directory and two unused loopback ports.

```powershell
cargo build --locked -p video-translate-overlay --features app --bin video-translate-overlay --jobs 2
node scripts/verification/watch-stage.mjs 8627 9527 artifacts/stage-r1a
npx vitest run -c vitest.ui.config.ts tests/ui/preferences.test.ts tests/ui/watch.test.ts tests/ui/subtitles.test.svelte.ts --maxWorkers=1 --reporter=default --reporter=json --outputFile.json=artifacts/r1-ui.json
cargo test --locked -p video-translate-overlay --features app --lib --jobs 2 -- commands:: app::window_tests:: screens:: bridge:: companion::
cargo build --locked -p video-translate-overlay --bin vto-contract-host --jobs 2
$env:VTO_CONTRACT_HOST=(Resolve-Path target/debug/vto-contract-host.exe).Path
cargo test --locked -p vto-contract-tests --test settings --jobs 2
cargo test --locked -p vto-contract-tests --test jobs --jobs 2 test_job_advances_in_background_and_resumes
```

On this Windows host the Android Rust build succeeded and symbolic link
creation failed. The remaining steps used the freshly built library with
the existing NDK runtime. The last command forced a fresh Kotlin test run.

```powershell
cargo tauri android build --debug --apk --target aarch64 --features app
Copy-Item -LiteralPath target/aarch64-linux-android/debug/libvto.so -Destination src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a/libvto.so -Force -ErrorAction Stop
./src-tauri/gen/android/gradlew.bat -p src-tauri/gen/android assembleArm64Debug testArm64DebugUnitTest -x rustBuildArm64Debug --max-workers=2
./src-tauri/gen/android/gradlew.bat -p src-tauri/gen/android testArm64DebugUnitTest --rerun -x rustBuildArm64Debug --max-workers=2
```
