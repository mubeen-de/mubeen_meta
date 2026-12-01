# Run this script once as Administrator if tablets on Wi-Fi or PCs on Wired LAN
# cannot reach the POS server due to Windows Defender Firewall blocking Public/Private ports.

$ErrorActionPreference = "Stop"

Write-Host "Opening Windows Firewall ports 4444 (POS Web UI) and 4001 (API & WebSocket) for Wi-Fi and Wired LAN..." -ForegroundColor Cyan

$rules = @(
  @{ Name = "KapMeta POS Web UI (TCP 4444)"; Port = 4444 },
  @{ Name = "KapMeta POS API & Live Sync (TCP 4001)"; Port = 4001 }
)

foreach ($r in $rules) {
  $existing = Get-NetFirewallRule -DisplayName $r.Name -ErrorAction SilentlyContinue
  if ($existing) {
    Remove-NetFirewallRule -DisplayName $r.Name
  }
  New-NetFirewallRule `
    -DisplayName $r.Name `
    -Direction Inbound `
    -Action Allow `
    -Protocol TCP `
    -LocalPort $r.Port `
    -Profile Any `
    -Enabled True | Out-Null
  Write-Host "  [OK] Allowed $($r.Name) on all profiles (Private, Public, Domain)" -ForegroundColor Green
}

Write-Host "`nActive Server IP Addresses for Wi-Fi & Wired LAN devices:" -ForegroundColor Yellow
Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -ne "127.0.0.1" -and $_.IPAddress -notlike "169.254.*" } |
  Select-Object InterfaceAlias, IPAddress |
  Format-Table -AutoSize

Write-Host "Done! Devices on both Wi-Fi and Wired LAN can now connect using http://<IP>:4444 or http://$($env:COMPUTERNAME).local:4444" -ForegroundColor Green
