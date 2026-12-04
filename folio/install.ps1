# Folio installer for Windows 10/11.
# Run from this folder:   powershell -ExecutionPolicy Bypass -File .\install.ps1
$ErrorActionPreference = 'Stop'
$Src = Split-Path -Parent $MyInvocation.MyCommand.Path
$FolioDir = Join-Path $env:LOCALAPPDATA 'Folio'
$Venv = Join-Path $FolioDir 'venv'

function Step($m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Note($m) { Write-Host "    $m" }
function Ask($q) { $a = Read-Host "    $q [Y/n]"; return ($a -eq '' -or $a -match '^[Yy]') }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}
$HasWinget = [bool](Get-Command winget -ErrorAction SilentlyContinue)
function Set-Key($Path, $Default = $null) {
  # Create the key if needed WITHOUT wiping an existing one (New-Item -Force would).
  if (-not (Test-Path $Path)) { New-Item -Path $Path -Force | Out-Null }
  if ($null -ne $Default) { Set-Item -Path $Path -Value $Default }
}

# ---------------------------------------------------------------- Python
Step 'Checking Python (3.9 or newer)'
function Find-Python {
  foreach ($c in @(@('py', '-3'), @('python'))) {
    if (Get-Command $c[0] -ErrorAction SilentlyContinue) {
      $args_ = @($c | Select-Object -Skip 1) + @('-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)')
      & $c[0] @args_ 2>$null
      if ($LASTEXITCODE -eq 0) { return ,$c }
    }
  }
  return $null
}
$Py = Find-Python
if (-not $Py -and $HasWinget -and (Ask 'Python 3.9+ not found. Install Python 3.12 with winget?')) {
  winget install -e --id Python.Python.3.12 --scope user --accept-source-agreements --accept-package-agreements
  Refresh-Path
  $Py = Find-Python
}
if (-not $Py) { Note 'Install Python from https://www.python.org/downloads/ (tick "Add python.exe to PATH") and run this again.'; exit 1 }
$PyArgs = @($Py | Select-Object -Skip 1)
Note ("Using " + (& $Py[0] @PyArgs --version))

# ---------------------------------------------------------------- Tesseract
Step 'Checking the Tesseract OCR engine'
$TessPaths = @("$env:ProgramFiles\Tesseract-OCR\tesseract.exe", "${env:ProgramFiles(x86)}\Tesseract-OCR\tesseract.exe", "$env:LOCALAPPDATA\Programs\Tesseract-OCR\tesseract.exe")
$Tess = (Get-Command tesseract -ErrorAction SilentlyContinue).Source
if (-not $Tess) { $Tess = $TessPaths | Where-Object { Test-Path $_ } | Select-Object -First 1 }
if ($Tess) { Note "Found: $Tess" }
elseif ($HasWinget -and (Ask 'Tesseract is not installed. Install it now with winget (needed for OCR)?')) {
  winget install -e --id UB-Mannheim.TesseractOCR --accept-source-agreements --accept-package-agreements
}
else { Note 'Skipped. Get it from https://github.com/UB-Mannheim/tesseract/wiki - Folio works without it, minus OCR.' }
Note 'Extra OCR languages: re-run the Tesseract installer and tick "Additional language data".'

# ---------------------------------------------------------------- app
Step "Installing Folio into $Venv"
New-Item -ItemType Directory -Force -Path $FolioDir | Out-Null
& $Py[0] @PyArgs -m venv $Venv
$VPy = Join-Path $Venv 'Scripts\python.exe'
$VPyw = Join-Path $Venv 'Scripts\pythonw.exe'
& $VPy -m pip install --quiet --upgrade pip
& $VPy -m pip install --quiet $Src
& $VPy (Join-Path $Src 'scripts\build_xpi.py') | Out-Null
$Opener = Join-Path $Venv 'Scripts\folio-open.exe'
$FolioCli = Join-Path $Venv 'Scripts\folio.exe'
& $FolioCli stop 2>$null | Out-Null

# ---------------------------------------------------------------- autostart, Start menu, PDF handler
Step 'Starting Folio automatically at login'
$Shell = New-Object -ComObject WScript.Shell
$Lnk = $Shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Startup')) 'Folio.lnk'))
$Lnk.TargetPath = $VPyw; $Lnk.Arguments = '-m folio serve'; $Lnk.WindowStyle = 7; $Lnk.Description = 'Folio PDF editor server'
$Lnk.Save()
$Menu = $Shell.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Programs')) 'Folio PDF Editor.lnk'))
$Menu.TargetPath = $Opener; $Menu.Description = 'Folio PDF editor'
$Menu.Save()
Start-Process -FilePath $VPyw -ArgumentList '-m', 'folio', 'serve' -WindowStyle Hidden

Step 'Registering Folio as a PDF application'
$cmd = "`"$Opener`" `"%1`""
Set-Key 'HKCU:\Software\Classes\Folio.PDF' 'PDF Document'
Set-Key 'HKCU:\Software\Classes\Folio.PDF\shell\open\command' $cmd
Set-Key 'HKCU:\Software\Classes\.pdf\OpenWithProgids'
New-ItemProperty -Path 'HKCU:\Software\Classes\.pdf\OpenWithProgids' -Name 'Folio.PDF' -Value '' -PropertyType String -Force | Out-Null
Set-Key 'HKCU:\Software\Classes\Applications\folio-open.exe\shell\open\command' $cmd
New-ItemProperty -Path 'HKCU:\Software\Classes\Applications\folio-open.exe' -Name 'FriendlyAppName' -Value 'Folio PDF Editor' -PropertyType String -Force | Out-Null
Set-Key 'HKCU:\Software\Classes\Applications\folio-open.exe\SupportedTypes'
New-ItemProperty -Path 'HKCU:\Software\Classes\Applications\folio-open.exe\SupportedTypes' -Name '.pdf' -Value '' -PropertyType String -Force | Out-Null
Note 'To make Folio the default PDF app: right-click any PDF > Open with > Choose another app > Folio PDF Editor > Always.'

# ---------------------------------------------------------------- verify
Step 'Checking that Folio is running'
$ok = $false
for ($i = 0; $i -lt 40; $i++) {
  try { Invoke-RestMethod 'http://127.0.0.1:7311/api/health' -TimeoutSec 1 | Out-Null; $ok = $true; break } catch { Start-Sleep -Milliseconds 250 }
}
if ($ok) { & $FolioCli status } else { Note "Folio did not start - see $env:USERPROFILE\.folio\folio.log" }

Write-Host "`nFolio is installed. Open http://127.0.0.1:7311 in Firefox." -ForegroundColor Green
Write-Host @"

Make Firefox open every PDF in Folio - pick ONE:

  A) Firefox extension (recommended - catches links, downloads and local files)
     Extension file: $Src\dist\folio-firefox.xpi
     See README.md > "Firefox extension" for the 2-minute install.

  B) No extension: Firefox Settings > General > Applications >
     "Portable Document Format (PDF)" > "Use other..." and choose:
       $Opener

Command line:  $FolioCli file.pdf  |  status  |  stop
"@
