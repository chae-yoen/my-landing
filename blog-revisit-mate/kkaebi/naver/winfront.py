"""윈도우: 깨비가 연 브라우저 창을 화면 맨 앞으로 꺼낸다.

윈도우는 '다른 프로그램이 갑자기 창을 앞으로 가져오는 것'을 막는다. 그래서 브라우저가 스스로 앞으로 나오려 하면
작업 표시줄만 깜빡이고 창은 깨비 프로그램 창 뒤에 숨어 '안 열린 것처럼' 보였다.
사용자가 깨비 창에서 [승인하고 등록하러 가기]를 누른 직후엔 깨비가 '맨 앞 프로그램'이라 다른 창을 앞으로 꺼낼 수 있다.
그래서 깨비가 직접 그 브라우저 창(깨비가 띄운 브라우저 것만)을 찾아서 앞으로 꺼낸다.

다른 운영체제에서는 아무것도 하지 않는다.
"""
from __future__ import annotations

import logging
import os
import sys

log = logging.getLogger(__name__)

_BROWSER_EXES = {"msedge.exe", "chrome.exe", "chromium.exe"}


def bring_to_front(bounds: dict | None = None) -> bool:
    """깨비가 띄운 브라우저의 사용자 창을 맨 앞으로. bounds: CDP 창 위치(left/top/width/height, 고를 때 참고)."""
    if sys.platform != "win32":
        return False
    try:
        return _bring(bounds)
    except Exception as e:  # 어떤 경우에도 프로그램을 멈추게 하지 않음
        log.debug("bring to front failed: %s", e)
        return False


def _bring(bounds: dict | None) -> bool:
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    # --- 깨비 프로그램이 띄운(자손) 브라우저 프로세스 찾기 ---
    class PROCESSENTRY32W(ctypes.Structure):
        _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD),
                    ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD),
                    ("pcPriClassBase", ctypes.c_long), ("dwFlags", wintypes.DWORD),
                    ("szExeFile", ctypes.c_wchar * 260)]

    kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    kernel32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

    snap = kernel32.CreateToolhelp32Snapshot(0x2, 0)  # TH32CS_SNAPPROCESS
    if not snap or snap == wintypes.HANDLE(-1).value:
        return False
    procs: list[tuple[int, int, str]] = []
    try:
        e = PROCESSENTRY32W()
        e.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        ok = kernel32.Process32FirstW(snap, ctypes.byref(e))
        while ok:
            procs.append((e.th32ProcessID, e.th32ParentProcessID, e.szExeFile.lower()))
            ok = kernel32.Process32NextW(snap, ctypes.byref(e))
    finally:
        kernel32.CloseHandle(snap)
    kids: dict[int, list[int]] = {}
    for pid, ppid, _exe in procs:
        if pid != ppid:
            kids.setdefault(ppid, []).append(pid)
    names = {pid: exe for pid, _pp, exe in procs}
    mine: set[int] = set()
    todo = [os.getpid()]
    while todo:
        p = todo.pop()
        for c in kids.get(p, []):
            if c not in mine:
                mine.add(c)
                todo.append(c)
    browsers = {p for p in mine if names.get(p) in _BROWSER_EXES}
    if not browsers:
        return False

    # --- 그 브라우저의 보이는 창들 ---
    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.GetWindowThreadProcessId.restype = wintypes.DWORD
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.IsIconic.argtypes = [wintypes.HWND]
    user32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    user32.GetWindow.restype = wintypes.HWND
    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    wins: list[int] = []

    def cb(hwnd, _lp):
        try:
            pid = wintypes.DWORD()
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value not in browsers or not user32.IsWindowVisible(hwnd):
                return True
            if user32.GetWindow(hwnd, 4):  # GW_OWNER: 팝업·말풍선 같은 딸린 창은 제외
                return True
            buf = ctypes.create_unicode_buffer(64)
            user32.GetClassNameW(hwnd, buf, 64)
            if buf.value == "Chrome_WidgetWin_1" and user32.GetWindowTextLengthW(hwnd) > 0:
                wins.append(hwnd)
        except Exception:
            pass
        return True

    user32.EnumWindows(WNDENUMPROC(cb), 0)
    if not wins:
        return False
    # 분석용 창은 접혀(최소화) 있으므로, 접히지 않은 창이 사용자 창. 여럿이면 위치가 가장 비슷한 창
    cand = [h for h in wins if not user32.IsIconic(h)] or wins
    target = cand[0]
    if len(cand) > 1 and bounds:
        try:
            user32.GetDpiForWindow.argtypes = [wintypes.HWND]
            user32.GetDpiForWindow.restype = wintypes.UINT
        except AttributeError:
            pass

        def dist(h):
            r = wintypes.RECT()
            user32.GetWindowRect(h, ctypes.byref(r))
            try:
                sc = (user32.GetDpiForWindow(h) or 96) / 96
            except Exception:
                sc = 1.0
            want = (bounds.get("left", 0), bounds.get("top", 0), bounds.get("width", 0), bounds.get("height", 0))
            best = None
            for s in (1.0, sc):
                got = (r.left / s, r.top / s, (r.right - r.left) / s, (r.bottom - r.top) / s)
                d = sum(abs(a - b) for a, b in zip(got, want))
                best = d if best is None else min(best, d)
            return best

        target = min(cand, key=dist)
    return _force_front(user32, kernel32, target)


