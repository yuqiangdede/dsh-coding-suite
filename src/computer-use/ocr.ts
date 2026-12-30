import { spawn } from 'node:child_process'
import { join } from 'node:path'

// Windows Runtime projection is available in Windows PowerShell 5.1.
// Keep the script constant. Only PNG bytes travel on stdin.
const recognize = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
  $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1')
} | Select-Object -First 1
function Wait-Result($operation, $type) {
  $asTask.MakeGenericMethod($type).Invoke($null,@($operation)).GetAwaiter().GetResult()
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (!$engine) { throw 'No OCR language' }
$stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
$writer = [Windows.Storage.Streams.DataWriter]::new($stream)
$writer.WriteBytes([Convert]::FromBase64String([Console]::ReadLine()))
$null = Wait-Result $writer.StoreAsync() ([uint32])
$stream.Seek(0)
$decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Wait-Result $decoder.GetSoftwareBitmapAsync() ([Windows.Graphics.Imaging.SoftwareBitmap])
$result = Wait-Result $engine.RecognizeAsync($bitmap) ([Windows.Media.Ocr.OcrResult])
[Console]::WriteLine($result.Text)
$bitmap.Dispose()
$writer.Dispose()
$stream.Dispose()
`

export function windowsOcr(png: string, signal: AbortSignal) {
  return new Promise<string>((resolve,reject) => {
    const executable = join(process.env.SystemRoot!, 'System32','WindowsPowerShell','v1.0','powershell.exe')
    const worker = spawn(executable,['-NoProfile','-NonInteractive','-Command',recognize],{
      windowsHide:true, signal, timeout:12000, stdio:['pipe','pipe','ignore'],
    })
    let text = ''
    const failed = () => reject(Error('ocr-unavailable'))
    worker.on('error',failed)
    worker.stdin.on('error',failed)
    worker.stdout.setEncoding('utf8').on('data',chunk => { text = (text + chunk).slice(0,2000) })
    worker.on('close',code=>code === 0 && text.trim() ? resolve(text.trim()) : failed())
    worker.stdin.end(png + '\n')
  })
}
