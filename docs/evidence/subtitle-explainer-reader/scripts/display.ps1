# Native window geometry for the subtitle-reader acceptance, at the OS level:
# window DPI and physical bounds, child-webview bounds, a screen capture (the
# compositor's own image, not one webview), closing a window the way the title
# bar does, moving between monitors, and a real per-monitor scale change.
#
# P/Invoke only; nothing is sent anywhere. The caller must be in the same
# interactive session as the app (it is: both are started by the acceptance).
param(
  [ValidateSet('info', 'capture', 'close', 'move', 'scale', 'probe', 'dialog')] [string]$Action = 'info',
  [string]$Title = '영상',
  [string]$Out,
  [string]$Device = 'DISPLAY2',
  [int]$X = 0,
  [int]$Y = 0,
  [int]$Rel = 1,
  # 0 finds the dialog without answering it; 6 is Yes and 7 is No.
  [int]$Button = 0
)

$ErrorActionPreference = 'Stop'
# Node reads stdout as UTF-8; the console code page would mangle Korean titles.
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Native {
  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct LUID { public uint LowPart; public int HighPart; }
  [StructLayout(LayoutKind.Sequential)] public struct PATH_SOURCE_INFO { public LUID adapterId; public uint id; public uint modeInfoIdx; public uint statusFlags; }
  [StructLayout(LayoutKind.Sequential)] public struct RATIONAL { public uint Numerator; public uint Denominator; }
  [StructLayout(LayoutKind.Sequential)] public struct PATH_TARGET_INFO {
    public LUID adapterId; public uint id; public uint modeInfoIdx; public uint outputTechnology;
    public uint rotation; public uint scaling; public RATIONAL refreshRate; public uint scanLineOrdering;
    public int targetAvailable; public uint statusFlags;
  }
  [StructLayout(LayoutKind.Sequential)] public struct PATH_INFO { public PATH_SOURCE_INFO sourceInfo; public PATH_TARGET_INFO targetInfo; public uint flags; }
  [StructLayout(LayoutKind.Sequential)] public struct DEVICE_INFO_HEADER { public int type; public uint size; public LUID adapterId; public uint id; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] public struct SOURCE_NAME { public DEVICE_INFO_HEADER header; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string viewGdiDeviceName; }
  [StructLayout(LayoutKind.Sequential)] public struct SCALE_GET { public DEVICE_INFO_HEADER header; public int minScaleRel; public int curScaleRel; public int maxScaleRel; }
  [StructLayout(LayoutKind.Sequential)] public struct SCALE_SET { public DEVICE_INFO_HEADER header; public int scaleRel; }

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr parent, EnumProc f, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern void SwitchToThisWindow(IntPtr h, bool altTab);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr processId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint attach, uint attachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("user32.dll")] public static extern int GetDisplayConfigBufferSizes(uint flags, out uint numPath, out uint numMode);
  [DllImport("user32.dll")] public static extern int QueryDisplayConfig(uint flags, ref uint numPath, [Out] PATH_INFO[] paths, ref uint numMode, [Out] IntPtr[] modes, IntPtr currentTopologyId);
  [DllImport("user32.dll")] public static extern int DisplayConfigGetDeviceInfo(ref SOURCE_NAME info);
  [DllImport("user32.dll")] public static extern int DisplayConfigGetDeviceInfo(ref SCALE_GET info);
  [DllImport("user32.dll")] public static extern int DisplayConfigSetDeviceInfo(ref SCALE_SET info);

  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

  public static IntPtr Find(string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      var s = new StringBuilder(512); GetWindowText(h, s, 512);
      if (s.ToString() == title) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  /// A message box by its window title: class #32770 is the dialog class.
  public static IntPtr FindDialog(string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((h, l) => {
      var s = new StringBuilder(512); GetWindowText(h, s, 512);
      if (s.ToString() == title && Class(h) == "#32770") { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
  public static bool ClickButton(IntPtr dialog, int id) {
    var b = GetDlgItem(dialog, id);
    if (b == IntPtr.Zero) return false;
    // A message box's modal loop may be waiting on this sender; a synchronous
    // BM_CLICK across processes can deadlock there, so post it and poll.
    return PostMessage(b, 0x00F5, IntPtr.Zero, IntPtr.Zero); // BM_CLICK
  }
  public static string Text(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  public static string Class(IntPtr h) { var s = new StringBuilder(256); GetClassName(h, s, 256); return s.ToString(); }
  public static RECT Bounds(IntPtr h) {
    RECT r;
    if (DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(RECT))) == 0 && r.Right > r.Left) return r;
    GetWindowRect(h, out r); return r;
  }
  public static MONITORINFO Monitor(IntPtr h) {
    var m = new MONITORINFO(); m.cbSize = Marshal.SizeOf(m);
    GetMonitorInfo(MonitorFromWindow(h, 2), ref m); return m;
  }
  public static List<object[]> Children(IntPtr parent) {
    var list = new List<object[]>();
    EnumChildWindows(parent, (h, l) => {
      var r = Bounds(h);
      list.Add(new object[] { (long)h, Class(h), IsWindowVisible(h), r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, (long)GetDpiForWindow(h) });
      return true;
    }, IntPtr.Zero);
    return list;
  }
  public static SCALE_GET[] Scales() {
    uint paths, modes;
    int err = GetDisplayConfigBufferSizes(2, out paths, out modes);
    if (err != 0) throw new Exception("scale buffer " + err);
    var p = new PATH_INFO[paths]; var m = new IntPtr[modes]; uint pn = paths, mn = modes;
    err = QueryDisplayConfig(2, ref pn, p, ref mn, m, IntPtr.Zero);
    if (err != 0) throw new Exception("scale query " + err);
    var all = new List<SCALE_GET>();
    for (int i = 0; i < pn; i++) {
      var name = new SOURCE_NAME();
      name.header.type = 1; name.header.size = (uint)Marshal.SizeOf(name);
      name.header.adapterId = p[i].sourceInfo.adapterId; name.header.id = p[i].sourceInfo.id;
      if (DisplayConfigGetDeviceInfo(ref name) != 0) continue;
      var get = new SCALE_GET();
      get.header.type = -3; get.header.size = (uint)Marshal.SizeOf(get);
      get.header.adapterId = p[i].sourceInfo.adapterId; get.header.id = p[i].sourceInfo.id;
      if (DisplayConfigGetDeviceInfo(ref get) != 0) continue;
      all.Add(get);
      // Keep the device name beside the scale in the same record.
      var boxed = get;
      ScalesNamed(name.viewGdiDeviceName, boxed);
    }
    return all.ToArray();
  }
  public static List<string> Named = new List<string>();
  static void ScalesNamed(string device, SCALE_GET s) { Named.Add(device + "|" + s.minScaleRel + "|" + s.curScaleRel + "|" + s.maxScaleRel); }
  public static int SetScale(string device, int rel) {
    uint paths, modes;
    if (GetDisplayConfigBufferSizes(2, out paths, out modes) != 0) return -1;
    var p = new PATH_INFO[paths]; var m = new IntPtr[modes]; uint pn = paths, mn = modes;
    if (QueryDisplayConfig(2, ref pn, p, ref mn, m, IntPtr.Zero) != 0) return -2;
    for (int i = 0; i < pn; i++) {
      var name = new SOURCE_NAME();
      name.header.type = 1; name.header.size = (uint)Marshal.SizeOf(name);
      name.header.adapterId = p[i].sourceInfo.adapterId; name.header.id = p[i].sourceInfo.id;
      if (DisplayConfigGetDeviceInfo(ref name) != 0) continue;
      if (!(name.viewGdiDeviceName ?? "").EndsWith(device)) continue;
      var set = new SCALE_SET();
      set.header.type = -4; set.header.size = (uint)Marshal.SizeOf(set);
      set.header.adapterId = p[i].sourceInfo.adapterId; set.header.id = p[i].sourceInfo.id;
      set.scaleRel = rel;
      return DisplayConfigSetDeviceInfo(ref set);
    }
    return -3;
  }
}
'@ -Language CSharp

[Native]::SetProcessDpiAwarenessContext([IntPtr](-4)) | Out-Null

function Get-Info([IntPtr]$h) {
  $b = [Native]::Bounds($h)
  $m = [Native]::Monitor($h)
  [ordered]@{
    hwnd = $h.ToInt64()
    title = [Native]::Text($h)
    visible = [Native]::IsWindowVisible($h)
    # Front even when one of its child webviews holds the focus.
    foreground = ([Native]::GetAncestor([Native]::GetForegroundWindow(), 2) -eq $h)
    dpi = [Native]::GetDpiForWindow($h)
    bounds = [ordered]@{ left = $b.Left; top = $b.Top; width = $b.Right - $b.Left; height = $b.Bottom - $b.Top }
    monitor = [ordered]@{ left = $m.rcMonitor.Left; top = $m.rcMonitor.Top; width = $m.rcMonitor.Right - $m.rcMonitor.Left; height = $m.rcMonitor.Bottom - $m.rcMonitor.Top }
    children = @([Native]::Children($h) | ForEach-Object { [ordered]@{ hwnd = $_[0]; class = $_[1]; visible = $_[2]; left = $_[3]; top = $_[4]; width = $_[5]; height = $_[6]; dpi = $_[7] } })
  }
}

# Windows refuses SetForegroundWindow to a background process. Attaching to the
# foreground thread's input queue and activating the window is the supported
# way in; SwitchToThisWindow and one Alt tap cover the cases the attach misses.
function Set-Front([IntPtr]$h) {
  $fg = [Native]::GetForegroundWindow()
  $fgThread = [Native]::GetWindowThreadProcessId($fg, [IntPtr]::Zero)
  $mine = [Native]::GetCurrentThreadId()
  $attached = [Native]::AttachThreadInput($mine, $fgThread, $true)
  [Native]::SetForegroundWindow($h) | Out-Null
  [Native]::BringWindowToTop($h) | Out-Null
  [Native]::SwitchToThisWindow($h, $true)
  if ($attached) { [Native]::AttachThreadInput($mine, $fgThread, $false) | Out-Null }
}
function Front-Root { [Native]::GetAncestor([Native]::GetForegroundWindow(), 2) }

$h = [Native]::Find($Title)
switch ($Action) {
  'scale' {
    $code = [Native]::SetScale($Device, $Rel)
    Start-Sleep -Milliseconds 1200
    [ordered]@{ device = $Device; requested = $Rel; result = $code } | ConvertTo-Json -Compress -Depth 5
  }
  'probe' {
    # A per-monitor-v2 window on the requested display: its DPI is the OS
    # effective DPI the app would see, not the caller's virtualized one.
    Add-Type -AssemblyName System.Windows.Forms
    $screen = [System.Windows.Forms.Screen]::AllScreens | Where-Object { $_.DeviceName.EndsWith($Device) } | Select-Object -First 1
    if (-not $screen) { throw "no screen $Device" }
    $f = New-Object System.Windows.Forms.Form
    $f.StartPosition = 'Manual'
    $f.Location = New-Object System.Drawing.Point (($screen.Bounds.X + 80), ($screen.Bounds.Y + 80))
    $f.Size = New-Object System.Drawing.Size 200, 120
    $f.Show()
    Start-Sleep -Milliseconds 400
    $dpi = [Native]::GetDpiForWindow($f.Handle)
    $f.Close()
    # A helper window reports the process's DPI awareness, which some
    # PowerShell versions fix in their manifest before this script can raise
    # it, so the window DPI alone no longer proves a per-monitor scale change.
    # Read the OS's own current scale for the display as well; the app's
    # window DPI and devicePixelRatio still have to follow on their own.
    [Native]::Scales() | Out-Null
    $named = [Native]::Named | Where-Object { $_ -like "*$Device|*" } | Select-Object -First 1
    $scale = if ($named) { [int](($named -split '\|')[2]) } else { $null }
    [ordered]@{ device = $Device; window_dpi = $dpi; scale_rel = $scale } | ConvertTo-Json -Compress
  }
  'dialog' {
    # The app-owned confirmation is a native message box: its Yes/No button is
    # clicked from outside the page, which is exactly what a page cannot do.
    $d = [Native]::FindDialog($Title)
    if ($d -eq [IntPtr]::Zero) { [ordered]@{ found = $false; title = $Title } | ConvertTo-Json -Compress; exit 0 }
    $clicked = $false
    if ($Button -ne 0) {
      $clicked = [Native]::ClickButton($d, $Button)
      Start-Sleep -Milliseconds 150
    }
    [ordered]@{ found = $true; button = $Button; clicked = $clicked; open = [Native]::IsWindow($d) } | ConvertTo-Json -Compress
  }
  default {
    if ($h -eq [IntPtr]::Zero) { [ordered]@{ found = $false; title = $Title } | ConvertTo-Json -Compress -Depth 5; exit 0 }
    switch ($Action) {
      'info' { Get-Info $h | ConvertTo-Json -Compress -Depth 6 }
      'close' {
        $posted = [Native]::PostMessage($h, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
        Start-Sleep -Milliseconds 600
        [ordered]@{ posted = $posted; window = (Get-Info $h) } | ConvertTo-Json -Compress -Depth 6
      }
      'move' {
        $ok = [Native]::SetWindowPos($h, [IntPtr]::Zero, $X, $Y, 0, 0, 0x0001 -bor 0x0004)
        Start-Sleep -Milliseconds 900
        [ordered]@{ moved = $ok; window = (Get-Info $h) } | ConvertTo-Json -Compress -Depth 6
      }
      'capture' {
        # The compositor copies whatever is on top, so the capture is only
        # evidence when this window is the foreground window: raise it, and
        # refuse the receipt if another window still covers it.
        [Native]::ShowWindow($h, 5) | Out-Null
        $topmost = 0x0001 -bor 0x0002 -bor 0x0040   # NOSIZE | NOMOVE | SHOWWINDOW
        Set-Front $h
        [Native]::SetWindowPos($h, [IntPtr](-1), 0, 0, 0, 0, $topmost) | Out-Null   # HWND_TOPMOST
        Start-Sleep -Milliseconds 600
        if ((Front-Root) -ne $h) {
          # A real key event ends the foreground lock, as a user's click would.
          [Native]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)   # VK_MENU down
          Set-Front $h
          [Native]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)   # VK_MENU up
          Start-Sleep -Milliseconds 400
        }
        $info = Get-Info $h
        $foregroundRoot = Front-Root
        try {
          if ([Native]::IsIconic($h)) { throw "the window is minimized" }
          if (-not $info.visible) { throw "the window is not visible" }
          if ($foregroundRoot -ne $h) {
            $fg = [Native]::GetForegroundWindow()
            throw "another window is in front: '$([Native]::Text($fg))' [$([Native]::Class($fg))] root $foregroundRoot, hwnd $($h.ToInt64())"
          }
          $b = $info.bounds
          $bmp = New-Object System.Drawing.Bitmap $b.width, $b.height
          $g = [System.Drawing.Graphics]::FromImage($bmp)
          $g.CopyFromScreen($b.left, $b.top, 0, 0, $bmp.Size)
          $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
          $g.Dispose(); $bmp.Dispose()
        } finally {
          [Native]::SetWindowPos($h, [IntPtr](-2), 0, 0, 0, 0, $topmost) | Out-Null   # HWND_NOTOPMOST
        }
        $sha = (Get-FileHash -Algorithm SHA256 -LiteralPath $Out).Hash.ToLowerInvariant()
        [ordered]@{ window = (Get-Info $h); foreground = $true; capture = $Out; sha256 = $sha } | ConvertTo-Json -Compress -Depth 6
      }
    }
  }
}
