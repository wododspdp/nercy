# Starts the "Operations Architect" trainer in one action.
#
# Starts two processes and opens the browser:
#   - apps/proxy  (127.0.0.1:8790) — /api/llm for task generation and explanations;
#   - apps/web    (localhost:5180) — the application itself.
#
# Why exactly this way:
#   * the frontend calls the proxy by an ABSOLUTE address 127.0.0.1:8790
#     (apps/web/src/logic/llm-client.ts) and vite.config has no proxy routes — so
#     without the second process the app works, but task generation silently fails;
#   * the browser opens localhost, NOT 127.0.0.1: in this project the addresses are
#     not interchangeable (vite listens on localhost);
#   * if the port is already taken, the process is NOT started a second time, only
#     the browser opens: a double click on the shortcut must not multiply servers;
#   * stopping is strictly by the saved PIDs. Killing by name mask is not allowed:
#     `node` on the machine may belong to other tasks as well.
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

# ── Binding child processes to a Job Object.
#
# MEASUREMENT showed that the finally block is NOT ENOUGH: closing the window with
# the X button left both servers orphaned (ports 5180 and 8790 stayed held by node
# processes), and CloseMainWindow returned False — the window has no time to shut down.
#
# A job with the KILL_ON_JOB_CLOSE flag solves this at the OS level: when the owner
# process disappears for ANY reason (X button, taskkill /F, crash), the kernel closes
# the job and kills everything assigned to it. finally stays as the fast path.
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
  A taken port does not yet mean "our app is already running": a foreign process
  may sit there, and the browser would open it. So we ask the port itself: our vite
  serves HTML with a link to the application sources.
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
    # A missing key is not an error: the app computes and renders without the LLM. But
    # it must not be silent, otherwise "task generation does not work" looks like a bug.
    Write-Host '  [!] apps/proxy/.env отсутствует — генерация задач и разборы будут недоступны' -ForegroundColor Yellow
  }
  else {
    # The log is mandatory: without it "did NOT start" is 60 seconds of silence with no reason.
    $proxyLog = Join-Path $env:TEMP 'ops-architect-proxy.log'
    Write-Host "  [>] поднимаю прокси на :$ProxyPort ..." -NoNewline
    # The path is quoted: a space in the repository path used to split the argument
    # (`--dir C:\path with space\…` arrived as three separate arguments).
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
  # Without this a window started from the shortcut (-File without -NoExit) closed
  # instantly, and the user saw only a flash instead of the reason for the failure.
  Write-Host ''
  Write-Host "  ⛔ Не удалось запустить: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host '  Окно останется открытым — нажмите Enter, чтобы закрыть.' -ForegroundColor DarkGray
  [void](Read-Host)
}
finally {
  foreach ($proc in $started) {
    if ($null -ne $proc -and -not $proc.HasExited) {
      # /T — with the whole tree: pnpm starts node as a child; otherwise an orphan
      # keeps the port and the next start decides it is "already listening".
      & taskkill.exe /PID $proc.Id /T /F 2>$null | Out-Null
    }
  }
}
