# Use two disposable Windows VMs. Never run an installer on a developer's PC.
param(
    [Parameter(Mandatory)][ValidateSet('clean', 'upgrade', 'upgrade-0.1.78')][string] $Scenario,
    [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string] $Version,
    [Parameter(Mandatory)][string] $ReleaseDirectory
)

$ErrorActionPreference = 'Stop'
if (!$IsWindows -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:GITHUB_REPOSITORY -cne 'Bony-Lord/Quazar-Agents') {
    throw 'The installation and upgrade checks require a fresh GitHub-hosted Windows runner.'
}
$release = (Resolve-Path -LiteralPath $ReleaseDirectory).Path
# NSIS starts the new app via the shell (StdUtils.ExecShellAsUser). The
# shell need not inherit the temporary T3CODE_HOME from the old process.
# Use the disposable account's empty default home for all three launches.
$homeDir = Join-Path $env:USERPROFILE '.qagents'
$previousHome = Join-Path $env:USERPROFILE '.mt'
$installDir = Join-Path $env:LOCALAPPDATA 'Programs/qagents'
$previousInstall = Join-Path $env:LOCALAPPDATA 'Programs/mtcode'
$exe = Join-Path $installDir 'Quazar Agents.exe'
$legacyAppName = @('MT', 'Code') -join ' '
$legacyExeName = "$legacyAppName.exe"
$initialExe = $exe
if ((Test-Path -LiteralPath $previousHome) -or (Test-Path -LiteralPath $previousInstall) -or (Test-Path -LiteralPath $homeDir) -or (Test-Path -LiteralPath $installDir) -or (Get-Process -Name 'Quazar Agents',$legacyAppName -ErrorAction SilentlyContinue)) {
    throw 'Expected a fresh machine with no previous installation or test profile.'
}
$installerName = "Quazar-Agents-$Version-x64.exe"
$installer = Join-Path $release $installerName
$digest = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
if ((Get-Content -LiteralPath (Join-Path $release 'SHA256SUMS.txt')) -cnotcontains "$digest  $installerName") {
    throw 'The candidate installer changed during transfer.'
}
$initialVersion = $Version
if ($Scenario -ne 'clean') {
    # Test machines that missed the first release under the new product name.
    $fromLegacy = $Scenario -eq 'upgrade-0.1.78'
    $source = if ($fromLegacy) { 'tags/v0.1.78' } else { 'latest' }
    $previous = gh api "repos/Bony-Lord/Quazar-Agents/releases/$source" | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $previous.tag_name -cnotmatch '^v(\d+\.\d+\.\d+)$') { throw 'Missing prior stable release.' }
    $initialVersion = $Matches[1]
    if ($fromLegacy -and $initialVersion -ne '0.1.78') { throw 'Unexpected legacy release.' }
    $Scenario = 'upgrade'
    if ([version]$initialVersion -ge [version]$Version) { throw 'Expected an upgrade to a newer version.' }
    # Exercise the old profile and default install location on an actual update.
    if ([version]$initialVersion -le [version]'0.2.0') {
        $initialExe = Join-Path $previousInstall 'Quazar Agents.exe'
    }
    $name = "Quazar-Agents-$initialVersion-x64.exe"
    if ($name -cnotin $previous.assets.name) {
        $name = ($legacyAppName -replace " ", "-") + "-$initialVersion-x64.exe"
        $initialExe = Join-Path $previousInstall $legacyExeName
    }
    $asset = @($previous.assets | Where-Object name -CEQ $name)
    if ($asset.Count -ne 1 -or $asset[0].digest -cnotmatch '^sha256:[0-9a-f]{64}$') { throw 'Missing previous installer digest.' }
    gh release download $previous.tag_name --repo Bony-Lord/Quazar-Agents --pattern $name --dir $env:RUNNER_TEMP
    if ($LASTEXITCODE -ne 0) { throw 'Cannot download the previous installer.' }
    $installer = Join-Path $env:RUNNER_TEMP $name
    if ("sha256:$((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant())" -cne $asset[0].digest) {
        throw 'Prior installer checksum mismatch.'
    }
}
Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
$setup = Start-Process -FilePath $installer -ArgumentList '/S' -Wait -WindowStyle Hidden -PassThru
if ($setup.ExitCode -ne 0 -or !(Test-Path -LiteralPath $initialExe -PathType Leaf)) {
    throw "Silent installation of $initialVersion failed (exit $($setup.ExitCode))."
}
Write-Output "Installed $initialVersion as $([IO.Path]::GetFileName($initialExe)) in the Windows Programs directory."
$check = Join-Path $PSScriptRoot 'smoke-windows-install.ts'
$checkArgs = @('--version', $Version, '--profile', $homeDir)
$initialArgs = @('--version', $Version, '--profile', $(if ($initialExe -eq $exe) { $homeDir } else { $previousHome }))
node $check --executable $initialExe @initialArgs --scenario $Scenario --from $initialVersion --feed $release
if ($LASTEXITCODE -ne 0) { throw "Installed $initialVersion failed the $Scenario check." }
if ($Scenario -eq 'clean') {
    Write-Output "Clean install passed for $Version. The app opened twice and retained a changed preference."
    return
}

