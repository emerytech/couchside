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
function Stop-AgentTask { $script:stops++ }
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
    $modes = @('ok', 'no-verifier')
    foreach ($asset in ($names + @('SHA256SUMS', 'SHA256SUMS.sig'))) {
        $modes += @("missing-$asset", "bad-$asset")
    }
    foreach ($mode in $modes) {
        foreach ($name in $names) { [IO.File]::WriteAllText((Join-Path $InstallDir $name),'prior') }
        $script:stops = 0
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
        if ($mode -eq 'ok') {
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
            foreach ($name in $names) {
                if ([IO.File]::ReadAllText((Join-Path $InstallDir $name)) -ne 'prior') { throw "Changed previous $name" }
            }
        }
        if (Get-ChildItem -LiteralPath $root -Filter 'couchside-dl-*') { throw 'Staging directory left behind' }
        Write-Host "PASS $mode"
    }
} finally {
    $env:TEMP = $originalTemp
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
