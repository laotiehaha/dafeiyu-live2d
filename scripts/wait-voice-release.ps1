param([switch]$Visual)
$ErrorActionPreference = 'Stop'
$modifier = if ($Visual) { 0x12 } else { 0x10 }
Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
public static class PetVoiceKey {
    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int key);
}
'@
$deadline = [DateTime]::UtcNow.AddSeconds(30)
while ([DateTime]::UtcNow -lt $deadline) {
    foreach ($key in 0x11, $modifier, 0x20) {
        if ([PetVoiceKey]::GetAsyncKeyState($key) -ge 0) { exit 0 }
    }
    Start-Sleep -Milliseconds 30
}
