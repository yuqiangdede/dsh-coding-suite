# JSON lines over private pipes. Never interpret action arguments as script.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
Add-Type -TypeDefinition @"
using System;
using System.Threading;
using System.Runtime.InteropServices;
public static class EmergencyStop {
    [DllImport("user32.dll", SetLastError=true)]
    static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint msg, IntPtr first, IntPtr last,
        uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    public static void SelectAll(IntPtr control, uint expectedPid) {
        uint pid;
        IntPtr result;
        // EM_SETSEL is addressed to the verified editor, never to global focus.
        if (GetWindowThreadProcessId(control, out pid) == 0 || pid != expectedPid ||
            SendMessageTimeout(control, 0xB1, IntPtr.Zero, new IntPtr(-1), 2, 1000, out result) == IntPtr.Zero)
            throw new InvalidOperationException();
    }
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr destination, uint flags);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr h, int id, uint mods, uint vk);
    [DllImport("user32.dll")] static extern int GetMessage(IntPtr msg, IntPtr hwnd, uint min, uint max);
    public static void Start() {
        var thread = new Thread(() => {
            if (!RegisterHotKey(IntPtr.Zero, 1, 0x4003, 0x7B)) Environment.Exit(23);
            var msg = Marshal.AllocHGlobal(128);
            Console.WriteLine(@"{""ready"":true,""thread"":" + GetCurrentThreadId() + "}");
            while (GetMessage(msg, IntPtr.Zero, 0, 0) > 0) {
                if (Marshal.ReadInt32(msg, IntPtr.Size) == 0x312) Environment.Exit(24);
            }
            Environment.Exit(25);
        });
        thread.IsBackground = true;
        thread.Start();
    }
}
"@
[EmergencyStop]::Start()
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$condition = [System.Windows.Automation.Condition]::TrueCondition
$invoke = [System.Windows.Automation.InvokePattern]::Pattern
$value = [System.Windows.Automation.ValuePattern]::Pattern
function Read-WindowImage {
    if ($window.Current.Name -cne $title -or $window.Current.ProcessId -ne $ownerId) { throw 'changed' }
    $bounds = $window.Current.BoundingRectangle
    if ($bounds.Width -lt 1 -or $bounds.Height -lt 1 -or $bounds.Width * $bounds.Height -gt 9000000) { throw 'size' }
    Add-Type -AssemblyName System.Drawing
    $bitmap = [Drawing.Bitmap]::new([int]$bounds.Width,[int]$bounds.Height,[Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        $dc = $graphics.GetHdc()
        try {
            if (![EmergencyStop]::PrintWindow([IntPtr]$window.Current.NativeWindowHandle,$dc,2)) { throw 'capture' }
        } finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
        $stream = [IO.MemoryStream]::new()
        try {
            $bitmap.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
            if ($stream.Length -gt 4500000) { throw 'size' }
            return [Convert]::ToBase64String($stream.ToArray())
        } finally { $stream.Dispose() }
    } finally { $bitmap.Dispose() }
}
function Read-Controls {
    if ($window.Current.Name -cne $title -or $window.Current.ProcessId -ne $ownerId) { throw 'changed' }
    $items = $window.FindAll($scope::Descendants, $condition)
    $rows = @()
    foreach ($item in $items) {
        $info = $item.Current
        if ($info.IsPassword -or $info.ProcessId -ne $ownerId) { $script:canCapture = $false }
        if ($info.IsPassword -or $info.IsOffscreen -or !$info.IsEnabled -or $info.ProcessId -ne $ownerId) { continue }
        $kind = $info.ControlType.ProgrammaticName.Split('.')[-1]
        if ($kind -notin 'Edit','Button','Text','Document') { continue }
        $row = [ordered]@{ id = ($item.GetRuntimeId() -join '.'); kind = $kind; name = $info.Name.Substring(0,[Math]::Min(160,$info.Name.Length)) }
        $pattern = $null
        if ($kind -eq 'Button' -and $item.TryGetCurrentPattern($invoke,[ref]$pattern)) { $row.action = 'invoke' }
        if ($kind -in 'Edit','Document' -and $item.TryGetCurrentPattern($value,[ref]$pattern)) {
            $content = $pattern.Current.Value
            $row.value = $content.Substring(0,[Math]::Min(256,$content.Length))
            if (!$pattern.Current.IsReadOnly -and $content.Length -le 256) { $row.action = 'replace' }
        }
        $rows += $row
        $controls[$row.id] = $item
        if ($row.action -eq 'replace' -and $info.NativeWindowHandle -and $info.ClassName -match '^(Edit|RichEdit[A-Za-z0-9]+)$') {
            $shortcutId = $row.id + '.selectAll'
            $rows += [ordered]@{id=$shortcutId;kind='Shortcut';name=('Ctrl+A · ' + $row.name);action='invoke'}
            $controls[$shortcutId] = $item
        }
        if ($rows.Count -ge 60) { break }
    }
    return $rows
}
while ($null -ne ($line = [Console]::ReadLine())) {
    try {
        $request = ConvertFrom-Json -InputObject $line
        if (!$targets) {
            $targets = [Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
            $windows = $element::RootElement.FindAll($scope::Children,$condition)
            $titles = if ($request.titles) { $request.titles } else { $request.title }
            foreach ($name in $titles) {
                $found = @($windows | Where-Object { $_.Current.Name -ceq $name })
                if ($found.Count -ne 1) { throw 'window' }
                $targets.Add($name, @{ Window=$found[0]; Owner=$found[0].Current.ProcessId })
            }
        }
        if ($request.op -eq 'observe') {
            $title = $request.title
            $window = $targets[$title].Window
            $ownerId = $targets[$title].Owner
        } elseif ($request.title -cne $title) {
            throw 'wrong window'
        }
        $controls = @{}
        $canCapture = $request.vision -eq $true -and $request.op -eq 'observe' -and !$window.Current.IsPassword
        $rows = @(Read-Controls)
        if ($request.op -ne 'observe') {
            $before = ConvertTo-Json -InputObject $rows -Compress
            if (!$snapshot -or $snapshot -cne $before) { throw 'changed' }
            $row = @($rows | Where-Object { $_.id -ceq $request.id })
            if ($row.Count -ne 1 -or $row[0].action -cne $request.op) { throw 'changed' }
            $item = $controls[$request.id]
            $snapshot = $null
            if ($row[0].kind -eq 'Shortcut') {
                [EmergencyStop]::SelectAll([IntPtr]$item.Current.NativeWindowHandle,$ownerId)
            }
            elseif ($request.op -eq 'invoke') { $item.GetCurrentPattern($invoke).Invoke() }
            elseif ($request.op -eq 'replace') { $item.GetCurrentPattern($value).SetValue($request.text) }
            else { throw 'changed' }
            $rows = @(Read-Controls)
        }
        $snapshot = ConvertTo-Json -InputObject $rows -Compress
        $reply = @{ rows=$rows; pid=$ownerId }
        if ($canCapture -and $rows.Count -eq 0) {
            $png = Read-WindowImage
            if (@(Read-Controls).Count -eq 0 -and $canCapture) { $reply.png = $png }
            $png = $null
        }
        [Console]::WriteLine((ConvertTo-Json -InputObject $reply -Compress -Depth 5))
        $reply = $null
    } catch {
        $snapshot = $null
        [Console]::WriteLine('{"error":"target-or-result-unknown"}')
    }
}
