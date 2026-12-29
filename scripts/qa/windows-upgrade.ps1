# QA-only: use node scripts/qa/windows-upgrade.mjs, never a personal Windows host.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$OldSetup, [Parameter(Mandatory)][string]$NewSetup,
      [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$CandidateSha,
      [Parameter(Mandatory)][ValidatePattern('^\d+\.\d+\.\d+$')][string]$Version,
      [Parameter(Mandatory)][ValidateSet('currentuser','allusers')][string]$Scope, [switch]$ManualNoHelperQA)
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitProcess -or
    $env:COINY_DISPOSABLE_QA -ne 'fresh-offline-windows-vm') { throw 'Disposable x64 Windows VM required.' }
if ((Get-CimInstance Win32_ComputerSystem).Model -notmatch 'Virtual|VMware|KVM|QEMU|HVM') { throw 'Refusing a non-VM host.' }
if (@([Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() | Where-Object {
    $_.OperationalStatus -eq 'Up' -and $_.NetworkInterfaceType -ne 'Loopback' }).Count -ne 0) { throw 'Disconnect the disposable guest from all networks first.' }
if (-not [Environment]::UserInteractive) { throw 'An interactive disposable Windows desktop is required.' }
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (($Scope -eq 'allusers') -ne $admin) { throw 'Use an elevated shell for allusers; a non-elevated shell for currentuser.' }
# Recheck pins inside this entry point too; never execute arbitrary paths from the registry.
$oldPin = '6820794b15e9cecb7d47ac8e52d97e5eaa9e0ec8772b398824fc2d2774736054'
if ((Get-Item -LiteralPath $OldSetup).Length -ne 119395909 -or (Get-FileHash -LiteralPath $OldSetup).Hash -ne $oldPin -or
    $CandidateSha -eq $oldPin -or (Get-FileHash -LiteralPath $NewSetup).Hash -ne $CandidateSha -or [version]$Version -le [version]'1.20.97') { throw 'Installer identity/version mismatch.' }
if ($ManualNoHelperQA) {
    $sign = Get-AuthenticodeSignature -LiteralPath $NewSetup
    if ($sign.Status -ne 'NotSigned' -or $null -ne $sign.SignerCertificate) { throw 'Expected explicitly unsigned manual QA candidate.' }
}
$guid = 'a4e8c80e-80f2-571c-8caf-7e6f8201fead'
$reg = "Software\$guid"; $arp = "Software\Microsoft\Windows\CurrentVersion\Uninstall\$guid"
$hives = @('HKCU:', 'HKLM:'); $hive = if ($Scope -eq 'allusers') {'HKLM:'} else {'HKCU:'}
$destBase = if ($Scope -eq 'allusers') {$env:ProgramFiles} else {$env:LOCALAPPDATA}
$dir = Join-Path $destBase ('Coiny QA ' + [guid]::NewGuid().ToString('N'))
$exe = Join-Path $dir 'Coiny.exe'; $uninstaller = Join-Path $dir 'Uninstall Coiny.exe'
$pkg = Join-Path $dir 'resources\app.asar'; $profilePaths = @('Coiny','coingram-chat') | ForEach-Object {Join-Path $env:APPDATA $_}
$cache = Join-Path $env:LOCALAPPDATA 'coingram-chat-updater\installer.exe'
$folders = if ($Scope -eq 'allusers') {@('CommonDesktopDirectory','CommonPrograms')} else {@('DesktopDirectory','Programs')}
$allLinks = @('DesktopDirectory','Programs','CommonDesktopDirectory','CommonPrograms') | ForEach-Object {Join-Path ([Environment]::GetFolderPath($_)) 'Coiny.lnk'}
foreach ($h in $hives) { foreach ($k in @($reg,$arp)) { if (Test-Path -LiteralPath "$h\$k") {throw 'Registry is not pristine.'} } }
foreach ($p in @($dir,$cache) + @($profilePaths) + @($allLinks)) { if (Test-Path -LiteralPath $p) {throw 'Non-pristine Coiny install/profile/shortcut.'} }
if (Get-Process -Name Coiny -ErrorAction SilentlyContinue) {throw 'Existing Coiny process.'}
function Run-Installer($file, $argvLine) {
    $p = Start-Process -FilePath $file -ArgumentList $argvLine -PassThru
    if (-not $p.WaitForExit(150000) -or $p.ExitCode -ne 0) {throw 'Installer timed out or failed; discard VM.'}
}
function Check-Install($v, $setupSha, [bool]$manualCandidate) {
    if (-not (Test-Path -LiteralPath $pkg -PathType Leaf) -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Missing installed payload.' }
    & node (Join-Path $PSScriptRoot 'windows-upgrade.mjs') --check-asar $pkg $v
    if ($LASTEXITCODE -ne 0) {throw 'Installed app.asar version/identity verification failed.'}
    if ($manualCandidate) {
        & node (Join-Path $PSScriptRoot 'windows-upgrade.mjs') --check-installed-manual-no-helper-qa $dir $v
        if ($LASTEXITCODE -ne 0) {throw 'Installed manual QA must match the pinned config, omit the old helper and carry the manual release link.'}
    } else {
        & node (Join-Path $PSScriptRoot 'windows-upgrade.mjs') --check-installed-updater $dir
        if ($LASTEXITCODE -ne 0) {throw 'Installed historical fixture helper or configuration differs.'}
    }
    if ((Get-ItemPropertyValue -LiteralPath "$hive\$reg" -Name InstallLocation) -ne $dir) {throw 'Custom installation path changed.'}
    $other = if ($hive -eq 'HKCU:') {'HKLM:'} else {'HKCU:'}
    if ((Test-Path -LiteralPath "$other\$reg") -or (Test-Path -LiteralPath "$other\$arp")) {throw 'Wrong or duplicated install scope.'}
    $entry = Get-ItemProperty -LiteralPath "$hive\$arp"
    if ($entry.DisplayVersion -ne $v -or $entry.QuietUninstallString -ne ('"{0}" /{1} /S' -f $uninstaller,$Scope)) {throw 'Uninstall registration mismatch.'}
    # Legacy NSIS's updater cache is per-user even when the install is machine-wide.
    if (-not (Test-Path -LiteralPath $cache -PathType Leaf) -or (Get-FileHash -LiteralPath $cache -Algorithm SHA256).Hash -ne $setupSha) {throw 'Installer updater-cache identity mismatch.'}
    $ws = New-Object -ComObject WScript.Shell; $shell = New-Object -ComObject Shell.Application
    foreach ($f in $folders) {
        $folder = [Environment]::GetFolderPath($f); $lnk = Join-Path $folder 'Coiny.lnk'
        if (-not (Test-Path -LiteralPath $lnk) -or $ws.CreateShortcut($lnk).TargetPath -ne $exe) {throw 'Shortcut missing or target changed.'}
        if ($shell.Namespace($folder).ParseName('Coiny.lnk').ExtendedProperty('System.AppUserModel.ID') -ne 'com.coingram.chat') {throw 'AppUserModelID changed.'}
    }
}
function Launch-Offline {
    $p = Start-Process -FilePath $exe -PassThru
    try {
        for ($i=0; $i -lt 100; $i++) {
            $p.Refresh(); if ($p.HasExited) {throw 'Installed app exited before a window opened.'}
            if ($p.MainWindowHandle -ne 0) {break}; Start-Sleep -Milliseconds 250
        }
        if ($p.MainWindowHandle -eq 0) {throw 'Installed app did not open a window.'}
        # Identify the profile actually in use, not merely a folder that survived an upgrade.
        for ($i=0; $i -lt 80; $i++) {
            $inUse = @($profilePaths | Where-Object {
                $lock = Join-Path $_ 'Local Storage\leveldb\LOCK'
                if (Test-Path -LiteralPath $lock) {
                    $stream = $null
                    try { $stream = [IO.File]::Open($lock,'Open','ReadWrite','ReadWrite'); $stream.Lock(0,1); $stream.Unlock(0,1); $false }
                    catch [IO.IOException] { $true } finally { if ($null -ne $stream) { $stream.Dispose() } }
                }
            })
            if ($inUse.Count -eq 1) {return $inUse[0]}; Start-Sleep -Milliseconds 250
        }
        throw 'Could not prove a unique active application profile.'
    } finally {
        if (-not $p.HasExited) { [void]$p.CloseMainWindow(); if (-not $p.WaitForExit(15000)) {throw 'App failed to close; discard VM.'} }
    }
}
# /D is NSIS's unquoted final argument; deliberately contains spaces.
Run-Installer $OldSetup "/S /$Scope /D=$dir"
Check-Install '1.20.97' $oldPin $false; $oldPayload = (Get-FileHash -LiteralPath $pkg).Hash
$profile = Launch-Offline; $marker = Join-Path $profile 'coiny-upgrade-qa.txt'; $nonce=[guid]::NewGuid().ToString('N')
[IO.File]::WriteAllText($marker,$nonce)
# No /D: discover the already-installed path rather than hiding a migration bug.
Run-Installer $NewSetup "/S /$Scope"
Check-Install $Version $CandidateSha $ManualNoHelperQA.IsPresent
if ((Get-FileHash -LiteralPath $pkg).Hash -eq $oldPayload) { throw 'Candidate did not replace the application payload.' }
& node (Join-Path $PSScriptRoot '..\verify-electron-fuses.mjs') $exe
if ($LASTEXITCODE -ne 0) {throw 'Installed executable fuse check failed.'}
if ((Launch-Offline) -ne $profile -or [IO.File]::ReadAllText($marker) -ne $nonce) {throw 'Application profile did not survive.'}
Run-Installer $uninstaller "/$Scope /S"
# NSIS may delegate cleanup to a child process. Check eventual state, not just exit code.
for ($i=0; $i -lt 100; $i++) {
    $left = @(@($exe,$uninstaller,$pkg) + @($allLinks) + @("$hive\$reg","$hive\$arp") | Where-Object {Test-Path -LiteralPath $_})
    if ($left.Count -eq 0) {break}; Start-Sleep -Milliseconds 250
}
if ($left.Count -ne 0 -or [IO.File]::ReadAllText($marker) -ne $nonce) {throw 'Uninstall left application state or removed profile.'}
& node (Join-Path $PSScriptRoot 'windows-upgrade.mjs') --check-install-removed $dir
if ($LASTEXITCODE -ne 0) {throw 'Uninstall left installation directory entries.'}
Write-Output "Verified legacy-to-$Version installed upgrade, profile and removal in $Scope scope. Discard this disposable VM."
