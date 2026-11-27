# Запуск тренажёра «Операционный архитектор» одним действием.
#
# Поднимает два процесса и открывает браузер:
#   - apps/proxy  (127.0.0.1:8790) — /api/llm для генерации задач и разборов;
#   - apps/web    (localhost:5180) — само приложение.
#
# Почему именно так:
#   * фронт обращается к прокси по АБСОЛЮТНОМУ адресу 127.0.0.1:8790
#     (apps/web/src/logic/llm-client.ts), в vite.config прокси-роутов нет — значит
#     без второго процесса приложение работает, но генерация задач молча отваливается;
#   * браузер открывается на localhost, а НЕ на 127.0.0.1: в этом проекте адреса не
#     взаимозаменяемы (vite слушает localhost, ранее на этом уже спотыкались);
#   * если порт уже занят — процесс НЕ поднимается второй раз, просто открывается
#     браузер: двойной клик по ярлыку не должен плодить серверы;
#   * остановка — строго по сохранённым PID. Убивать по маске имени нельзя: `node`
#     на этой машине принадлежит и другим задачам.
param(
  [switch]$NoBrowser,
  [int]$WebPort = 5180,
  [int]$ProxyPort = 8790
)

$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path "$PSScriptRoot\..\..").Path
$pnpm = "$env:LOCALAPPDATA\pnpm\pnpm.exe"
if (-not (Test-Path $pnpm)) {
  $cmd = Get-Command pnpm -ErrorAction SilentlyContinue
  if ($null -eq $cmd) { throw "pnpm не найден. Установите pnpm или поправьте путь в start.ps1" }
  $pnpm = $cmd.Source
}

# ── Привязка дочерних процессов к Job Object.
#
# ЗАМЕР показал, что блока finally НЕДОСТАТОЧНО: закрытие окна крестиком оставило
# оба сервера сиротами (порты 5180 и 8790 остались заняты процессами node), а
# CloseMainWindow вернул False — окно не успевает отработать завершение.
#
# Job с флагом KILL_ON_JOB_CLOSE решает это на уровне ОС: когда процесс-владелец
# исчезает по ЛЮБОЙ причине (крестик, taskkill /F, падение), ядро закрывает job и
# убивает всё, что в него назначено. finally остаётся как быстрый путь.
Add-Type -ErrorAction SilentlyContinue @'
using System;
using System.Runtime.InteropServices;

public static class OpsJob {
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit;
    public long PerJobUserTimeLimit;
    public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize;
    public UIntPtr MaximumWorkingSetSize;
    public uint ActiveProcessLimit;
    public UIntPtr Affinity;
    public uint PriorityClass;
    public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IO_COUNTERS {
    public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
    public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
    public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit;
    public UIntPtr JobMemoryLimit;
    public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr CreateJobObject(IntPtr attrs, string name);
  [DllImport("kernel32.dll")]
  static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint len);
  [DllImport("kernel32.dll")]
  static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

  const int ExtendedLimitInformation = 9;
  const uint KillOnJobClose = 0x2000;

  static IntPtr _job = IntPtr.Zero;

  public static bool Create() {
    _job = CreateJobObject(IntPtr.Zero, null);
    if (_job == IntPtr.Zero) return false;
    var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    info.BasicLimitInformation.LimitFlags = KillOnJobClose;
    int size = Marshal.SizeOf(info);
    IntPtr p = Marshal.AllocHGlobal(size);
    try {
      Marshal.StructureToPtr(info, p, false);
      return SetInformationJobObject(_job, ExtendedLimitInformation, p, (uint)size);
    } finally { Marshal.FreeHGlobal(p); }
  }

  public static bool Assign(IntPtr processHandle) {
    if (_job == IntPtr.Zero) return false;
    return AssignProcessToJobObject(_job, processHandle);
  }
}
'@

$jobReady = $false
try { $jobReady = [OpsJob]::Create() } catch { $jobReady = $false }

function Test-Port { param([int]$Port)
  $c = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
  return $null -ne $c
}

<#
  Занятый порт ещё не значит «наше приложение уже работает»: там может сидеть
  чужой процесс, и тогда браузер откроется на него. Спрашиваем сам порт: наш vite
  отдаёт HTML со ссылкой на исходники приложения.
#>
function Test-OursOnPort { param([int]$Port, [string]$Marker)
  try {
    $r = Invoke-WebRequest -Uri "http://localhost:$Port/" -UseBasicParsing -TimeoutSec 4
    return ($r.StatusCode -eq 200) -and ($r.Content -match $Marker)
  } catch { return $false }
}

function Wait-Port { param([int]$Port, [int]$TimeoutSec = 90)
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
    if (Test-Port -Port $Port) { return $true }
    Start-Sleep -Milliseconds 400
  }
  return $false
}

if (-not (Test-Path -LiteralPath (Join-Path $repo 'node_modules'))) {
  throw "зависимости не установлены: выполните 'pnpm install' в $repo"
}

Write-Host ''
Write-Host '  Операционный архитектор — запуск' -ForegroundColor Cyan
Write-Host "  репозиторий: $repo" -ForegroundColor DarkGray
Write-Host ''

