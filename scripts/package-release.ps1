param([ValidateSet('both', 'android', 'windows')][string]$Platform = 'both', [switch]$Prepare)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

function Run([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)" }
}

$tauriConfig = @()
if ($Prepare) {
    if ($env:RELEASE_PLATFORM -notin @('both', 'android', 'windows')) { throw 'Invalid RELEASE_PLATFORM' }
    $Platform = $env:RELEASE_PLATFORM
    $version = $env:RELEASE_VERSION
    $notes = $env:RELEASE_NOTES_FILE
    if (!$env:RELEASE_TAURI_CONFIG) { throw 'Missing RELEASE_TAURI_CONFIG' }
    $tauriConfig = @('-c', $env:RELEASE_TAURI_CONFIG)
    if ($Platform -ne 'windows' -and $env:RELEASE_VERSION_CODE -notmatch '\A[1-9][0-9]*\z') { throw 'Invalid RELEASE_VERSION_CODE' }
} else {
    $version = (Get-Content package.json -Raw | ConvertFrom-Json).version
    $config = Get-Content src-tauri/tauri.conf.json -Raw | ConvertFrom-Json
    $cargoVersion = (Select-String -Path src-tauri/Cargo.toml -Pattern '^version = "([^"]+)"$').Matches[0].Groups[1].Value
    if ($config.version -ne $version -or $cargoVersion -ne $version) { throw 'Package, Tauri and Cargo versions must match' }
    $notes = "docs/releases/$version.md"
}
if ($version -notmatch '\A(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z') { throw 'Expected a stable release version' }
if (!$notes -or !(Test-Path -LiteralPath $notes -PathType Leaf)) { throw "Missing feature notes: $notes" }
$notesBytes = [IO.File]::ReadAllBytes((Resolve-Path -LiteralPath $notes).Path)
$notesText = [Text.UTF8Encoding]::new($false, $true).GetString($notesBytes)
if ($Prepare -and ($notesText.StartsWith([char]0xfeff) -or $notesText.Contains("`r"))) { throw 'Expected UTF-8 notes without BOM, with LF endings' }
if ($notesText -cnotmatch '(?m)^<!-- vto-approved:v1 -->\r?$' -or $notesText -cnotmatch '(?m)^## Features\r?$') { throw 'Missing approval convention in prepared notes' }

if ($Prepare) {
    if ($Platform -ne 'android' -and !$env:VTO_GOOGLE_DESKTOP_CLIENT_JSON) {
        $env:VTO_GOOGLE_DESKTOP_CLIENT_JSON = Join-Path $env:RELEASE_REPO 'artifacts/google-oauth/desktop-client.json'
    }
    if ($Platform -ne 'android' -and !(Test-Path -LiteralPath $env:VTO_GOOGLE_DESKTOP_CLIENT_JSON -PathType Leaf)) {
        throw 'Windows requires the registered desktop OAuth client. See docs/design/google-auth-setup.md.'
    }
    if (!$env:LIBCLANG_PATH) {
        $clang = Get-ChildItem "$env:LOCALAPPDATA/Programs/Python/*/Lib/site-packages/clang/native/libclang.dll" -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($clang) { $env:LIBCLANG_PATH = $clang.DirectoryName }
    }
    Run 'npm.cmd' @('ci', '--prefer-offline', '--no-audit', '--no-fund')
    Run 'npm.cmd' @('run', 'build')
}
$output = Join-Path $PWD "artifacts/releases/$version"
if ((Test-Path -LiteralPath $output) -and (Get-ChildItem -LiteralPath $output -Force | Select-Object -First 1)) {
    throw "Release output must be empty: $output. Archive the previous candidate before rebuilding; platform-only runs never reuse its artifacts."
}
New-Item -ItemType Directory -Force -Path $output | Out-Null

