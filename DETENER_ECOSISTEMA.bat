@echo off
chcp 65001 >nul
title Detener ecosistema WhatsPower
echo.
echo  Deteniendo CRM + WHATSPOWER (2A) + ULTRA (2B) + Puente QR...
echo.
node "%~dp0scripts\arrancar-ecosistema.mjs" --stop
if errorlevel 1 (
  echo.
  echo [AVISO] Quedan procesos en los puertos del ecosistema que el script NO
  echo         reconoce como suyos ^(por ejemplo, un servicio arrancado a mano^).
  echo.
  choice /c SN /n /m "  Detenerlos tambien? [S]i / [N]o: "
  if errorlevel 2 goto quedan
  echo.
  node "%~dp0scripts\arrancar-ecosistema.mjs" --stop --forzar
  if errorlevel 1 goto quedan
)
echo.
echo [OK] Todo detenido. Ya puedes cerrar esta ventana.
timeout /t 4 >nul
exit /b 0

:quedan
echo.
echo [ERROR] Algo quedo vivo. Mira el detalle arriba.
echo.
pause
exit /b 1