def _force_front(user32, kernel32, hwnd) -> bool:
    import ctypes
    from ctypes import wintypes

    user32.GetForegroundWindow.restype = wintypes.HWND
    user32.SetForegroundWindow.argtypes = [wintypes.HWND]
    user32.BringWindowToTop.argtypes = [wintypes.HWND]
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    user32.SetWindowPos.argtypes = [wintypes.HWND, wintypes.HWND, ctypes.c_int, ctypes.c_int, ctypes.c_int,
                                    ctypes.c_int, wintypes.UINT]
    kernel32.GetCurrentThreadId.restype = wintypes.DWORD

    if user32.GetForegroundWindow() == hwnd:
        return True
    if user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, 9)  # SW_RESTORE
    me = kernel32.GetCurrentThreadId()
    fg = user32.GetForegroundWindow()
    fg_tid = user32.GetWindowThreadProcessId(fg, None) if fg else 0
    tgt_tid = user32.GetWindowThreadProcessId(hwnd, None)
    attached = []
    try:
        for t in {fg_tid, tgt_tid}:
            if t and t != me and user32.AttachThreadInput(me, t, True):
                attached.append(t)
        user32.AllowSetForegroundWindow(-1)  # ASFW_ANY
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
        flags = 0x0001 | 0x0002 | 0x0040  # SWP_NOSIZE | SWP_NOMOVE | SWP_SHOWWINDOW
        # 잠깐 '항상 위'로 올렸다가 바로 풀기: 다른 창 위로 확실히 올라오게(계속 위에 떠 있지는 않음)
        user32.SetWindowPos(hwnd, -1, 0, 0, 0, 0, flags)  # HWND_TOPMOST
        user32.SetWindowPos(hwnd, -2, 0, 0, 0, 0, flags)  # HWND_NOTOPMOST
    finally:
        for t in attached:
            user32.AttachThreadInput(me, t, False)
    if user32.GetForegroundWindow() == hwnd:
        return True
    # 그래도 안 되면: Alt 키를 한 번 눌렀다 뗀 것으로 쳐서(윈도우가 앞으로 꺼내기를 허락함) 다시 시도
    user32.keybd_event(0x12, 0, 0, 0)
    user32.keybd_event(0x12, 0, 0x0002, 0)
    user32.SetForegroundWindow(hwnd)
    return user32.GetForegroundWindow() == hwnd
