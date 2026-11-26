# Gloss text recognition helper: the OCR engine built into Windows 10/11.
# Reads one JSON request per line on stdin: {"id":1,"path":"C:\\...\\a.jpg","lang":"zh-Hans-CN"}
# Writes one JSON reply per line on stdout:
#   {"id":1,"lang":"zh-Hans-CN","width":1920,"height":1080,"lines":[{"t":"text","x":0,"y":0,"w":0,"h":0}]}
# A PDF request renders its pages and reads each one (pages are 1-based):
#   {"id":2,"kind":"pdf","path":"C:\\...\\a.pdf","lang":"en-US","pages":[2,3],"maxPages":40}
#   -> {"id":2,"lang":"en-US","pageCount":12,"pages":[{"page":2,"text":"..."},{"page":3,"text":"","error":"..."}]}
# The first line it writes lists the installed OCR languages: {"ready":true,"languages":[...]}
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]

$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq "IAsyncOperation``1"
  })[0]
function Await($operation, [Type] $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.Wait(-1) | Out-Null
  $task.Result
}
# Actions return nothing, so they take the non-generic AsTask(IAsyncAction).
$asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq "AsTask" -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq "IAsyncAction"
  })[0]
function AwaitAction($action) {
  $task = $asTaskAction.Invoke($null, @($action))
  $task.Wait(-1) | Out-Null
}

$languages = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
$engines = @{}
function Engine([string] $tag) {
  if (-not $engines.ContainsKey($tag)) {
    $engine = $null
    if ($tag) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($tag)) }
    if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages() }
    $engines[$tag] = $engine
  }
  $engines[$tag]
}

# Pages are rendered with their long side at this many pixels (about 200 dpi
# for A4), within what the engine accepts.
$renderSide = [Math]::Min(2400, [int][Windows.Media.Ocr.OcrEngine]::MaxImageDimension)

function ReadPdf($request, $engine) {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($request.path)) ([Windows.Storage.StorageFile])
  $document = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
  $count = [int]$document.PageCount
  $max = 40
  if ($request.maxPages) { $max = [int]$request.maxPages }
  if ($request.pages) { $numbers = @($request.pages | ForEach-Object { [int]$_ }) }
  else { $numbers = @(1..$count) }
  $numbers = @($numbers | Where-Object { $_ -ge 1 -and $_ -le $count } | Select-Object -Unique | Select-Object -First $max)
  $pages = @(foreach ($n in $numbers) {
      $page = $null; $stream = $null; $bitmap = $null
      try {
        $page = $document.GetPage([uint32]($n - 1))
        $scale = $renderSide / [Math]::Max(1, [Math]::Max($page.Size.Width, $page.Size.Height))
        $options = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
        $options.DestinationWidth = [uint32][Math]::Max(1, [Math]::Round($page.Size.Width * $scale))
        $options.DestinationHeight = [uint32][Math]::Max(1, [Math]::Round($page.Size.Height * $scale))
        $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
        AwaitAction ($page.RenderToStreamAsync($stream, $options))
        $stream.Seek(0)
        $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        @{ page = $n; text = (@($result.Lines | ForEach-Object { $_.Text }) -join "`n") }
      } catch {
        @{ page = $n; text = ""; error = $_.Exception.Message }
      } finally {
        if ($bitmap) { $bitmap.Dispose() }
        if ($stream) { $stream.Dispose() }
        if ($page) { $page.Dispose() }
      }
    })
  @{ id = $request.id; lang = $engine.RecognizerLanguage.LanguageTag; pageCount = $count; pages = $pages }
}

function ReadImage($request, $engine) {
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($request.path)) ([Windows.Storage.StorageFile])
  $stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @(foreach ($l in $result.Lines) {
        $words = @($l.Words)
        if (-not $words.Count) { continue }
        $x1 = ($words | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
        $y1 = ($words | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
        $x2 = ($words | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
        $y2 = ($words | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
        @{ t = $l.Text; x = [int]$x1; y = [int]$y1; w = [int]($x2 - $x1); h = [int]($y2 - $y1) }
      })
    $reply = @{
      id = $request.id; lang = $engine.RecognizerLanguage.LanguageTag
      width = $bitmap.PixelWidth; height = $bitmap.PixelHeight; lines = $lines
    }
    $bitmap.Dispose()
    $reply
  } finally {
    $stream.Dispose()
  }
}

[Console]::Out.WriteLine((@{ ready = $true; languages = $languages } | ConvertTo-Json -Compress))
[Console]::Out.Flush()

while ($null -ne ($line = [Console]::In.ReadLine())) {
  if (-not $line.Trim()) { continue }
  $request = $line | ConvertFrom-Json
  try {
    $engine = Engine $request.lang
    if (-not $engine) { throw "No OCR language is installed." }
    if ($request.kind -eq "pdf") { $reply = ReadPdf $request $engine }
    else { $reply = ReadImage $request $engine }
  } catch {
    $reply = @{ id = $request.id; error = $_.Exception.Message }
  }
  [Console]::Out.WriteLine(($reply | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
}
