@echo off
chcp 65001 >nul
title Detener ecosistema WhatsPower
echo.
echo  Deteniendo CRM + WHATSPOWER (2A) + ULTRA (2B) + Puente QR...
echo.
node "%~dp0scripts\arrancar-ecosistema.mjs" --stop
if errorlevel 1 (
  echo.
  echo [ERROR] Algo quedo vivo. Mira el detalle arriba.
  echo.
  pause
  exit /b 1
)
echo.
echo [OK] Todo detenido. Ya puedes cerrar esta ventana.
timeout /t 4 >nul
exit /b 0
