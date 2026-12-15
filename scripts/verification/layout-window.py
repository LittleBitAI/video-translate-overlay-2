"""Resize only the launched app's visible top-level window, in physical pixels."""
import ctypes as ct
from ctypes import wintypes as win
import json
import sys
import time

pid, state = int(sys.argv[1]), sys.argv[2]
user = ct.WinDLL("user32", use_last_error=True)
user.SetProcessDpiAwarenessContext(ct.c_void_p(-4))
windows = []


@ct.WINFUNCTYPE(win.BOOL, win.HWND, win.LPARAM)
def collect(hwnd, _):
    owner = win.DWORD()
    user.GetWindowThreadProcessId(hwnd, ct.byref(owner))
    if owner.value == pid and user.IsWindowVisible(hwnd):
        title = ct.create_unicode_buffer(256)
        user.GetWindowTextW(hwnd, title, len(title))
        if title.value == "영상 번역 오버레이":
            windows.append(hwnd)
    return True


def rect(fn):
    box = win.RECT()
    if not fn(hwnd, ct.byref(box)):
        raise ct.WinError(ct.get_last_error())
    return [box.left, box.top, box.right - box.left, box.bottom - box.top]


user.EnumWindows(collect, 0)
hwnd, = windows
user.ShowWindow(hwnd, 3 if state == "maximized" else 9)
time.sleep(0.5)
if state != "maximized":
    width, height = (1280, 720) if state == "wide" else (1024, 760)
    outer = rect(user.GetWindowRect)
    client = rect(user.GetClientRect)
    if not user.SetWindowPos(hwnd, 0, 32, 32, width + outer[2] - client[2],
                             height + outer[3] - client[3], 0x14):
        raise ct.WinError(ct.get_last_error())
    time.sleep(0.5)
    assert rect(user.GetClientRect)[2:] == [width, height]

print(json.dumps(dict(pid=pid, hwnd=hwnd, maximized=bool(user.IsZoomed(hwnd)),
                      outer=rect(user.GetWindowRect), client=rect(user.GetClientRect)[2:],
                      dpi=user.GetDpiForWindow(hwnd))))
