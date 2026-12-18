# 깨비 블로그 메이트 - GitHub에서 최신 버전 받아서 업데이트 (.env 와 작성한 글은 그대로)
$ErrorActionPreference = 'Stop'
$url = 'https://github.com/chae-yoen/my-landing/archive/refs/heads/claude/hopeful-carson-nq3t9r.zip'
$app = Split-Path $PSScriptRoot -Parent
$tmp = Join-Path $env:TEMP 'ggaebi-blog-mate-update'

Write-Host '  [1/4] 최신 버전 받는 중...'
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $tmp | Out-Null
$zip = Join-Path $tmp 'latest.zip'
Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
Expand-Archive -Path $zip -DestinationPath $tmp -Force
$src = Get-ChildItem -Path $tmp -Directory | Where-Object { $_.Name -like 'my-landing-*' } | Select-Object -First 1
$newApp = Join-Path $src.FullName 'blog-mate'
if (-not (Test-Path (Join-Path $newApp 'package.json'))) { throw '받은 파일에서 blog-mate 폴더를 찾지 못했어요' }

Write-Host '  [2/4] 서버 끄는 중...'
& (Join-Path $PSScriptRoot 'stop.bat') | Out-Null

Write-Host '  [3/4] 새 파일로 바꾸는 중 (.env 는 그대로 둬요)...'
robocopy $newApp $app /E /XD node_modules dist .naver-profile /XF .env /NFL /NDL /NJH /NJS | Out-Null
if ($LASTEXITCODE -ge 8) { throw "파일 복사 실패 (robocopy $LASTEXITCODE)" }

Write-Host '  [4/4] 설치하고 화면 파일 만드는 중...'
Push-Location $app
npm install
if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'npm install 실패' }
npm run build
if ($LASTEXITCODE -ne 0) { Pop-Location; throw 'npm run build 실패' }
Pop-Location
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
Write-Host ''
Write-Host '  업데이트 완료! 바탕화면 아이콘을 눌러 주세요'
