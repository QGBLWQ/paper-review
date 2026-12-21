param(
  [string]$PdfPath = ""
)

$ErrorActionPreference = "SilentlyContinue"
$Port = 3917
$BaseUrl = "http://127.0.0.1:$Port"
$AppDir = $PSScriptRoot

function Test-ServerUp {
  try {
    $r = Invoke-WebRequest -Uri "$BaseUrl/api/health" -TimeoutSec 1 -UseBasicParsing
    return ($r.StatusCode -eq 200)
  } catch {
    return $false
  }
}

if (-not (Test-ServerUp)) {
  Start-Process -FilePath "node" `
    -ArgumentList "server.mjs" `
    -WorkingDirectory $AppDir `
    -WindowStyle Hidden
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 150
    if (Test-ServerUp) { break }
  }
}

$TargetUrl = $BaseUrl
if ($PdfPath -and (Test-Path $PdfPath)) {
  $FullPdf = (Resolve-Path $PdfPath).Path
  $Encoded = [System.Uri]::EscapeDataString($FullPdf)
  $TargetUrl = "$BaseUrl/?pdf=$Encoded"
}

$Browsers = @(
  "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)

$Browser = $Browsers | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($Browser) {
  Start-Process -FilePath $Browser -ArgumentList "--app=$TargetUrl", "--window-size=1420,920"
} else {
  Start-Process $TargetUrl
}
