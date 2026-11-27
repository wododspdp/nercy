# Создаёт ярлык «Операционный архитектор» на рабочем столе (иконка — шестерёнка)
# и пытается закрепить его на панели задач.
#
# Про закрепление честно: начиная с Windows 10 Microsoft убрал глагол «Pin to
# taskbar» из программно доступных, поэтому попытка может не сработать. Скрипт
# ПРОВЕРЯЕТ факт закрепления (наличие ярлыка в папке Taskband\Favorites) и говорит
# правду, а не «должно работать». Реестр Taskband и перезапуск explorer НЕ трогаем:
# это ломает открытые окна пользователя ради косметики.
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
  Выбор хоста. Порядок продиктован замером, а не вкусом.

  `Get-Command pwsh` на этой машине возвращает путь ВНУТРИ версионированной папки
  (…\WindowsApps\Microsoft.PowerShell_7.6.4.0_x64__…\pwsh.exe). Файл настоящий
  (301 КБ, не заглушка — верификатор ошибся, считая его нулевым), но при
  обновлении PowerShell номер версии в пути сменится и ярлык укажет в пустоту.
  Поэтому сначала ищем версионно-НЕЗАВИСИМЫЕ пути:
    1) MSI-установка %ProgramFiles%\PowerShell\7\pwsh.exe;
    2) app-execution alias %LOCALAPPDATA%\Microsoft\WindowsApps\pwsh.exe — он
       нулевого размера, но как цель ярлыка РАБОТАЕТ: проверено запуском, ярлык
       на него выполнил команду (PSVersion 7.6.4);
    3) то, что нашёл Get-Command — версионированный путь, лучше чем ничего;
    4) powershell.exe 5.1 — гарантированный фолбэк; кириллица в нём читается
       верно, потому что скрипты сохранены с BOM.

  Оператор `?.` здесь недопустим: он из PowerShell 7, а под 5.1 это ошибка
  РАЗБОРА — ветка деградации не смогла бы даже запуститься.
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

# ── попытка закрепления на панели задач
$pinDir = "$env:APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
$pinnedBefore = @(Get-ChildItem -LiteralPath $pinDir -Filter '*.lnk' -ErrorAction SilentlyContinue).Count

$verbUsed = $null
try {
  $shellApp = New-Object -ComObject Shell.Application
  $folder = $shellApp.Namespace($desktop)
  $item = $folder.ParseName([IO.Path]::GetFileName($lnk))
  # Имя глагола локализовано, поэтому ищем по обеим формам, а не по индексу.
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
