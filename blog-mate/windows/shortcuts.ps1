param([ValidateSet('install','remove')][string]$Action = 'install')
# 깨비의 AI 블로그 메이트 - 바탕화면 아이콘 + 윈도우 시작 시 자동 실행 바로가기
$ErrorActionPreference = 'Stop'
$name     = '깨비 블로그 메이트'
$launcher = Join-Path $PSScriptRoot 'start.vbs'
$wscript  = Join-Path $env:WINDIR 'System32\wscript.exe'
$desktop  = [Environment]::GetFolderPath('Desktop')
$startup  = [Environment]::GetFolderPath('Startup')
$desktopLnk = Join-Path $desktop "$name.lnk"
$startupLnk = Join-Path $startup "$name (자동 실행).lnk"

if ($Action -eq 'remove') {
  Remove-Item $desktopLnk, $startupLnk -ErrorAction SilentlyContinue
  Write-Host '  바로가기를 지웠어요'
  exit 0
}

$shell = New-Object -ComObject WScript.Shell
function New-Link($path, $arguments, $description) {
  $lnk = $shell.CreateShortcut($path)
  $lnk.TargetPath = $wscript
  $lnk.Arguments = $arguments
  $lnk.WorkingDirectory = $PSScriptRoot
  $lnk.Description = $description
  $lnk.IconLocation = "$env:WINDIR\System32\shell32.dll,13"
  $lnk.Save()
}
New-Link $desktopLnk "`"$launcher`"" '깨비의 AI 블로그 메이트 열기'
New-Link $startupLnk "`"$launcher`" /silent" '윈도우 시작 시 블로그 메이트 서버 자동 실행'
Write-Host "  바탕화면 아이콘: $desktopLnk"
Write-Host "  자동 실행: $startupLnk"
