param(
    [Parameter(Mandatory)][uint32]$AppProcessId,
    [Parameter(Mandatory)][guid]$Product,
    [Parameter(Mandatory)][string]$Marker
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class VerificationMsiDialog {
    private delegate bool WindowVisitor(IntPtr window, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowVisitor callback, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr window, WindowVisitor callback, IntPtr context);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int capacity);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int capacity);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern int GetDlgCtrlID(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, StringBuilder value, uint flags, uint timeout, out IntPtr result);

    private static string ControlText(IntPtr window) {
        var text = new StringBuilder(256);
        IntPtr result;
        SendMessageTimeout(window, 0x000D, new IntPtr(text.Capacity), text, 2, 250, out result);
        return text.ToString();
    }

    public static bool Confirm(uint process) {
        bool accepted = false;
        EnumWindows((window, unused) => {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != process || !IsWindowVisible(window)) return true;
            var windowClass = new StringBuilder(64);
            GetClassName(window, windowClass, windowClass.Capacity);
            if (windowClass.ToString() != "#32770") return true;
            EnumChildWindows(window, (button, unusedChild) => {
                GetClassName(button, windowClass, windowClass.Capacity);
                if (windowClass.ToString() != "Button" || !IsWindowEnabled(button) || !IsWindowVisible(button)) return true;
                if (!string.Equals(ControlText(button).Replace("&", "").Trim(), "Yes", StringComparison.OrdinalIgnoreCase)) return true;
                accepted = PostMessage(window, 0x0111, new IntPtr(GetDlgCtrlID(button)), button);
                return !accepted;
            }, IntPtr.Zero);
            return !accepted;
        }, IntPtr.Zero);
        return accepted;
    }

    public static string Describe(uint process) {
        var details = new StringBuilder();
        EnumWindows((window, unused) => {
            uint owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != process) return true;
            var windowClass = new StringBuilder(64);
            var title = new StringBuilder(128);
            GetClassName(window, windowClass, windowClass.Capacity);
            GetWindowText(window, title, title.Capacity);
            details.AppendFormat(" [{0} {1} visible={2} child IDs:", windowClass, title, IsWindowVisible(window));
            EnumChildWindows(window, (child, unusedChild) => {
                details.AppendFormat(" {0}={1}", GetDlgCtrlID(child), ControlText(child));
                return true;
            }, IntPtr.Zero);
            details.Append(']');
            return true;
        }, IntPtr.Zero);
        return details.ToString();
    }
}
'@
$productCode = [regex]::Escape($Product.ToString('B'))
$deadline = [Diagnostics.Stopwatch]::StartNew()
while ($deadline.Elapsed.TotalSeconds -lt 25) {
    if (!(Test-Path -LiteralPath $Marker -PathType Leaf)) { return }
    $installers = @(Get-CimInstance Win32_Process -Filter "Name='msiexec.exe' AND ParentProcessId=$AppProcessId")
    foreach ($installer in $installers) {
        if ($installer.CommandLine -match ('(?i)\s/x\s+"?' + $productCode + '"?(?:\s|$)') -and
            [VerificationMsiDialog]::Confirm($installer.ProcessId)) {
            'PASS confirmed the Windows Installer prompt for the exact disposable product'
            return
        }
    }
    Start-Sleep -Milliseconds 200
}
foreach ($installer in $installers) {
    $matchesProduct = $installer.CommandLine -match $productCode
    $windows = if ($matchesProduct) { [VerificationMsiDialog]::Describe($installer.ProcessId) }
    Write-Host "MSI PID $($installer.ProcessId) parent $($installer.ParentProcessId) app $AppProcessId session $($installer.SessionId) exact fixture $matchesProduct$windows"
}
throw 'Could not confirm the Windows Installer dialog for the disposable product.'
