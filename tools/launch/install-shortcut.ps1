# Creates the «Операционный архитектор» shortcut on the desktop (gear icon)
# and tries to pin it to the taskbar.
#
# About pinning, honestly: starting with Windows 10 Microsoft removed the "Pin to
# taskbar" verb from the programmatically available ones, so the attempt may fail.
# The script CHECKS whether pinning happened (the shortcut is present in the
# Taskband\Favorites folder) and tells the truth instead of "should work". The
# Taskband registry and an explorer restart are NOT touched: that breaks the user's
# open windows for the sake of cosmetics.
param(
  [switch]$NoPin
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$ico = "$PSScriptRoot\gear.ico"
$start = "$PSScriptRoot\start.ps1"
foreach ($f in @($ico, $start)) {
  if (-not (Test-Path $f)) { throw "нет файла $f (иконку создаёт make-icon.ps1)" }
}

$desktop = [Environment]::GetFolderPath('Desktop')
$lnk = Join-Path $desktop 'Операционный архитектор.lnk'

<#
  Choosing the host. The order comes from measurement, not taste.

  `Get-Command pwsh` may return a path INSIDE a versioned folder
  (…\WindowsApps\Microsoft.PowerShell_7.6.4.0_x64__…\pwsh.exe). The file is real
  (301 KB, not a stub), but when PowerShell is updated the version number in the
  path changes and the shortcut points nowhere.
  So version-INDEPENDENT paths are tried first:
    1) the MSI install %ProgramFiles%\PowerShell\7\pwsh.exe;
    2) the app-execution alias %LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe — it
       has zero size but WORKS as a shortcut target: verified by running it, a
       shortcut to it executed a command (PSVersion 7.6.4);
    3) whatever Get-Command found — a versioned path, better than nothing;
    4) powershell.exe 5.1 — the guaranteed fallback; it reads Cyrillic correctly
       because the scripts are saved with a BOM.

  The `?.` operator is not allowed here: it is from PowerShell 7, and under 5.1 it
  is a PARSE error — the fallback branch could not even start.
#>
$candidates = @(
  (Join-Path $env:ProgramFiles 'PowerShell\7\pwsh.exe'),
  (Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\pwsh.exe')
)
$fromPath = Get-Command pwsh -ErrorAction SilentlyContinue
if ($null -ne $fromPath) { $candidates += $fromPath.Source }
$candidates += (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe')

$hostExe = $null
foreach ($c in $candidates) {
  if (-not [string]::IsNullOrEmpty($c) -and (Test-Path -LiteralPath $c)) { $hostExe = $c; break }
}
if ([string]::IsNullOrEmpty($hostExe)) { throw 'не найден ни pwsh, ни powershell.exe' }

$shell = New-Object -ComObject WScript.Shell
$sc = $shell.CreateShortcut($lnk)
$sc.TargetPath = $hostExe
$sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$start`""
$sc.WorkingDirectory = $repo
$sc.IconLocation = "$ico,0"
$sc.Description = 'Тренажёр операционного проектирования: поднимает приложение и открывает браузер'
$sc.WindowStyle = 1
$sc.Save()

if (-not (Test-Path $lnk)) { throw 'ярлык не создан' }
Write-Output "ЯРЛЫК: $lnk"
Write-Output "  цель: $hostExe"
Write-Output "  иконка: $ico"

if ($NoPin) { return }

# ── attempt to pin to the taskbar
$pinDir = "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
$pinnedBefore = @(Get-ChildItem -LiteralPath $pinDir -Filter '*.lnk' -ErrorAction SilentlyContinue).Count

$verbUsed = $null
try {
  $shellApp = New-Object -ComObject Shell.Application
  $folder = $shellApp.Namespace($desktop)
  $item = $folder.ParseName([IO.Path]::GetFileName($lnk))
  # The verb name is localised, so it is matched in both forms, not by index.
  foreach ($v in $item.Verbs()) {
    $n = $v.Name -replace '&', ''
    if ($n -match 'панел[иь] задач' -or $n -match 'taskbar') { $verbUsed = $n; $v.DoIt(); break }
  }
}
catch { $verbUsed = $null }

Start-Sleep -Milliseconds 800
$pinnedAfter = @(Get-ChildItem -LiteralPath $pinDir -Filter '*.lnk' -ErrorAction SilentlyContinue).Count
$ourPin = Test-Path (Join-Path $pinDir ([IO.Path]::GetFileName($lnk)))

if ($ourPin) {
  Write-Output "ЗАКРЕПЛЕНО на панели задач (глагол: $verbUsed)"
}
else {
  Write-Output 'НЕ ЗАКРЕПЛЕНО автоматически.'
  Write-Output "  доступный глагол: $(if ($verbUsed) { $verbUsed } else { 'отсутствует — Windows его не отдаёт программам' })"
  Write-Output "  закреплений в папке: было $pinnedBefore, стало $pinnedAfter"
  Write-Output '  сделайте вручную: правый клик по ярлыку на рабочем столе → «Закрепить на панели задач»'
  Write-Output '  (или перетащите ярлык на панель мышью)'
}
