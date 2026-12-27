# Offline smoke test. Never dot-source or run the installer. This executes only
# the extracted release block with fixture transport and a task-stop counter.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$Feed,
    [Parameter(Mandatory=$true)][string]$ConsolePy
)
$ErrorActionPreference = 'Stop'
$Feed = (Resolve-Path -LiteralPath $Feed).Path
$ConsolePy = (Resolve-Path -LiteralPath $ConsolePy).Path
$file = Join-Path (Split-Path -Parent $PSScriptRoot) 'install.ps1'
$src = [IO.File]::ReadAllText($file).Replace("`r`n","`n")
$tokens = $null
$errors = $null
$null = [Management.Automation.Language.Parser]::ParseInput($src, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
function Slice([string]$from, [string]$until) {
    $start = $src.IndexOf($from, [StringComparison]::Ordinal)
    $end = $src.IndexOf($until, $start, [StringComparison]::Ordinal)
    if ($start -lt 0 -or $end -le $start) { throw "Invalid boundaries $from ... $until" }
    return $src.Substring($start, $end-$start)
}
# Verify the profile guard before any elevated side effects.
if ($env:OS -eq 'Windows_NT') {
    $identityGuard = [scriptblock]::Create(
        (Slice '[CmdletBinding()]' '$ErrorActionPreference =') +
        (Slice '$currentUserSid =' 'if (-not (Test-Admin)) {') +
        'return $currentUserSid')
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if ((& $identityGuard) -ne $sid -or (& $identityGuard -InstallingUserSid $sid) -ne $sid) {
        throw 'Self-elevation must preserve the current profile'
    }
    foreach ($mode in @(@{}, @{Uninstall=$true})) {
        try { $null = & $identityGuard -InstallingUserSid 'S-1-0-0' @mode }
        catch {
            if ($_.Exception.Message -like 'Couchside setup requires the same Windows account*') { continue }
            throw
        }
        throw 'Alternate-account elevation accepted'
    }
    if ((Slice '$currentUserSid =' 'if ($PSCommandPath) {') -notlike '*$fwd += "-InstallingUserSid $currentUserSid"*') {
        throw 'Installer and web elevation must both forward the original identity'
    }
    'PASS installing account and alternate-account rejection'
}

# Execute the real parameter binder and UAC argument construction, never UAC.
$forward = [scriptblock]::Create(
    (Slice '[CmdletBinding()]' '$ErrorActionPreference =') +
    (Slice '$UseRelease  =' '# Ed25519 public keys') +
    (Slice '$fwd = @()' '# A human running this directly') +
    'return ($fwd -join " ")')
if ((& $forward) -ne '-Port 8787') { throw 'Default UAC arguments switched to a dev install' }
if ((& $forward -Port 9001 -Ref 'dev/test-1.2') -ne '-Port 9001 -Ref dev/test-1.2') {
    throw 'Explicit Ref or Port lost'
}
foreach ($ref in @('dev;extra', 'main -Elevated', '$(invalid)', '../main', '')) {
    try { $null = & $forward -Ref $ref }
    catch [Management.Automation.ParameterBindingException] { continue }
    throw "Unsafe Ref accepted: $ref"
}
Write-Host 'PASS UAC argument selection'
$UseRelease = $true
# Only the test harness substitutes ephemeral public keys.
$ReleasePubKeys = foreach ($index in 0,1) {
    [IO.File]::ReadAllText((Join-Path $Feed "test$index.pem"))
}
$guard = [scriptblock]::Create((Slice 'if ($localExe -or $localPy -or -not $UseRelease)' 'if ($localExe) {'))
$body = Slice "        Write-Host 'Downloading signed agent" "    } else {`n        # Dev override:"
if ($body -match 'Start-Process|Register-ScheduledTask|Remove-NetFirewallRule|Stop-Process|Install-WingetPackage') { throw 'Extraction too broad' }
$localExe = $null
$localPy = $null
$ReleaseBase = 'fixture'
$names = @('couchsided-win.py','qr.py','couchside-tray.pyw')
$root = Join-Path ([IO.Path]::GetTempPath()) ('Couchside Fixture ' + [guid]::NewGuid().ToString('N'))
$InstallDir = Join-Path $root 'agent'
$originalTemp = $env:TEMP
# The installer must never talk to the real Task Scheduler in these tests.
$TaskName = 'Fixture agent'
function Get-ScheduledTask {
    param([string]$TaskName, [string]$ErrorAction)
    if ($TaskName -ne 'Fixture agent') { throw 'Unexpected task' }
    if ($mode -eq 'fail-new') { return }
    if ($mode -eq 'fail-idle') { return [pscustomobject]@{ State = 'Ready' } }
    return [pscustomobject]@{ State = 'Running' }
}
function Assert-PriorFiles {
    foreach ($name in $names) {
        $target = Join-Path $InstallDir $name
        if ($name -in $absent) {
            if (Test-Path -LiteralPath $target) { throw "Left new file $name" }
        } elseif ([IO.File]::ReadAllText($target) -ne "prior-$name") {
            throw "Changed previous $name"
        }
    }
}
function Start-ScheduledTask {
    param([string]$TaskName, [string]$ErrorAction)
    if ($TaskName -ne 'Fixture agent') { throw 'Unexpected restart' }
    Assert-PriorFiles
    $script:starts++
}
function Stop-AgentTask {
    $script:stops++
    if ($mode -eq 'swap-temp') {
        foreach ($name in $names) {
            [IO.File]::WriteAllText((Join-Path $tmp $name), 'changed after verification')
        }
    }
    if ($mode -eq 'replaced-stage') {
        [IO.File]::WriteAllText((Join-Path $stage $names[0]), 'changed install staging')
    }
    if ($mode -eq 'fail-recovery') {
        # Block the atomic restore of file one. File two should still be restored.
        [IO.Directory]::CreateDirectory((Join-Path $stage "$($names[0]).failed")) | Out-Null
    }
    if ($mode -like 'fail-*') {
        # Force a real filesystem failure on the second or third replacement.
        $index = if ($mode -eq 'fail-second') { 1 } else { 2 }
        [IO.File]::Delete((Join-Path $stage $names[$index]))
    }
}
function Invoke-WebRequest {
    param([string]$Uri, [switch]$UseBasicParsing, [string]$OutFile)
    $name = $Uri.Substring('fixture/'.Length)
    if (-not $Uri.StartsWith('fixture/') -or $name -notin ($names + @('SHA256SUMS','SHA256SUMS.sig'))) { throw "Unexpected request: $Uri" }
    if ($mode -eq "missing-$name") { throw "fixture missing $name" }
    $bytes = [IO.File]::ReadAllBytes((Join-Path $Feed $name))
    if ($mode -eq "bad-$name") { $bytes[0] = $bytes[0] -bxor 1 }
    [IO.File]::WriteAllBytes($OutFile,$bytes)
}
try {
    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
    $env:TEMP = $root
    $modes = @('ok', 'no-verifier', 'swap-temp', 'fail-second', 'fail-third',
               'fail-idle', 'fail-new', 'fail-mixed', 'replaced-stage', 'fail-recovery')
    foreach ($asset in ($names + @('SHA256SUMS', 'SHA256SUMS.sig'))) {
        $modes += @("missing-$asset", "bad-$asset")
    }
    foreach ($mode in $modes) {
        $absent = switch ($mode) {
            'fail-new' { $names }
            'fail-mixed' { $names[1] }
        }
        foreach ($name in $names) {
            $target = Join-Path $InstallDir $name
            if ($name -in $absent) { [IO.File]::Delete($target) }
            else { [IO.File]::WriteAllText($target, "prior-$name") }
        }
        $script:stops = 0
        $script:starts = 0
        $message = $null
        $testBody = $body
        if ($mode -eq 'no-verifier') {
            $testBody = $body.Replace(' -I -B -c ', ' -I -S -B -c ')
            if ($testBody -eq $body) { throw 'No verifier test unavailable' }
        }
        try {
            . $guard
            & ([scriptblock]::Create($testBody))
        } catch { $message = $_.Exception.Message }
        if ($mode -eq 'fail-recovery') {
            if ($script:starts -or $message -notlike '*Incomplete rollback*') { throw "Unsafe recovery: $message" }
            $recovery = Get-ChildItem -Force -LiteralPath $InstallDir -Filter '.update-*'
            $backup = Join-Path $recovery.FullName "$($names[0]).old"
            if ([IO.File]::ReadAllText($backup) -ne "prior-$($names[0])") { throw 'Recovery copy missing' }
            if ([IO.File]::ReadAllText((Join-Path $InstallDir $names[1])) -ne "prior-$($names[1])") {
                throw 'Other files were not restored'
            }
            Remove-Item -LiteralPath $recovery.FullName -Recurse -Force
        } elseif ($mode -like 'fail-*' -or $mode -eq 'replaced-stage') {
            $expectedStarts = if ($mode -in @('fail-idle','fail-new')) { 0 } else { 1 }
            if (-not $message -or $script:stops -ne 1 -or $script:starts -ne $expectedStarts) {
                throw "Incorrect recovery for $mode. Stops $script:stops, starts $script:starts. $message"
            }
            Assert-PriorFiles
        } elseif ($mode -in @('ok', 'swap-temp')) {
            if ($message -or $script:stops -ne 1) { throw "Valid feed failed ($script:stops task stops) $message" }
            foreach ($name in $names) {
                $installed = [IO.File]::ReadAllBytes((Join-Path $InstallDir $name))
                $fixture = [IO.File]::ReadAllBytes((Join-Path $Feed $name))
                if ([Convert]::ToBase64String($installed) -cne [Convert]::ToBase64String($fixture)) {
                    throw "Wrong bytes for $name"
                }
            }
        } else {
            $expected = switch -Wildcard ($mode) {
                'missing-*' { 'Could not download' }
                'no-verifier' { 'verifier unavailable' }
                'bad-SHA256SUMS*' { 'signature INVALID' }
                default { 'checksum mismatch' }
            }
            if (-not $message -or $message -notlike "*$expected*" -or $script:stops) { throw "$mode expected '$expected' with no stops, got $script:stops stops, $message" }
            Assert-PriorFiles
        }
        if (Get-ChildItem -LiteralPath $root -Filter 'couchside-dl-*') { throw 'Staging directory left behind' }
        if (Get-ChildItem -Force -LiteralPath $InstallDir -Filter '.update-*') { throw 'Install scratch left behind' }
        Write-Host "PASS $mode"
    }
} finally {
    $env:TEMP = $originalTemp
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
