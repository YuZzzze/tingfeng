$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$image = [Drawing.Bitmap]::new(840, 360)
$graphics = [Drawing.Graphics]::FromImage($image)
$heading = [Drawing.Font]::new('Microsoft YaHei', 34, [Drawing.FontStyle]::Bold, [Drawing.GraphicsUnit]::Pixel)
$body = [Drawing.Font]::new('Microsoft YaHei', 28, [Drawing.GraphicsUnit]::Pixel)
$note = [Drawing.Font]::new('Microsoft YaHei', 22, [Drawing.GraphicsUnit]::Pixel)
$stream = [IO.MemoryStream]::new()
try {
    $graphics.Clear([Drawing.Color]::White)
    $graphics.TextRenderingHint = [Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $graphics.DrawRectangle([Drawing.Pens]::SteelBlue, 8, 8, 823, 343)
    $graphics.DrawString('QQ 机器人主动发图测试', $heading, [Drawing.Brushes]::MidnightBlue, 44, 38)
    $graphics.DrawString('第一行：这是一张独立测试图，不含真实留言。', $body, [Drawing.Brushes]::Black, 44, 119)
    $graphics.DrawString('第二行：检查换行、标点和数字 0123456789。', $body, [Drawing.Brushes]::Black, 44, 175)
    $clock = [DateTime]::UtcNow.AddHours(8).ToString('yyyy-MM-dd HH:mm:ss')
    $footer = if ($args -contains '-Template') { '听风 · 请核对蓝色边框是否完整。' } else { "北京时间  $clock     请核对蓝色边框是否完整。" }
    $graphics.DrawString($footer, $note, [Drawing.Brushes]::DarkSlateGray, 44, 276)
    $image.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
    [Console]::OpenStandardOutput().Write($stream.GetBuffer(), 0, [int]$stream.Length)
} finally {
    $stream.Dispose()
    $heading.Dispose()
    $body.Dispose()
    $note.Dispose()
    $graphics.Dispose()
    $image.Dispose()
}
