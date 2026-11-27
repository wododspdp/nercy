# Рисует иконку-шестерёнку в .ico (кадры 16/32/48/64/128/256).
#
# Иконка генерируется, а не берётся из shell32.dll/imageres.dll: индексы системных
# иконок различаются между сборками Windows, и ярлык на чужой сборке показал бы
# случайную картинку.
#
# ICO собирается вручную из PNG-кадров: заголовок ICONDIR + записи ICONDIRENTRY +
# сами PNG. PNG внутри ICO поддерживается начиная с Vista.
param(
  [string]$OutIco = "$PSScriptRoot\gear.ico",
  [string]$OutPng = "$PSScriptRoot\gear-preview.png"
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

# Цвета из токенов приложения (apps/web/src/styles.css): акцент и тёмные чернила.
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
  $rOut = $Size * 0.47   # вершина зуба
  $rIn  = $Size * 0.37   # основание зуба (тело шестерёнки)
  $rHole = $Size * 0.15  # отверстие

  # Зубчатый контур: на каждый зуб 4 точки (подъём, вершина, вершина, спуск).
  $pts = New-Object 'System.Collections.Generic.List[System.Drawing.PointF]'
  $step = [Math]::PI * 2 / $teeth
  $toothHalf = $step * 0.26   # угловая полуширина вершины зуба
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

  # FillMode.Alternate: отверстие внутри контура остаётся ПРОЗРАЧНЫМ, а не залитым
  # цветом фона — иначе иконка на тёмной панели задач выглядит как круг с пятном.
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.FillMode = [System.Drawing.Drawing2D.FillMode]::Alternate
  $path.AddPolygon($pts.ToArray())
  $path.AddEllipse([float]($c - $rHole), [float]($c - $rHole), [float]($rHole * 2), [float]($rHole * 2))

  $brush = New-Object System.Drawing.SolidBrush($accent)
  $g.FillPath($brush, $path)

  # Тонкая тёмная обводка — на светлом фоне синий на белом иначе «плывёт».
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

# Сборка в память и одна атомарная запись: первая версия писала через BinaryWriter
# по частям и оставила файл из ОДНИХ заголовков (108 байт вместо 13.6 КБ), при этом
# напечатав «готово». Отсюда же самопроверка ниже — скрипт не имеет права сообщать
# об успехе, если размер не сходится с суммой кадров.
$ms = New-Object System.IO.MemoryStream
$bw = New-Object System.IO.BinaryWriter($ms)
$bw.Write([UInt16]0)                 # reserved
$bw.Write([UInt16]1)                 # type: 1 = icon
$bw.Write([UInt16]$frames.Count)

$offset = 6 + 16 * $frames.Count     # заголовок + записи
foreach ($f in $frames) {
  $dim = if ($f.size -ge 256) { 0 } else { $f.size }   # 256 кодируется нулём
  $bw.Write([Byte]$dim)
  $bw.Write([Byte]$dim)
  $bw.Write([Byte]0)                 # палитра не используется
  $bw.Write([Byte]0)                 # reserved
  $bw.Write([UInt16]1)               # planes
  $bw.Write([UInt16]32)              # бит на пиксель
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