$started = @()
try {
  if (Test-Port -Port $ProxyPort) {
    Write-Host "  [=] прокси уже слушает :$ProxyPort — не поднимаю второй" -ForegroundColor DarkYellow
  }
  elseif (-not (Test-Path "$repo\apps\proxy\.env")) {
    # Отсутствие ключа — не ошибка: приложение считает и рисует без LLM. Но молчать
    # об этом нельзя, иначе «генерация задач не работает» выглядит как поломка.
    Write-Host '  [!] apps/proxy/.env отсутствует — генерация задач и разборы будут недоступны' -ForegroundColor Yellow
  }
  else {
    # Лог обязателен: без него «НЕ поднялся» — это 60 секунд тишины без причины.
    $proxyLog = Join-Path $env:TEMP 'ops-architect-proxy.log'
    Write-Host "  [>] поднимаю прокси на :$ProxyPort ..." -NoNewline
    # Путь берём в кавычки: пробел в пути репозитория разбивал аргумент на части
    # (`--dir C:\path with space\…` доезжало как три отдельных аргумента).
    $p = Start-Process -FilePath $pnpm -ArgumentList @('--dir', "`"$repo\apps\proxy`"", 'start') `
                       -WorkingDirectory $repo -PassThru -WindowStyle Hidden `
                       -RedirectStandardError $proxyLog
    $started += $p
    if ($jobReady) { [void][OpsJob]::Assign($p.Handle) }
    if (Wait-Port -Port $ProxyPort -TimeoutSec 60) { Write-Host ' готов' -ForegroundColor Green }
    else {
      Write-Host ' НЕ поднялся (приложение будет работать без LLM)' -ForegroundColor Yellow
      if (Test-Path -LiteralPath $proxyLog) {
        $tail = Get-Content -LiteralPath $proxyLog -Tail 3 -ErrorAction SilentlyContinue
        if ($tail) { foreach ($l in $tail) { Write-Host "      $l" -ForegroundColor DarkYellow } }
        Write-Host "      полный лог: $proxyLog" -ForegroundColor DarkGray
      }
    }
  }

  if (Test-Port -Port $WebPort) {
    if (Test-OursOnPort -Port $WebPort -Marker 'src/main.tsx|/@vite/client') {
      Write-Host "  [=] приложение уже слушает :$WebPort — не поднимаю второй" -ForegroundColor DarkYellow
    }
    else {
      $who = (Get-NetTCPConnection -State Listen -LocalPort $WebPort -ErrorAction SilentlyContinue |
              Select-Object -First 1).OwningProcess
      $nm = if ($who) { (Get-Process -Id $who -ErrorAction SilentlyContinue).ProcessName } else { '?' }
      throw "порт $WebPort занят ЧУЖИМ процессом ($nm, PID $who) — освободите порт или запустите с -WebPort <другой>"
    }
  }
  else {
    Write-Host "  [>] поднимаю приложение на :$WebPort ..." -NoNewline
    $w = Start-Process -FilePath $pnpm -ArgumentList @('--dir', "`"$repo\apps\web`"", 'dev') `
                       -WorkingDirectory $repo -PassThru -WindowStyle Hidden
    $started += $w
    if ($jobReady) { [void][OpsJob]::Assign($w.Handle) }
    if (Wait-Port -Port $WebPort -TimeoutSec 120) { Write-Host ' готов' -ForegroundColor Green }
    else { throw "приложение не поднялось на :$WebPort за 120 с" }
  }

  $url = "http://localhost:$WebPort/"
  if (-not $NoBrowser) { Start-Process $url | Out-Null }

  Write-Host ''
  Write-Host "  Открыто: $url" -ForegroundColor Cyan
  if ($started.Count -gt 0) {
    Write-Host '  Это окно ДЕРЖИТ серверы. Закройте его (или Ctrl+C), чтобы остановить.' -ForegroundColor DarkGray
    if (-not $jobReady) {
      Write-Host '  [!] Job Object недоступен: при закрытии крестиком серверы могут' -ForegroundColor Yellow
      Write-Host '      остаться на портах. Тогда останавливайте через Ctrl+C.' -ForegroundColor Yellow
    }
    Write-Host ''
    while ($true) { Start-Sleep -Seconds 3 }
  }
  else {
    Write-Host '  Серверы были уже запущены — это окно можно закрыть, они продолжат работать.' -ForegroundColor DarkGray
    Start-Sleep -Seconds 4
  }
}
catch {
  # Без этого окно, запущенное ярлыком (-File без -NoExit), закрывалось мгновенно,
  # и человек видел лишь моргнувший экран вместо причины отказа.
  Write-Host ''
  Write-Host "  ⛔ Не удалось запустить: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host '  Окно останется открытым — нажмите Enter, чтобы закрыть.' -ForegroundColor DarkGray
  [void](Read-Host)
}
finally {
  foreach ($proc in $started) {
    if ($null -ne $proc -and -not $proc.HasExited) {
      # /T — вместе с деревом: pnpm запускает node дочерним, иначе останется сирота,
      # держащая порт, и следующий запуск решит, что «уже слушает».
      & taskkill.exe /PID $proc.Id /T /F 2>$null | Out-Null
    }
  }
}
