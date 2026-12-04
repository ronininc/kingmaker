# ============================================================
# GENERATE-ICON.ps1
# Solomon Runtime - Icon Generator (optional)
#
# Converts your Solomon logo image to a multi-size .ico file.
#
# Usage:
#   1. Place your Solomon logo image in the assets\ folder
#      and name it: solomon-source.jpg  (or .png)
#   2. Right-click this script -> Run with PowerShell
#
# Optional: assets\solomon.ico is already in the repository, so Setup and the
# desktop shortcut work without running this. Use it only to change the icon.
#
# Output: assets\solomon.ico  (replaces any existing file)
# ============================================================

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$scriptDir  = Split-Path -Parent $MyInvocation.MyCommand.Definition
$assetsDir  = Join-Path $scriptDir 'assets'
$outIco     = Join-Path $assetsDir 'solomon.ico'

# Look for source image
$source = $null
foreach ($name in @('solomon-source.png','solomon-source.jpg','solomon-source.jpeg','solomon-logo.png','solomon-logo.jpg')) {
    $p = Join-Path $assetsDir $name
    if (Test-Path $p) { $source = $p; break }
}

if (-not $source) {
    Write-Host ""
    Write-Host "  No source image found in assets\ - nothing to do." -ForegroundColor Yellow
    Write-Host ""
    if (Test-Path $outIco) {
        Write-Host "  Solomon already ships its icon (assets\solomon.ico), so you do not need" -ForegroundColor White
        Write-Host "  this script. Run it only if you want to replace the icon with your own image." -ForegroundColor White
        Write-Host ""
    }
    Write-Host "  Place your Solomon logo as one of:" -ForegroundColor White
    Write-Host "    assets\solomon-source.png" -ForegroundColor Cyan
    Write-Host "    assets\solomon-source.jpg" -ForegroundColor Cyan
    Write-Host ""
    Write-Host "  Then re-run this script." -ForegroundColor White
    Write-Host ""
    Read-Host "Press Enter to exit"
    if (Test-Path $outIco) { exit 0 } else { exit 1 }
}

Write-Host ""
Write-Host "  Source: $source" -ForegroundColor Cyan

$original = [System.Drawing.Image]::FromFile($source)

function Resize-Image([System.Drawing.Image]$img, [int]$size) {
    $bmp = New-Object System.Drawing.Bitmap($size, $size)
    $g   = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode     = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.DrawImage($img, 0, 0, $size, $size)
    $g.Dispose()
    return $bmp
}

$sizes    = @(256, 64, 48, 32, 16)
$pngData  = @()

foreach ($s in $sizes) {
    $resized = Resize-Image $original $s
    $ms = New-Object System.IO.MemoryStream
    $resized.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $pngData += $ms
    $resized.Dispose()
}
$original.Dispose()

# Write .ico
$ico    = New-Object System.IO.MemoryStream
$writer = New-Object System.IO.BinaryWriter($ico)

$writer.Write([uint16]0)
$writer.Write([uint16]1)
$writer.Write([uint16]$sizes.Count)

$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $s   = $sizes[$i]
    $len = [int]$pngData[$i].Length
    $w   = if ($s -ge 256) { 0 } else { $s }
    $h   = if ($s -ge 256) { 0 } else { $s }
    $writer.Write([byte]$w); $writer.Write([byte]$h)
    $writer.Write([byte]0);  $writer.Write([byte]0)
    $writer.Write([uint16]1); $writer.Write([uint16]32)
    $writer.Write([uint32]$len)
    $writer.Write([uint32]$offset)
    $offset += $len
}
foreach ($ms in $pngData) { $writer.Write($ms.ToArray()); $ms.Dispose() }
$writer.Flush()

[System.IO.File]::WriteAllBytes($outIco, $ico.ToArray())
$ico.Dispose()

Write-Host "  Icon saved: $outIco" -ForegroundColor Green
Write-Host ""
Write-Host "  Run CREATE-DESKTOP-SHORTCUT.ps1 to update your desktop shortcut." -ForegroundColor White
Write-Host ""
Read-Host "Press Enter to close"
