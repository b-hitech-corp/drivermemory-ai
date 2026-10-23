Add-Type -AssemblyName System.Drawing

$assets = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\assets'))
[System.IO.Directory]::CreateDirectory($assets) | Out-Null

function New-BrandCanvas([int]$width, [int]$height, [System.Drawing.Color]$background) {
    $bitmap = New-Object System.Drawing.Bitmap($width, $height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $graphics.Clear($background)
    return @($bitmap, $graphics)
}

function Draw-Wordmark(
    [System.Drawing.Graphics]$graphics,
    [int]$canvasWidth,
    [float]$centerY,
    [float]$fontSize,
    [System.Drawing.Color]$primary,
    [System.Drawing.Color]$accent,
    [bool]$monochrome = $false
) {
    $style = [System.Drawing.FontStyle]::Bold -bor [System.Drawing.FontStyle]::Italic
    $mainFont = New-Object System.Drawing.Font('Segoe UI', $fontSize, $style, [System.Drawing.GraphicsUnit]::Pixel)
    $accentFont = New-Object System.Drawing.Font('Segoe UI', ($fontSize * 0.92), $style, [System.Drawing.GraphicsUnit]::Pixel)
    $mainBrush = New-Object System.Drawing.SolidBrush($primary)
    $accentBrush = New-Object System.Drawing.SolidBrush($(if ($monochrome) { $primary } else { $accent }))
    $mainSize = $graphics.MeasureString('DRM', $mainFont)
    $accentSize = $graphics.MeasureString('Ai', $accentFont)
    $totalWidth = $mainSize.Width + $accentSize.Width - ($fontSize * 0.16)
    $left = ($canvasWidth - $totalWidth) / 2
    $top = $centerY - ($mainSize.Height / 2)
    $graphics.DrawString('DRM', $mainFont, $mainBrush, $left, $top)
    $graphics.DrawString('Ai', $accentFont, $accentBrush, $left + $mainSize.Width - ($fontSize * 0.16), $top + ($fontSize * 0.08))
    $mainFont.Dispose(); $accentFont.Dispose(); $mainBrush.Dispose(); $accentBrush.Dispose()
}

function Save-Png([System.Drawing.Bitmap]$bitmap, [System.Drawing.Graphics]$graphics, [string]$name) {
    $graphics.Dispose()
    $path = Join-Path $assets $name
    $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $bitmap.Dispose()
}

$navy = [System.Drawing.ColorTranslator]::FromHtml('#08192E')
$blue = [System.Drawing.ColorTranslator]::FromHtml('#0878FF')
$light = [System.Drawing.ColorTranslator]::FromHtml('#F8FBFF')
$white = [System.Drawing.Color]::White
$transparent = [System.Drawing.Color]::Transparent

# Store icon: opaque square, suitable for iOS and the Play Store.
$canvas = New-BrandCanvas 1024 1024 $navy
$bitmap = $canvas[0]; $graphics = $canvas[1]
$accentPen = New-Object System.Drawing.Pen($blue, 28)
$accentPen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$accentPen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$graphics.DrawArc($accentPen, 135, 135, 754, 754, 205, 130)
$accentPen.Dispose()
Draw-Wordmark $graphics 1024 485 205 $white $blue
$captionFont = New-Object System.Drawing.Font('Segoe UI', 38, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$captionBrush = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#B8C7D9'))
$caption = 'DRIVER MEMORY'
$captionSize = $graphics.MeasureString($caption, $captionFont)
$graphics.DrawString($caption, $captionFont, $captionBrush, ((1024 - $captionSize.Width) / 2), 620)
$captionFont.Dispose(); $captionBrush.Dispose()
Save-Png $bitmap $graphics 'icon.png'

# Android adaptive foreground: transparent with the mark inside the safe zone.
$canvas = New-BrandCanvas 1024 1024 $transparent
$bitmap = $canvas[0]; $graphics = $canvas[1]
Draw-Wordmark $graphics 1024 505 150 $white $blue
Save-Png $bitmap $graphics 'adaptive-icon.png'

# Android themed icon.
$canvas = New-BrandCanvas 432 432 $transparent
$bitmap = $canvas[0]; $graphics = $canvas[1]
Draw-Wordmark $graphics 432 215 72 $white $white $true
Save-Png $bitmap $graphics 'monochrome-icon.png'

# Launch artwork on a light background.
$canvas = New-BrandCanvas 1242 2436 $light
$bitmap = $canvas[0]; $graphics = $canvas[1]
Draw-Wordmark $graphics 1242 1080 205 $navy $blue
$tagFont = New-Object System.Drawing.Font('Segoe UI', 34, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
$tagBrush = New-Object System.Drawing.SolidBrush([System.Drawing.ColorTranslator]::FromHtml('#53647A'))
$tagline = 'YOUR DRIVING MEMORY'
$tagSize = $graphics.MeasureString($tagline, $tagFont)
$graphics.DrawString($tagline, $tagFont, $tagBrush, ((1242 - $tagSize.Width) / 2), 1235)
$tagFont.Dispose(); $tagBrush.Dispose()
Save-Png $bitmap $graphics 'splash.png'

Write-Output "Generated brand assets in $assets"
