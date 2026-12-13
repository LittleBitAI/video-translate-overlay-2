# Watch stage verification, review round 1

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

## Commands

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
