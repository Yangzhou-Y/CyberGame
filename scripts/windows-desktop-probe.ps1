param(
    [Parameter(Mandatory)][int]$AppPid,
    [Parameter(Mandatory)][ValidateSet('state','window-state','window-bounds','zoom-state','minimize','restore','close','tray-click','tray-registration','login-entry','shell-state','wait-shell')][string]$Action
)
$ErrorActionPreference = 'Stop'
if ($Action -eq 'login-entry') {
    $value = [Microsoft.Win32.Registry]::GetValue('HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run','com.nexus.optimize',$null)
    if ($null -ne $value) { $value }
    return
}
if (-not ('NexusDesktopProbe' -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class NexusDesktopProbe {
    private delegate bool WindowVisitor(IntPtr hwnd, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowVisitor callback, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr hwnd, WindowVisitor callback, IntPtr context);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int length);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool IsZoomed(IntPtr hwnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindow(string className, string name);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr previous, string className, string name);
    public static IntPtr Taskbar() { return FindWindow("Shell_TrayWnd", null); }
    public static string DescribeTaskbar() {
        var details = new List<string>();
        IntPtr taskbar = Taskbar();
        if (taskbar == IntPtr.Zero) return "missing";
        details.Add(IsWindowVisible(taskbar) ? "taskbar visible" : "taskbar hidden");
        EnumChildWindows(taskbar, (window, unused) => {
            var windowClass = new StringBuilder(64);
            var title = new StringBuilder(128);
            GetClassName(window, windowClass, windowClass.Capacity);
            GetWindowText(window, title, title.Capacity);
            details.Add(windowClass + "=" + title + ":" + IsWindowVisible(window));
            return details.Count < 28;
        }, IntPtr.Zero);
        return string.Join("; ", details);
    }

    public static bool OpenClassicOverflow() {
        IntPtr notificationArea = FindWindowEx(Taskbar(), IntPtr.Zero, "TrayNotifyWnd", null);
        if (notificationArea == IntPtr.Zero) return false;
        var button = FindWindowEx(notificationArea, IntPtr.Zero, "Button", null);
        if (button == IntPtr.Zero || FindWindowEx(notificationArea, button, "Button", null) != IntPtr.Zero) return false;
        return PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero);
    }
    [DllImport("user32.dll", SetLastError = true)] private static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wparam, IntPtr lparam);
    [StructLayout(LayoutKind.Sequential)] private struct IconId {
        public uint size;
        public IntPtr window;
        public uint id;
        public Guid guid;
    }
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct Point { public int x, y; }
    [StructLayout(LayoutKind.Sequential)] private struct MonitorInfo { public int size; public Rect screen, work; public int flags; }
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr window, int flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] private static extern bool GetClientRect(IntPtr window, out Rect client);
    [DllImport("user32.dll")] private static extern bool ClientToScreen(IntPtr window, ref Point point);
    private static string Bounds(IntPtr window) {
        // Use physical pixels for both rectangles. Invisible resize borders are not client content.
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4)); // Per-monitor aware V2
        if (previous == IntPtr.Zero) throw new InvalidOperationException("Could not enable per-monitor DPI");
        try {
            var info = new MonitorInfo { size = Marshal.SizeOf<MonitorInfo>() };
            var origin = new Point();
            if (!GetMonitorInfo(MonitorFromWindow(window, 2), ref info) ||
                !GetClientRect(window, out Rect client) || !ClientToScreen(window, ref origin))
                throw new InvalidOperationException("Could not read native window geometry");
            return string.Join(" ", origin.x, origin.y, client.right, client.bottom,
                info.work.left, info.work.top, info.work.right, info.work.bottom);
        } finally {
            SetThreadDpiAwarenessContext(previous);
        }
    }
    [DllImport("shell32.dll")] private static extern int Shell_NotifyIconGetRect(ref IconId identifier, out Rect rectangle);
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NotifyIconData {
        public uint size;
        public IntPtr window;
        public uint id, flags, callback;
        public IntPtr icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string tooltip;
        public uint state, stateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string info;
        public uint timeout;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string infoTitle;
        public uint infoFlags;
        public Guid guid;
        public IntPtr balloonIcon;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern bool Shell_NotifyIcon(uint message, ref NotifyIconData data);

    private static string IconRegistration(IntPtr tray) {
        var identifier = new IconId { size = (uint)Marshal.SizeOf(typeof(IconId)), window = tray };
        var notification = new NotifyIconData {
            size = (uint)Marshal.SizeOf(typeof(NotifyIconData)), window = tray, flags = 4, tooltip = "CyberGame"
        };
        for (uint id = 0; id < 4; id++) {
            identifier.id = id;
            if (Shell_NotifyIconGetRect(ref identifier, out Rect rectangle) == 0) return "has-screen-rectangle";
            notification.id = id;
            if (Shell_NotifyIcon(1, ref notification)) return "registered-without-screen-rectangle";
        }
        return "not-registered";
    }

    public static string Invoke(uint pid, string action) {
        if (action == "shell-state" || action == "wait-shell") {
            var timeout = System.Diagnostics.Stopwatch.StartNew();
            do {
                if (Taskbar() != IntPtr.Zero) return "taskbar";
                if (action == "shell-state") break;
                System.Threading.Thread.Sleep(200);
            } while (timeout.Elapsed.TotalSeconds < 20);
            return "no-taskbar";
        }
        IntPtr main = IntPtr.Zero, tray = IntPtr.Zero;
        EnumWindows((hwnd, unused) => {
            GetWindowThreadProcessId(hwnd, out uint owner);
            if (owner != pid) return true;
            var text = new StringBuilder(256);
            GetClassName(hwnd, text, text.Capacity);
            if (text.ToString() == "tray_icon_app") tray = hwnd;
            GetWindowText(hwnd, text, text.Capacity);
            if (text.ToString() == "CyberGame") main = hwnd;
            return true;
        }, IntPtr.Zero);
        if (main == IntPtr.Zero) throw new InvalidOperationException("Main window missing");
        if (action == "window-bounds") return Bounds(main);
        if (action == "tray-registration") return tray == IntPtr.Zero ? "no-tray-window" : IconRegistration(tray);
        if (action == "zoom-state") return IsZoomed(main) ? "maximized" : "normal";
        if (action == "state" || action == "window-state") {
            string state = !IsWindowVisible(main) ? "hidden" : IsIconic(main) ? "minimized" : "visible";
            if (action == "window-state") return state;
            return state
                + (tray == IntPtr.Zero ? " no-tray-window" : IconRegistration(tray) != "not-registered" ? " tray-icon" : " tray-window");
        }
        if (action == "tray-click" && (tray == IntPtr.Zero || IconRegistration(tray) == "not-registered"))
            throw new InvalidOperationException("Explorer could not resolve the tray icon");
        // Post the same callback as Explorer sends for a tray left-button release.
        bool posted = action == "minimize" ? PostMessage(main, 0x0112, new IntPtr(0xf020), IntPtr.Zero)
                    : action == "restore" ? PostMessage(main, 0x0112, new IntPtr(0xf120), IntPtr.Zero)
                    : action == "close" ? PostMessage(main, 0x0010, IntPtr.Zero, IntPtr.Zero)
                    : PostMessage(tray, 6002, IntPtr.Zero, new IntPtr(0x0202));
        if (!posted) throw new System.ComponentModel.Win32Exception();
        return "posted";
    }
}
'@
}
if ($Action -eq 'tray-click' -and [NexusDesktopProbe]::Invoke($AppPid,'tray-registration') -eq 'registered-without-screen-rectangle') {
    Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
    $taskbar = [System.Windows.Automation.AutomationElement]::FromHandle([NexusDesktopProbe]::Taskbar())
    $buttonType = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)
    $buttons = $taskbar.FindAll([System.Windows.Automation.TreeScope]::Descendants,$buttonType)
    $overflow = $buttons | Where-Object { $_.Current.Name -match '^(Show hidden icons|显示隐藏的图标)$' } | Select-Object -First 1
    if ($overflow) {
        $overflow.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    } elseif (![NexusDesktopProbe]::OpenClassicOverflow()) {
        throw "Explorer's overflow button was not found. $([NexusDesktopProbe]::DescribeTaskbar())"
    }
    for ($attempt = 0; $attempt -lt 25; $attempt++) {
        if ([NexusDesktopProbe]::Invoke($AppPid,'tray-registration') -eq 'has-screen-rectangle') { break }
        Start-Sleep -Milliseconds 200
    }
    if ([NexusDesktopProbe]::Invoke($AppPid,'tray-registration') -ne 'has-screen-rectangle') {
        throw "Explorer opened the overflow controls but did not expose the CyberGame icon position. $([NexusDesktopProbe]::DescribeTaskbar())"
    }
}
[NexusDesktopProbe]::Invoke($AppPid, $Action)