if ($Platform -in @('both', 'android')) {
    foreach ($name in @('JAVA_HOME', 'ANDROID_HOME', 'NDK_HOME')) {
        if (![Environment]::GetEnvironmentVariable($name)) { throw "$name is required" }
    }
    # The installed 0.1.6 APK uses this certificate. Changing it prevents an in-place upgrade.
    $certificate = 'fa6da2233c2062b48baf20b3562eacacce774da80f2e4bb3d20ec3a6a527ec28'
    $keyStore = if ($env:VTO_ANDROID_KEYSTORE) { $env:VTO_ANDROID_KEYSTORE } else { Join-Path $env:USERPROFILE '.android/debug.keystore' }
    $keyAlias = if ($env:VTO_ANDROID_KEY_ALIAS) { $env:VTO_ANDROID_KEY_ALIAS } else { 'androiddebugkey' }
    if (!$env:VTO_ANDROID_STORE_PASSWORD) { $env:VTO_ANDROID_STORE_PASSWORD = 'android' }
    if (!$env:VTO_ANDROID_KEY_PASSWORD) { $env:VTO_ANDROID_KEY_PASSWORD = $env:VTO_ANDROID_STORE_PASSWORD }
    if (!(Test-Path -LiteralPath $keyStore)) { throw 'The existing signing key is required; never generate a replacement' }
    $tools = Join-Path $env:ANDROID_HOME 'build-tools/36.0.0'
    $signer = Join-Path $tools 'apksigner.bat'
    $align = Join-Path $tools 'zipalign.exe'
    $buildLog = Join-Path $output 'android-build.log'
    $targetRoot = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $PWD 'target' }
    # whisper-rs-sys builds whisper.cpp once per target directory and never sees a
    # changed src-tauri/android/whisper.toolchain.cmake, so a release builds it afresh.
    Run 'cargo' @('clean', '-p', 'whisper-rs-sys', '--release', '--target', 'aarch64-linux-android')
    & cargo tauri android build --apk --target aarch64 --features app @tauriConfig 2>&1 | Tee-Object -FilePath $buildLog
    if ($LASTEXITCODE -ne 0) {
        # Windows without Developer Mode cannot create Tauri's JNI symlink.
        if (!(Select-String -LiteralPath $buildLog -Pattern 'symbolic|symlink|1314' -Quiet)) { throw "Android build failed; see $buildLog" }
        $jni = 'src-tauri/gen/android/app/src/main/jniLibs/arm64-v8a'
        New-Item -ItemType Directory -Force -Path $jni | Out-Null
        Copy-Item -LiteralPath (Join-Path $targetRoot 'aarch64-linux-android/release/libvto.so') -Destination "$jni/libvto.so" -Force
        Copy-Item -LiteralPath (Join-Path $env:NDK_HOME 'toolchains/llvm/prebuilt/windows-x86_64/sysroot/usr/lib/aarch64-linux-android/libc++_shared.so') -Destination "$jni/libc++_shared.so" -Force
        Push-Location src-tauri/gen/android
        try { Run './gradlew.bat' @('assembleArm64Release', '-x', 'rustBuildArm64Release') } finally { Pop-Location }
    }
    # The speech engine must be the ARMv8.2 dot-product build that cpu_runs_model (src/whisper.rs) admits.
    $objdump = Join-Path $env:NDK_HOME 'toolchains/llvm/prebuilt/windows-x86_64/bin/llvm-objdump.exe'
    if (!(& $objdump -d (Join-Path $targetRoot 'aarch64-linux-android/release/libvto.so') | Select-String -Pattern '\bsdot\b' -Quiet)) { throw 'libvto.so lacks the dot-product speech engine' }
    $unsigned = 'src-tauri/gen/android/app/build/outputs/apk/arm64/release/app-arm64-release-unsigned.apk'
    $aligned = Join-Path $output 'aligned.apk'
    Run $align @('-f', '-p', '4', $unsigned, $aligned)
    $apk = Join-Path $output "video-translate-overlay-$version-arm64.apk"
    Run $signer @('sign', '--ks', $keyStore, '--ks-key-alias', $keyAlias, '--ks-pass', 'env:VTO_ANDROID_STORE_PASSWORD', '--key-pass', 'env:VTO_ANDROID_KEY_PASSWORD', '--out', $apk, $aligned)
    $signature = & $signer verify --verbose --print-certs $apk
    if ($LASTEXITCODE -ne 0 -or ($signature -join "`n") -notmatch $certificate) { throw 'Signing continuity check failed' }
    $signature | Set-Content -LiteralPath (Join-Path $output 'android-signature.txt') -Encoding utf8NoBOM
    $badging = & (Join-Path $tools 'aapt.exe') dump badging $apk
    if ($LASTEXITCODE -ne 0 -or ($badging -join "`n") -notmatch "versionName='$([regex]::Escape($version))'" -or ($badging -join "`n") -notmatch "native-code: 'arm64-v8a'") { throw 'APK version or ABI does not match' }
    if ($Prepare -and ($badging -join "`n") -notmatch "versionCode='$env:RELEASE_VERSION_CODE'") { throw 'APK version code does not match RELEASE_VERSION_CODE' }
    $badging | Set-Content -LiteralPath (Join-Path $output 'android-package.txt') -Encoding utf8NoBOM
    Remove-Item -LiteralPath $aligned
}

