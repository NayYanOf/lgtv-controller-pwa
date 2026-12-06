# Gera deploy/icone.ico (16, 32, 48 e 256 px) com o mesmo desenho de public/favicon.svg.
Add-Type -AssemblyName System.Drawing
function RR($x, $y, $w, $h, $r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath; $d = 2 * $r
  $p.AddArc($x, $y, $d, $d, 180, 90); $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90); $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90); $p.CloseFigure(); return $p
}
function Draw($size) {
  $k = $size / 512.0
  $bmp = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'; $g.Clear([System.Drawing.Color]::Transparent)
  $dark = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#0b0d10'))
  $blue = New-Object System.Drawing.SolidBrush ([System.Drawing.ColorTranslator]::FromHtml('#7dd3fc'))
  $g.FillPath($dark, (RR 0 0 $size $size (110 * $k)))
  $g.FillPath($blue, (RR (168 * $k) (64 * $k) (176 * $k) (384 * $k) (56 * $k)))
  $g.FillEllipse($dark, (256 - 46) * $k, (196 - 46) * $k, 92 * $k, 92 * $k)
  $g.FillEllipse($dark, (214 - 18) * $k, (318 - 18) * $k, 36 * $k, 36 * $k)
  $g.FillEllipse($dark, (298 - 18) * $k, (318 - 18) * $k, 36 * $k, 36 * $k)
  $g.FillPath($dark, (RR (226 * $k) (378 * $k) (60 * $k) (18 * $k) (9 * $k)))
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream; $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose(); return ,$ms.ToArray()
}
$sizes = 16, 32, 48, 256
$imgs = $sizes | ForEach-Object { , (Draw $_) }
$out = New-Object System.IO.MemoryStream; $w = New-Object System.IO.BinaryWriter $out
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$off = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $b = [byte]($(if ($s -ge 256) { 0 } else { $s }))
  $w.Write($b); $w.Write($b); $w.Write([byte]0); $w.Write([byte]0); $w.Write([uint16]1); $w.Write([uint16]32)
  $w.Write([uint32]$imgs[$i].Length); $w.Write([uint32]$off); $off += $imgs[$i].Length
}
foreach ($im in $imgs) { $w.Write($im) }
[System.IO.File]::WriteAllBytes((Join-Path $PSScriptRoot 'icone.ico'), $out.ToArray())
Write-Output 'icone.ico gerado'
