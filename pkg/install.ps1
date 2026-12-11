& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $base = $env:KLC_RELEASE_URL
  if (-not $base) { $base = 'https://github.com/__REPO__/releases/latest/download' }

  $dir = $null
  try { $dir = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path } catch {}
  if (-not $dir -or -not (Test-Path $dir)) { $dir = Join-Path $env:USERPROFILE 'Downloads' }
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $file = Join-Path $dir 'KLC-windows-x64-setup.exe'

  Write-Host "KLC: downloading KLC-windows-x64-setup.exe to $dir"
  Invoke-WebRequest -UseBasicParsing -Uri "$base/KLC-windows-x64-setup.exe" -OutFile $file
  Write-Host 'KLC: starting the installer (no admin rights needed)'
  if ($env:KLC_SILENT) {
    $setup = Start-Process -FilePath $file -ArgumentList '/S' -PassThru
  } else {
    $setup = Start-Process -FilePath $file -PassThru
  }
  $setup.WaitForExit()
  $status = Join-Path $env:APPDATA 'KLC\hotkey-active.txt'
  if (Test-Path $status) {
    $key = (Get-Content -Raw $status).Trim()
    if ($key -and $key -ne '-') { Write-Host "KLC is ready: copy some text (Ctrl+C) and press $key." }
  }
  Write-Host "KLC: the installer stays in $dir, you can delete it."
}