if ($Platform -in @('both', 'windows')) {
    # A host build: an x64 Windows publisher builds x86_64-pc-windows-msvc anyway, and the
    # extra target directory pushed MSBuild's paths inside whisper.cpp's Vulkan shader
    # generator past 260 characters even under C:\t.
    if (-not ((& rustc -vV) -contains 'host: x86_64-pc-windows-msvc')) { throw 'The Windows installer is built with an x86_64-pc-windows-msvc Rust host' }
    if ($env:CARGO_BUILD_TARGET) { throw 'Unset CARGO_BUILD_TARGET: the Windows installer is a host build' }
    $targetRoot = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $PWD 'target' }
    $installer = Join-Path $targetRoot "release/bundle/nsis/video-translate-overlay_${version}_x64-setup.exe"
    # An installer left from an earlier build must not pass for this one if a Cargo
    # build.target setting sends the output elsewhere.
    if (Test-Path -LiteralPath $installer) { Remove-Item -LiteralPath $installer -Force }
    Run 'cargo' (@('tauri', 'build', '--features', 'app', '--bundles', 'nsis') + $tauriConfig + @('--', '--no-default-features'))
    Copy-Item -LiteralPath $installer -Destination (Join-Path $output "video-translate-overlay-$version-windows-x64-setup.exe") -Force
    if ((Get-Item -LiteralPath $installer).VersionInfo.ProductVersion -notlike "$version*") { throw 'Windows installer version does not match' }
}

$notesOutput = Join-Path $output 'release-notes.md'
[IO.File]::WriteAllBytes($notesOutput, $notesBytes)
$hashes = Get-ChildItem -LiteralPath $output -File | Where-Object { $_.Extension -in @('.apk', '.exe') } | Sort-Object Name | ForEach-Object {
    $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $($_.Name)"
}
$hashes | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding utf8NoBOM
$head = git rev-parse HEAD
if ($LASTEXITCODE -ne 0) { throw 'Cannot identify release source commit' }
$dirty = [bool](git status --porcelain)
if ($LASTEXITCODE -ne 0) { throw 'Cannot verify release checkout' }
if ($Prepare -and $dirty) { throw 'Release preparation requires a clean checkout' }
@{version=$version; source_commit=$head; dirty=$dirty; notes_sha256=(Get-FileHash -LiteralPath $notesOutput -Algorithm SHA256).Hash.ToLowerInvariant()} |
    ConvertTo-Json | Set-Content -LiteralPath (Join-Path $output 'manifest.json') -Encoding utf8NoBOM
Write-Output "Prepared $version ($Platform) in $output. Publication requires the user's approval."
