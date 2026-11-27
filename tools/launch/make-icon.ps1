# Draws the gear icon into an .ico (frames 16/32/48/64/128/256).
#
# The icon is generated, not taken from shell32.dll/imageres.dll: system icon
# indexes differ between Windows builds, and on another build the shortcut would
# show a random picture.
#
# The ICO is assembled by hand from PNG frames: the ICONDIR header + ICONDIRENTRY
# records + the PNGs themselves. PNG inside ICO is supported since Vista.
param(
  [string]$OutIco = "$PSScriptRoot\gear.ico",
  [string]$OutPng = "$PSScriptRoot\gear-preview.png"
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

# Colours from the application tokens (apps/web/src/styles.css): the accent and the dark ink.
$accent = [System.Drawing.ColorTranslator]::FromHtml('#1c5cab')
$ink    = [System.Drawing.ColorTranslator]::FromHtml('#131313')

function New-GearBitmap {
  param([int]$Size)

  $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.Clear([System.Drawing.Color]::Transparent)

  $c = $Size / 2.0
  $teeth = 8
  $rOut = $Size * 0.47   # tooth tip
  $rIn  = $Size * 0.37   # tooth root (gear body)
  $rHole = $Size * 0.15  # hole

  # Toothed outline: 4 points per tooth (rise, tip, tip, fall).
  $pts = New-Object 'System.Collections.Generic.List[System.Drawing.PointF]'
  $step = [Math]::PI * 2 / $teeth
  $toothHalf = $step * 0.26   # angular half-width of the tooth tip
  for ($i = 0; $i -lt $teeth; $i++) {
    $a = $i * $step
    foreach ($p in @(
      @{ ang = $a - $step * 0.5 + $toothHalf * 0.6; r = $rIn },
      @{ ang = $a - $toothHalf;                     r = $rOut },
      @{ ang = $a + $toothHalf;                     r = $rOut },
      @{ ang = $a + $step * 0.5 - $toothHalf * 0.6; r = $rIn }
    )) {
      $pts.Add([System.Drawing.PointF]::new(
        [float]($c + [Math]::Cos($p.ang) * $p.r),
        [float]($c + [Math]::Sin($p.ang) * $p.r)))
    }
  }

  # FillMode.Alternate: the hole inside the outline stays TRANSPARENT instead of being
  # filled with the background colour — otherwise the icon on a dark taskbar looks like a disc with a blot.
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.FillMode = [System.Drawing.Drawing2D.FillMode]::Alternate
  $path.AddPolygon($pts.ToArray())
  $path.AddEllipse([float]($c - $rHole), [float]($c - $rHole), [float]($rHole * 2), [float]($rHole * 2))

  $brush = New-Object System.Drawing.SolidBrush($accent)
  $g.FillPath($brush, $path)

  # A thin dark stroke — otherwise blue on white "bleeds" on a light background.
  if ($Size -ge 32) {
    $pen = New-Object System.Drawing.Pen($ink, [float]([Math]::Max(1, $Size / 64)))
    $g.DrawPath($pen, $path)
    $pen.Dispose()
  }

  $brush.Dispose(); $path.Dispose(); $g.Dispose()
  return $bmp
}

function Get-PngBytes {
  param([System.Drawing.Bitmap]$Bitmap)
  $ms = New-Object System.IO.MemoryStream
  $Bitmap.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bytes = $ms.ToArray()
  $ms.Dispose()
  return $bytes
}

$sizes = @(16, 32, 48, 64, 128, 256)
$frames = @()
foreach ($s in $sizes) {
  $bmp = New-GearBitmap -Size $s
  if ($s -eq 256) { $bmp.Save($OutPng, [System.Drawing.Imaging.ImageFormat]::Png) }
  $frames += ,@{ size = $s; bytes = (Get-PngBytes -Bitmap $bmp) }
  $bmp.Dispose()
}

# Built in memory and written atomically in one go: the first version wrote through
# BinaryWriter piece by piece and left a file of headers ONLY (108 bytes instead of
# 13.6 KB) while printing "done". Hence the self-check below — the script must not
# report success if the size does not match the sum of the frames.
$ms = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($ms)
$bw.Write([UInt16]0)                 # reserved
$bw.Write([UInt16]1)                 # type: 1 = icon
$bw.Write([UInt16]$frames.Count)

$offset = 6 + 16 * $frames.Count     # header + records
foreach ($f in $frames) {
  $dim = if ($f.size -ge 256) { 0 } else { $f.size }   # 256 is encoded as zero
  $bw.Write([Byte]$dim)
  $bw.Write([Byte]$dim)
  $bw.Write([Byte]0)                 # no palette
  $bw.Write([Byte]0)                 # reserved
  $bw.Write([UInt16]1)               # planes
  $bw.Write([UInt16]32)              # bits per pixel
  $bw.Write([UInt32]$f.bytes.Length)
  $bw.Write([UInt32]$offset)
  $offset += $f.bytes.Length
}
foreach ($f in $frames) { $bw.Write([byte[]]$f.bytes, 0, $f.bytes.Length) }
$bw.Flush()
$blob = $ms.ToArray()
$bw.Dispose(); $ms.Dispose()

$expected = 6 + 16 * $frames.Count + ($frames | ForEach-Object { $_.bytes.Length } | Measure-Object -Sum).Sum
if ($blob.Length -ne $expected) {
  throw "ICO собран неверно: $($blob.Length) байт против ожидаемых $expected"
}
[System.IO.File]::WriteAllBytes($OutIco, $blob)
$onDisk = (Get-Item $OutIco).Length
if ($onDisk -ne $expected) { throw "ICO записан неверно: на диске $onDisk против $expected" }

Write-Output "ICO: $OutIco ($onDisk байт = ожидаемые $expected, кадры: $($sizes -join ', '))"
Write-Output "PNG-превью: $OutPng"
