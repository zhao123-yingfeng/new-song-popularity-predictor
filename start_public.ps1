param([switch]$NoBrowser)

$ErrorActionPreference = "Continue"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function Test-Server {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:8000/api/health" -TimeoutSec 2
    return $r.StatusCode -eq 200
  } catch {
    return $false
  }
}

function Wait-TunnelUrl {
  param([string[]]$Files, [string]$Pattern, [int]$Seconds, [System.Diagnostics.Process]$Proc)
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    foreach ($f in $Files) {
      if (Test-Path $f) {
        $text = Get-Content $f -Raw -ErrorAction SilentlyContinue
        if ($text) {
          $m = [regex]::Match($text, $Pattern)
          if ($m.Success) { return $m.Value }
        }
      }
    }
    if ($Proc -and $Proc.HasExited) { break }
  }
  return $null
}

function Test-PublicUrl {
  param([string]$Url)
  for ($i = 0; $i -lt 8; $i++) {
    try {
      $r = Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/health" -TimeoutSec 6
      if ($r.StatusCode -eq 200) { return $true }
    } catch {}
    Start-Sleep -Seconds 1
  }
  return $false
}

$serverProc = $null
$startedServer = $false

if (-not (Test-Server)) {
  Write-Host "正在启动本地网站服务，请稍候..." -ForegroundColor Yellow
  $py = Join-Path $Root ".venv\Scripts\python.exe"
  if (-not (Test-Path $py)) {
    Write-Host "未找到 .venv 虚拟环境，请先确认项目目录完整。" -ForegroundColor Red
    Read-Host "按回车退出"
    exit 1
  }
  $serverProc = Start-Process -FilePath $py -ArgumentList @("-m", "uvicorn", "backend.app.main:app", "--host", "127.0.0.1", "--port", "8000") -WorkingDirectory $Root -WindowStyle Hidden -PassThru
  $startedServer = $true
  $ok = $false
  for ($i = 0; $i -lt 45; $i++) {
    Start-Sleep -Seconds 1
    if (Test-Server) { $ok = $true; break }
    if ($serverProc.HasExited) { break }
  }
  if (-not $ok) {
    Write-Host "网站服务启动失败，请先双击 start.bat 检查是否能正常运行。" -ForegroundColor Red
    if ($serverProc -and -not $serverProc.HasExited) { Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue }
    Read-Host "按回车退出"
    exit 1
  }
}
Write-Host "本地服务已就绪：http://127.0.0.1:8000" -ForegroundColor Green

$tunnelProc = $null
$publicUrl = $null
$provider = $null

