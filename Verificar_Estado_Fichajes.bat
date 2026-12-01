@echo off
chcp 65001 >nul
title AUDITORIA GENERAL DE FICHAJES - BARCELONA (0801) Y GIRONA (1701) | CARTERA COSCOLIN
color 0B
cd /d "%~dp0"

python scripts\verificar_fichajes_bcn.py

timeout /t 3 >nul
exit /b %errorlevel%
