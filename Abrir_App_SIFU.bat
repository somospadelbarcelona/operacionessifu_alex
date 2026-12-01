@echo off
chcp 65001 >nul
title SIFU OPERACIONES - ACCESO RAPIDO
cd /d "%~dp0"

echo Iniciando SIFU Operaciones (App + Backoffice Admin)...
start /B "" python sifu_unified_api.py
timeout /t 2 /nobreak >nul
start "" "http://127.0.0.1:5010/"
exit /b 0