# 1) 优先使用 Tunnelmole（无提示页，直接打开网站）
$tmEntry = Join-Path $Root "tools\tunnelmole\node_modules\tunnelmole\dist\bin\tunnelmole.js"
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ((Test-Path $tmEntry) -and $nodeCmd) {
  Write-Host "正在生成公网访问链接..." -ForegroundColor Yellow
  $tmHome = Join-Path $Root "tools\tunnel-home"
  New-Item -ItemType Directory -Force -Path $tmHome | Out-Null
  $tmOut = Join-Path $env:TEMP "newsong_tm_out.log"
  $tmErr = Join-Path $env:TEMP "newsong_tm_err.log"
  Remove-Item $tmOut, $tmErr -ErrorAction SilentlyContinue
  $oldProfile = $env:USERPROFILE
  $oldHome = $env:HOME
  $env:USERPROFILE = $tmHome
  $env:HOME = $tmHome
  try {
    $tunnelProc = Start-Process -FilePath $nodeCmd.Source -ArgumentList "`"$tmEntry`" 8000" -WorkingDirectory $Root -RedirectStandardOutput $tmOut -RedirectStandardError $tmErr -PassThru -WindowStyle Hidden
  } finally {
    $env:USERPROFILE = $oldProfile
    $env:HOME = $oldHome
  }
  $publicUrl = Wait-TunnelUrl -Files @($tmOut, $tmErr) -Pattern "https://[a-zA-Z0-9-]+\.tunnelmole\.net" -Seconds 20 -Proc $tunnelProc
  if ($publicUrl) {
    $provider = "tunnelmole"
  } else {
    if ($tunnelProc -and -not $tunnelProc.HasExited) { Stop-Process -Id $tunnelProc.Id -Force -ErrorAction SilentlyContinue }
    $tunnelProc = $null
  }
}

# 2) 备用通道：Serveo（系统自带 ssh 即可）
if (-not $publicUrl) {
  $sshCmd = Get-Command ssh -ErrorAction SilentlyContinue
  if ($sshCmd) {
    Write-Host "正在切换备用公网通道..." -ForegroundColor Yellow
    $svOut = Join-Path $env:TEMP "newsong_sv_out.log"
    $svErr = Join-Path $env:TEMP "newsong_sv_err.log"
    Remove-Item $svOut, $svErr -ErrorAction SilentlyContinue
    $tunnelProc = Start-Process -FilePath $sshCmd.Source -ArgumentList @("-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=NUL", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=30", "-o", "ServerAliveCountMax=3", "-R", "80:127.0.0.1:8000", "serveo.net") -RedirectStandardOutput $svOut -RedirectStandardError $svErr -PassThru -WindowStyle Hidden
    $publicUrl = Wait-TunnelUrl -Files @($svOut, $svErr) -Pattern "https://[a-zA-Z0-9-]+\.(?:serveousercontent\.com|serveo\.net)" -Seconds 25 -Proc $tunnelProc
    if ($publicUrl) {
      $provider = "serveo"
    } else {
      if ($tunnelProc -and -not $tunnelProc.HasExited) { Stop-Process -Id $tunnelProc.Id -Force -ErrorAction SilentlyContinue }
      $tunnelProc = $null
    }
  }
}

if (-not $publicUrl) {
  Write-Host "公网链接生成失败，请检查网络后重试；也可以先用 start.bat 在本机展示。" -ForegroundColor Red
  if ($startedServer -and $serverProc -and -not $serverProc.HasExited) { Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue }
  Read-Host "按回车退出"
  exit 1
}

$verified = Test-PublicUrl -Url $publicUrl
try { Set-Clipboard -Value $publicUrl } catch {}

Write-Host ""
Write-Host "==============================================================" -ForegroundColor DarkGray
Write-Host "  公网访问链接（已自动复制到剪贴板）" -ForegroundColor Green
Write-Host "  $publicUrl" -ForegroundColor White
Write-Host "==============================================================" -ForegroundColor DarkGray
if ($verified) {
  Write-Host "公网连通性检测：正常" -ForegroundColor Green
} else {
  Write-Host "公网连通性检测：暂未返回（链接刚生成时可能需要稍等几秒再打开）" -ForegroundColor Yellow
}
Write-Host "教室电脑或手机浏览器直接打开上面的链接即可展示。" -ForegroundColor Cyan
if ($provider -eq "serveo") {
  Write-Host "提示：首次打开若出现 Serveo 的安全提示页，点击 Continue to Site 即可进入。" -ForegroundColor Yellow
}
Write-Host "请保持本窗口开启（可最小化）；关闭窗口或按 Ctrl+C 后，公网链接失效。"
Write-Host ""
if (-not $NoBrowser) {
  try { Start-Process $publicUrl } catch {}
}

try {
  Wait-Process -Id $tunnelProc.Id
  Write-Host "公网通道已关闭。" -ForegroundColor Yellow
} finally {
  if ($tunnelProc -and -not $tunnelProc.HasExited) { Stop-Process -Id $tunnelProc.Id -Force -ErrorAction SilentlyContinue }
  if ($startedServer -and $serverProc -and -not $serverProc.HasExited) { Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue }
}
Read-Host "按回车退出"
