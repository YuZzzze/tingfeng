param([Parameter(Mandatory)][string]$Destination)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Drawing
New-Item -ItemType Directory -Path $Destination -Force | Out-Null
$palette = @{active='#4455D9';idle='#B57416';alert='#CA394F';stopped='#64718A'}
foreach($name in $palette.Keys) {
    $image=[Drawing.Bitmap]::new(128,128)
    $graphics=[Drawing.Graphics]::FromImage($image)
    $fill=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($palette[$name]))
    $pen=[Drawing.Pen]::new([Drawing.Color]::White,9)
    $pen.StartCap=$pen.EndCap=[Drawing.Drawing2D.LineCap]::Round
    $path=[Drawing.Drawing2D.GraphicsPath]::new()
    try {
        $graphics.SmoothingMode=[Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $path.AddArc(0,0,56,56,180,90)
        $path.AddArc(72,0,56,56,270,90)
        $path.AddArc(72,72,56,56,0,90)
        $path.AddArc(0,72,56,56,90,90)
        $path.CloseFigure()
        $graphics.FillPath($fill,$path)
        $graphics.FillEllipse([Drawing.Brushes]::White,54,54,20,20)
        foreach($size in 52,90) {
            $origin=(128-$size)/2
            foreach($angle in -40,140) { $graphics.DrawArc($pen,$origin,$origin,$size,$size,$angle,80) }
        }
        $image.Save((Join-Path $Destination "$name.png"),[Drawing.Imaging.ImageFormat]::Png)
        if($name -eq 'active') {
            $icon=[Drawing.Icon]::FromHandle($image.GetHicon())
            $stream=[IO.File]::Create((Join-Path $Destination 'app.ico'))
            try { $icon.Save($stream) } finally { $stream.Dispose(); $icon.Dispose() }
        }
    } finally {
        $path.Dispose(); $pen.Dispose(); $fill.Dispose(); $graphics.Dispose(); $image.Dispose()
    }
}
