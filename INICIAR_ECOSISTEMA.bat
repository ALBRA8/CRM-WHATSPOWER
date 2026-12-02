@echo off
chcp 65001 >nul
REM INICIAR_ECOSISTEMA.bat - Arranque unificado con un clic
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] No se encontro Node.js en el PATH.
  pause
  exit /b 1
)
node "%~dp0scripts\arrancar-ecosistema.mjs" %*
if errorlevel 1 (
  echo.
  echo [ERROR] No se pudo iniciar el ecosistema completo.
  pause
  exit /b 1
)
exit /b 0
