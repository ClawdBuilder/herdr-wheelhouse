# One bounded Windows power request for a visible Wheelhouse toolbar.
# The control renews the file every 30 seconds. A closed or crashed view
# cannot leave a permanent request, even if the host loses this process.
param(
    [Parameter(Mandatory)][string]$Lease,
    [Parameter(Mandatory)][string]$Session
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class WheelhousePower {
    [DllImport("kernel32.dll")]
    private static extern uint SetThreadExecutionState(uint state);

    public static void Apply(bool screen) {
        uint state = 0x80000001u | (screen ? 2u : 0u);
        if (SetThreadExecutionState(state) == 0)
            throw new InvalidOperationException("Windows rejected the power request.");
    }

    public static void Clear() {
        SetThreadExecutionState(0x80000000u);
    }
}
'@

$elapsed = [Diagnostics.Stopwatch]::StartNew()
$screen = $null
try {
    # Exit before the host's ten-minute command deadline. It can renew if still needed.
    while ($elapsed.Elapsed.TotalSeconds -lt 540) {
        $record = [IO.File]::ReadAllText($Lease) | ConvertFrom-Json
        if ($record.session -cne $Session -or $record.until -lt [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) { break }
        if ($screen -ne $record.screen) {
            $screen = [bool]$record.screen
            [WheelhousePower]::Apply($screen)
            [IO.File]::WriteAllText("$Lease.ready", $Session)
        }
        Start-Sleep -Milliseconds 1500
    }
} finally {
    [WheelhousePower]::Clear()
}
