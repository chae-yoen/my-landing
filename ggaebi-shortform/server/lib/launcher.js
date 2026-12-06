// 바로 열기: 바탕화면·시작 메뉴 바로가기 + PC를 켤 때 자동 실행
// - 윈도우: 바로가기(.lnk)는 scripts/open-ggaebi.vbs를 창 없이 실행 → 꺼져 있으면 켜고 사이트를 연다.
//           자동 실행은 시작프로그램 폴더의 작은 VBScript가 같은 파일을 /background로 실행한다.
// - 맥: 자동 실행은 로그인 항목(LaunchAgent). 바로가기는 브라우저 즐겨찾기로 안내.
// 사용자가 환경 설정에서 자동 실행을 끄면(autoLaunchOptOut) start 파일이 다시 켜지 않는다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');
const WIN = process.platform === 'win32';
const MAC = process.platform === 'darwin';
const APP_NAME = '깨비 숏폼 메이커';

const startupFile = () => (WIN && process.env.APPDATA ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'ggaebi-shortform-maker.vbs') : null);
const macAgent = () => (MAC ? path.join(os.homedir(), 'Library', 'LaunchAgents', 'com.ggaebi.shortform.plist') : null);

export const launcherSupport = () => ({ autoLaunch: WIN || MAC, shortcut: WIN });

export function autoLaunchOn() {
  const f = startupFile() || macAgent();
  return f ? fs.existsSync(f) : null;
}

/** 시작프로그램용 VBScript 내용 (한글 경로가 깨지지 않게 UTF-16 LE로 저장해야 함) */
export function startupVbs(root = ROOT) {
  const q = (x) => x.replace(/"/g, '""');
  return [
    "' 깨비의 AI 숏폼 메이커 - 윈도우를 켤 때 창 없이 자동 실행 (깨비 환경 설정에서 끌 수 있어요)",
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Run "wscript.exe ""${q(path.join(root, 'scripts', 'open-ggaebi.vbs'))}"" /background", 0, False`,
    '',
  ].join('\r\n');
}

/** 맥 로그인 항목 plist */
export function macPlist(root = ROOT, nodeBin = process.execPath) {
  const x = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.ggaebi.shortform</string>
  <key>ProgramArguments</key><array><string>${x(nodeBin)}</string><string>${x(path.join(root, 'server', 'index.js'))}</string></array>
  <key>WorkingDirectory</key><string>${x(root)}</string>
  <key>EnvironmentVariables</key><dict><key>GGAEBI_BACKGROUND</key><string>1</string><key>PATH</key><string>${x(path.dirname(nodeBin))}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
</dict></plist>
`;
}

export function setAutoLaunch(on) {
  if (WIN) {
    const f = startupFile();
    if (!f) throw new Error('시작프로그램 폴더를 찾지 못했어요');
    if (on) {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(startupVbs(), 'utf16le')]));
    } else if (fs.existsSync(f)) fs.unlinkSync(f);
    return autoLaunchOn();
  }
  if (MAC) {
    const f = macAgent();
    if (on) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, macPlist()); } else if (fs.existsSync(f)) fs.unlinkSync(f);
    return autoLaunchOn();
  }
  throw new Error('PC를 켤 때 자동 실행은 윈도우와 맥에서만 지원해요');
}

/** 바탕화면·시작 메뉴 바로가기를 만드는 PowerShell 스크립트 (한글 이름도 안전하게 -EncodedCommand로 전달) */
export function shortcutPowerShell(root = ROOT) {
  const s = (x) => `'${String(x).replace(/'/g, "''")}'`;
  const vbs = path.join(root, 'scripts', 'open-ggaebi.vbs');
  const ico = path.join(root, 'web', 'public', 'ggaebi.ico');
  return `$ErrorActionPreference = 'Stop'
$sh = New-Object -ComObject WScript.Shell
foreach ($dir in @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))) {
  if (-not $dir) { continue }
  $lnk = $sh.CreateShortcut((Join-Path $dir ${s(`${APP_NAME}.lnk`)}))
  $lnk.TargetPath = (Join-Path $env:WINDIR 'System32\\wscript.exe')
  $lnk.Arguments = '"' + ${s(vbs)} + '"'
  $lnk.WorkingDirectory = ${s(root)}
  $lnk.IconLocation = ${s(ico)} + ',0'
  $lnk.Description = '깨비의 AI 숏폼 메이커 열기 (꺼져 있으면 켜고 사이트를 열어요)'
  $lnk.Save()
}
Write-Output ([Environment]::GetFolderPath('Desktop'))`;
}

export function createShortcuts() {
  if (!WIN) throw new Error('바로가기 아이콘 만들기는 윈도우에서만 지원해요. 브라우저 즐겨찾기에 주소를 추가해 주세요.');
  const enc = Buffer.from(shortcutPowerShell(), 'utf16le').toString('base64');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return { desktop: out.trim().split(/\r?\n/).pop() };
}

export function shortcutExists() {
  if (!WIN) return null;
  const home = os.homedir();
  // 바탕화면 위치는 OneDrive 등으로 바뀔 수 있어 흔한 위치만 빠르게 확인
  const cands = [path.join(home, 'Desktop'), path.join(home, 'OneDrive', 'Desktop'), path.join(home, 'OneDrive', '바탕 화면'), path.join(home, '바탕 화면')];
  if (process.env.APPDATA) cands.push(path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'));
  return cands.some((d) => fs.existsSync(path.join(d, `${APP_NAME}.lnk`)));
}