# Waiting for the updater's own relaunch is essential. Launching the executable
# ourselves here could mask a successful replacement followed by a startup crash.
$deadline = [DateTime]::UtcNow.AddMinutes(3)
$trace = Join-Path $homeDir 'userdata/logs/desktop.trace.ndjson'
$lastObservation = ''
$observedWindows = 0
$ready = $null
do {
    $processes = @(Get-Process -Name 'Quazar Agents',$legacyAppName -ErrorAction SilentlyContinue)
    $product = if (Test-Path -LiteralPath $exe -PathType Leaf) {
        [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion
    } else { 'installing' }
    $candidates = @($processes | Where-Object {
        $_.Path -eq $exe -and $_.MainWindowHandle -ne 0 -and $_.Responding
    })
    $observation = "product=$product, processes=$($processes.Count), responsive=$($candidates.Count), profile trace=$(Test-Path -LiteralPath $trace)"
    if ($observation -ne $lastObservation) {
        Write-Output "Waiting for updater launch. $observation"
        $lastObservation = $observation
    }
    foreach ($candidate in $candidates) {
        $observedWindows++
        if ($product -notin @($Version, "$Version.0")) { continue }
        $startMs = ([DateTimeOffset]$candidate.StartTime).ToUnixTimeMilliseconds()
        if (Test-Path -LiteralPath $trace) {
            $events = Get-Content -LiteralPath $trace -Tail 1500 | Select-String 'desktop.ipc.window.getLocalEnvironmentBootstraps'
            foreach ($event in $events) {
                try { $span = $event.Line | ConvertFrom-Json -ErrorAction Stop } catch { continue }
                if ([long]$span.startTimeUnixNano -ge ($startMs * 1000000L)) {
                    $ready = $candidate
                    break
                }
            }
        }
    }
    if (!$ready) { Start-Sleep -Milliseconds 500 }
} while (!$ready -and [DateTime]::UtcNow -lt $deadline)
if (!$ready) {
    $bootstrapCount = if (Test-Path -LiteralPath $trace) {
        @(Select-String -LiteralPath $trace -SimpleMatch 'desktop.ipc.window.getLocalEnvironmentBootstraps').Count
    } else { 0 }
    throw "No automatic restart with a responsive window and connected renderer. $lastObservation, window observations=$observedWindows, total connections=$bootstrapCount"
}
Write-Output "Observed the automatic relaunch of $Version after updating $initialVersion."
# On Windows the close button leaves the app running in the system tray.
# Use the default Quit shortcut twice, scoped to the verified window on
# this disposable desktop. Never inject input into a different window.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class QuazarSmokeWindow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
'@
$shell = New-Object -ComObject WScript.Shell
# Retain a process handle so even a fast exit still has a readable exit code.
[void]$ready.Handle
$focusDeadline = [DateTime]::UtcNow.AddSeconds(15)
do {
    $ready.Refresh()
    if ($ready.HasExited) { throw 'The updated app crashed before Quit.' }
    $handle = $ready.MainWindowHandle
    if ($handle -ne 0 -and [QuazarSmokeWindow]::GetForegroundWindow() -eq $handle) { break }
    [void]$shell.AppActivate([int]$ready.Id)
    Start-Sleep -Milliseconds 250
} while ([DateTime]::UtcNow -lt $focusDeadline)
if ($handle -eq 0 -or [QuazarSmokeWindow]::GetForegroundWindow() -ne $handle) {
    throw 'The runner could not focus the updated application for Quit.'
}
# Send two independent chords. A repeated modifier in one SendKeys
# expression is rejected by Windows Forms before any input is sent.
[System.Windows.Forms.SendKeys]::SendWait('^q')
Start-Sleep -Milliseconds 100
if ($ready.HasExited -or [QuazarSmokeWindow]::GetForegroundWindow() -ne $handle) {
    throw 'The verified window lost focus before the second Quit shortcut.'
}
[System.Windows.Forms.SendKeys]::SendWait('^q')
if (!$ready.WaitForExit(30000) -or $ready.ExitCode -ne 0) {
    throw 'The updated app did not exit cleanly via the Quit shortcut.'
}
Write-Output 'The automatically relaunched app exited cleanly via Ctrl+Q twice.'
if ($initialExe -ne $exe -and (Test-Path -LiteralPath $initialExe)) {
    throw 'The retired executable survived the upgrade.'
}
node $check --executable $exe @checkArgs --scenario reopen
if ($LASTEXITCODE -ne 0) { throw 'Could not reopen the updated app with the original history and preferences.' }
Write-Output "Update $initialVersion to $Version passed, including automatic relaunch, next launch, chat history and preferences."
