$ErrorActionPreference = 'Stop'
$originalLocation = Get-Location
$source = Join-Path $PSScriptRoot '../scripts/package-release.ps1'
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('vto-package-test-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path "$sandbox/scripts", "$sandbox/src-tauri", "$sandbox/docs/releases" -Force | Out-Null
try {
    Copy-Item -LiteralPath $source -Destination "$sandbox/scripts/package-release.ps1"
    '{"version":"0.1.7"}' | Set-Content "$sandbox/package.json" -Encoding utf8NoBOM
    '{"version":"0.1.7"}' | Set-Content "$sandbox/src-tauri/tauri.conf.json" -Encoding utf8NoBOM
    'version = "0.1.7"' | Set-Content "$sandbox/src-tauri/Cargo.toml" -Encoding utf8NoBOM
    "<!-- vto-approved:v1 -->`n## Features`nPrepared notes." | Set-Content "$sandbox/docs/releases/0.1.7.md" -Encoding utf8NoBOM
    $output = "$sandbox/artifacts/releases/0.1.7"
    New-Item -ItemType Directory -Path $output -Force | Out-Null
    $env:CARGO_TARGET_DIR = "$sandbox/artifacts/target"
    $env:CARGO_BUILD_TARGET = $null
    function cargo { throw 'Unexpected build invocation' }
    $cases = 0
    foreach ($platform in @('android', 'windows', 'both')) {
        foreach ($name in @('video-translate-overlay-0.1.7-arm64.apk', 'video-translate-overlay-0.1.7-windows-x64-setup.exe', 'manifest.json', 'SHA256SUMS.txt', 'release-notes.md', '.partial')) {
            $existing = Join-Path $output $name
            'previous candidate' | Set-Content -LiteralPath $existing -Encoding utf8NoBOM
            if ($name -eq '.partial') { [IO.File]::SetAttributes($existing, [IO.FileAttributes]::Hidden) }
            $before = (Get-FileHash -LiteralPath $existing).Hash
            $failure = $null
            try { & "$sandbox/scripts/package-release.ps1" -Platform $platform } catch { $failure = $_.Exception.Message }
            if ($failure -notlike 'Release output must be empty:*') { throw "nonempty_candidate_is_denied: $platform failed with $failure" }
            if ((Get-FileHash -LiteralPath $existing).Hash -ne $before -or @(Get-ChildItem -LiteralPath $output -Force).Count -ne 1) { throw 'nonempty_candidate_is_denied: modified existing evidence' }
            Remove-Item -LiteralPath $existing -Force
            $cases++
        }
    }
    Write-Output "nonempty_candidate_is_denied: PASS ($cases platform/content combinations; no builds or candidate mutations)"
    function cargo { throw 'Build boundary reached' }
    foreach ($state in @('empty', 'absent')) {
        if ($state -eq 'absent') { Remove-Item -LiteralPath $output }
        $failure = $null
        try { & "$sandbox/scripts/package-release.ps1" -Platform windows } catch { $failure = $_.Exception.Message }
        if ($failure -ne 'Build boundary reached' -or !(Test-Path -LiteralPath $output -PathType Container) -or @(Get-ChildItem -LiteralPath $output -Force).Count -ne 0) { throw "fresh_candidate_reaches_build: $state failed with $failure" }
    }
    Write-Output 'fresh_candidate_reaches_build: PASS (empty and absent output directories; build boundary stubbed)'

    # Use the shell binary as a versioned stand-in for the Windows installer.
    $env:RELEASE_PLATFORM = 'windows'
    $env:RELEASE_VERSION = [regex]::Match((Get-Item "$PSHOME/pwsh.exe").VersionInfo.ProductVersion, '^\d+\.\d+\.\d+').Value
    $env:RELEASE_TAURI_CONFIG = "$sandbox/release config.json"
    $env:RELEASE_NOTES_FILE = "$sandbox/approved notes.md"
    $env:VTO_GOOGLE_DESKTOP_CLIENT_JSON = "$sandbox/package.json"
    $env:LIBCLANG_PATH = $sandbox
    @{version=$env:RELEASE_VERSION} | ConvertTo-Json | Set-Content $env:RELEASE_TAURI_CONFIG -Encoding utf8NoBOM
    $body = "<!-- vto-approved:v1 -->`n`n## Features`n`n- Café`n"
    [IO.File]::WriteAllText($env:RELEASE_NOTES_FILE, $body)
    'artifacts/' | Set-Content .gitignore -Encoding utf8NoBOM
    git init -q
    if ($LASTEXITCODE) { throw 'Sandbox initialization failed' }
    git -c core.autocrlf=false add .
    git -c user.name=Test -c user.email=test@example.invalid -c commit.gpgsign=false commit -qm fixture
    if ($LASTEXITCODE) { throw 'Sandbox commit failed' }
    function npm.cmd { }
    function cargo {
        if (($args -join ' ') -cne "tauri build --features app --bundles nsis -c $env:RELEASE_TAURI_CONFIG -- --no-default-features") { throw "Unexpected Tauri arguments: $args" }
        $bundle = "$env:CARGO_TARGET_DIR/release/bundle/nsis"
        New-Item -ItemType Directory -Path $bundle -Force | Out-Null
        Copy-Item "$PSHOME/pwsh.exe" "$bundle/video-translate-overlay_${env:RELEASE_VERSION}_x64-setup.exe"
    }
    foreach ($invalid in @("`u{feff}$body", $body.Replace("`n", "`r`n"))) {
        [IO.File]::WriteAllText($env:RELEASE_NOTES_FILE, $invalid)
        $failure = $null
        try { & "$sandbox/scripts/package-release.ps1" -Prepare } catch { $failure = $_.Exception.Message }
        if ($failure -notlike 'Expected UTF-8 notes*') { throw "Invalid notes encoding was not rejected: $failure" }
    }
    [IO.File]::WriteAllText($env:RELEASE_NOTES_FILE, $body)
    & "$sandbox/scripts/package-release.ps1" -Prepare
    $candidate = "$sandbox/artifacts/releases/$env:RELEASE_VERSION"
    $manifest = Get-Content "$candidate/manifest.json" -Raw | ConvertFrom-Json
    $hash = (Get-FileHash $env:RELEASE_NOTES_FILE).Hash.ToLowerInvariant()
    if ($manifest.version -ne $env:RELEASE_VERSION -or $manifest.source_commit -ne (git rev-parse HEAD) -or $manifest.dirty -isnot [bool] -or $manifest.dirty -or (git status --porcelain)) { throw 'Unexpected release version or checkout state' }
    if ($manifest.notes_sha256 -cne $hash -or (Get-FileHash "$candidate/release-notes.md").Hash -ne $hash) { throw 'Release notes or hash changed' }
    Write-Output 'prepare: PASS (injected version, Tauri config, exact notes and SHA-256, dirty: false; builds stubbed)'
} finally {
    Set-Location $originalLocation
    $resolved = [IO.Path]::GetFullPath($sandbox)
    if (!$resolved.StartsWith([IO.Path]::GetTempPath(), [StringComparison]::OrdinalIgnoreCase) -or !(Split-Path $resolved -Leaf).StartsWith('vto-package-test-')) { throw 'Unexpected test cleanup path' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
