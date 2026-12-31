$Host.UI.RawUI.WindowTitle = "Super-Desktop-Remote - Build Installer EXE"
Set-Location "D:\Projects\Super-Desktop-Remote"
Write-Host "=== [1/2] Installing Electron & electron-builder ===" -ForegroundColor Cyan
npm install 2>&1 | Tee-Object -FilePath "D:\Projects\Super-Desktop-Remote\build.log"
if ($LASTEXITCODE -ne 0) {
  Write-Host "ERROR: npm install failed!" -ForegroundColor Red
  exit $LASTEXITCODE
}
Write-Host ""
Write-Host "=== [2/2] Building Windows NSIS Setup Installer (.exe) ===" -ForegroundColor Cyan
npm run build 2>&1 | Tee-Object -FilePath "D:\Projects\Super-Desktop-Remote\build.log" -Append
if ($LASTEXITCODE -ne 0) {
  Write-Host "ERROR: electron-builder failed!" -ForegroundColor Red
  exit $LASTEXITCODE
}
Write-Host ""
Write-Host "=== BUILD COMPLETE! Output in D:\Projects\Super-Desktop-Remote\dist ===" -ForegroundColor Green
Get-ChildItem "D:\Projects\Super-Desktop-Remote\dist" -Filter "*.exe" | Select-Object Name, Length, LastWriteTime
