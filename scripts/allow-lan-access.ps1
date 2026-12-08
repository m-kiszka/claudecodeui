# Lets other devices on a private network (a phone, another app, a VPN) reach
# this CloudCLI fork, and keeps Windows from blocking it again.
#
#   powershell -ExecutionPolicy Bypass -File scripts\allow-lan-access.ps1 [-Port 3001]
#
# Windows asks whether a new node.exe may accept connections the first time it
# listens - after every Node upgrade, since nvm puts each version in its own
# folder. Dismissing that prompt adds "Block" rules for that node.exe, and a
# block rule wins over any allow rule, so the app silently stops answering on
# the network while the port and address stay the same. This script, for the
# private profile only:
#   1. removes inbound block rules for the node.exe that runs CloudCLI,
#   2. allows that node.exe, so Windows does not ask (and block) again,
#   3. makes sure the port is allowed.
# Public networks are left untouched. Relaunches itself as administrator.

param(
    [int]$Port = 3001,
    # Set on the elevated relaunch, whose window would otherwise close at once.
    [switch]$PauseAtEnd
)

$ErrorActionPreference = 'Stop'

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host 'Firewall rules need administrator rights; asking Windows to elevate...'
    $arguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "`"$PSCommandPath`"", '-Port', $Port, '-PauseAtEnd')
    Start-Process powershell -Verb RunAs -ArgumentList $arguments -Wait
    exit
}

# nvm and similar tools reach Node through a link; the firewall matches the
# file it points to, so that is the path the rules must name.
$node = (& node -p "require('fs').realpathSync(process.execPath)").Trim()
if (-not $node -or -not (Test-Path $node)) {
    throw 'Could not locate node.exe; is Node on PATH?'
}
Write-Host "Node: $node"

$nodeRules = @(Get-NetFirewallApplicationFilter -Program $node -ErrorAction SilentlyContinue | Get-NetFirewallRule)

# 1. Inbound block rules that cover the private profile ("Any" included).
$blocking = $nodeRules | Where-Object {
    $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' -and
    ($_.Profile -eq 'Any' -or ($_.Profile.ToString() -split ',\s*') -contains 'Private')
}
foreach ($rule in $blocking) {
    Write-Host "Removing block rule: $($rule.DisplayName) [$($rule.Profile)]"
    $rule | Remove-NetFirewallRule
}
if (-not $blocking) {
    Write-Host 'No block rule for this Node on private networks.'
}

# 2. An allow rule for this node.exe, so its first listen raises no prompt.
$allowName = "CloudCLI Node ($node)"
if (-not (Get-NetFirewallRule -DisplayName $allowName -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $allowName -Direction Inbound -Action Allow -Program $node -Profile Private | Out-Null
    Write-Host "Added allow rule: $allowName"
}

# 3. The port itself, kept as one rule however often this runs.
$portRuleName = "CloudCLI port $Port"
if (-not (Get-NetFirewallRule -DisplayName $portRuleName -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -DisplayName $portRuleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Profile Private | Out-Null
    Write-Host "Added allow rule: $portRuleName"
}

$category = (Get-NetConnectionProfile | Select-Object -First 1).NetworkCategory
if ($category -ne 'Private') {
    Write-Warning "The active network is '$category'. These rules apply to private networks only; mark a trusted home network as Private in Windows settings."
}

Write-Host "Done. Other devices on this network can reach port $Port."
if ($PauseAtEnd) {
    Read-Host 'Press Enter to close' | Out-Null
}
