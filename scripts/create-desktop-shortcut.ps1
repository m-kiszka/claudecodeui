# Creates a "CloudCLI (fork)" shortcut on the current user's desktop that runs
# start-cloudcli.cmd from this checkout. Every path is worked out on the machine
# it runs on, so the script can live in the repository unchanged.
#
#   powershell -ExecutionPolicy Bypass -File scripts\create-desktop-shortcut.ps1

$ErrorActionPreference = 'Stop'

$repoRoot = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $repoRoot 'start-cloudcli.cmd'
if (-not (Test-Path $launcher)) {
    throw "start-cloudcli.cmd was not found in $repoRoot."
}

$desktop = [Environment]::GetFolderPath('Desktop')
$shortcutPath = Join-Path $desktop 'CloudCLI (fork).lnk'

$shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcutPath)
$shortcut.TargetPath = $launcher
$shortcut.WorkingDirectory = $repoRoot
$shortcut.Description = 'Build what changed and serve this CloudCLI fork on port 3001'

# Node's icon when Node is on PATH; Windows' default otherwise.
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) {
    $shortcut.IconLocation = "$($node.Source),0"
}

$shortcut.Save()
Write-Host "Shortcut created: $shortcutPath"
