@echo off
setlocal EnableDelayedExpansion
title KapMeta POS - LAN & Wi-Fi (Tablet / TV) Network Setup
cd /d "%~dp0"

echo =======================================================================
echo       KAPMETA POS - LAN ^& WLAN ACCESS SETUP (TABLETS ^& KITCHEN TVs)
echo =======================================================================
echo.

net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [PROMPT] Requesting Administrator privileges to configure Windows Firewall...
    echo Set UAC = CreateObject^("Shell.Application"^) > "%temp%\elevate_lan.vbs"
    echo UAC.ShellExecute "cmd.exe", "/c """"%~f0""""", "", "runas", 1 >> "%temp%\elevate_lan.vbs"
    cscript //nologo "%temp%\elevate_lan.vbs"
    del "%temp%\elevate_lan.vbs" 2>nul
    exit /b
)

echo [1/3] Opening Windows Firewall Inbound Ports (80, 4001, 4444, 4445) for LAN ^& Wi-Fi...
netsh advfirewall firewall delete rule name="KapMeta POS LAN Access" >nul 2>&1
netsh advfirewall firewall add rule name="KapMeta POS LAN Access" dir=in action=allow protocol=TCP localport=80,4001,4444,4445 profile=private,domain,public remoteip=LocalSubnet >nul

netsh advfirewall firewall delete rule name="KapMeta POS NodeJS Runtime" >nul 2>&1
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" (
    netsh advfirewall firewall add rule name="KapMeta POS NodeJS Runtime" dir=in action=allow program="%LOCALAPPDATA%\Programs\nodejs\node.exe" enable=yes profile=private,domain,public >nul
)

echo [2/3] Checking Wireless (WLAN) service status...
sc query wlansvc | findstr /i "RUNNING" >nul 2>&1
if %errorlevel% neq 0 (
    echo [NOTE] WLAN AutoConfig service is not running on this PC (Ethernet LAN active).
    echo        Tablets ^& TVs on the same Wi-Fi router can still connect via the LAN IP below.
) else (
    echo [OK] WLAN AutoConfig service is active.
)

echo.
echo [3/3] Active Network IPv4 Addresses and Tablet / Kitchen TV URLs:
echo -----------------------------------------------------------------------
powershell -NoProfile -Command "$ips = Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notmatch 'vEthernet|WSL|Loopback' }; foreach ($ip in $ips) { $addr = $ip.IPAddress; Write-Host ('Adapter: ' + $ip.InterfaceAlias + '  ->  IP: ' + $addr); Write-Host ('  * Cashier POS       : http://' + $addr + ':4444/'); Write-Host ('  * Waiter Tablet     : http://' + $addr + ':4444/waiter'); Write-Host ('  * KOT Master TV     : http://' + $addr + ':4444/kitchen'); Write-Host ('  * TV 1 (Chinese)    : http://' + $addr + ':4444/kitchen?station=chinese'); Write-Host ('  * TV 2 (Cafe)       : http://' + $addr + ':4444/kitchen?station=cafe'); Write-Host ('  * TV 3 (Indian)     : http://' + $addr + ':4444/kitchen?station=indian'); Write-Host ('  * TV 4 (South)      : http://' + $addr + ':4444/kitchen?station=south'); Write-Host ('  * Admin Panel       : http://' + $addr + ':4444/admin'); Write-Host '' }"
echo -----------------------------------------------------------------------
echo [DONE] Windows Firewall configured! You can now connect from Tablets and TVs.
echo.
pause
