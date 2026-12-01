@echo off
chcp 65001 >nul
title AUDITOR Y RECONCILIADOR AUTONOMO SAP HO - GRUPO SIFU
color 0E
cd /d "%~dp0"

echo ==============================================================================
echo   AUDITOR Y RECONCILIADOR AUTONOMO SAP S/4HANA HO ^<--^> APP SIFU
echo   Detecta bajas definitivas, discrepancias de DNI/nombre/gestor y alinea
echo   al 100%% los trabajadores con SAP HO en tiempo real.
echo ==============================================================================
echo.

set "PYCMD=python"
where python >nul 2>nul
if %errorlevel% equ 0 goto :run_audit
if exist "%LOCALAPPDATA%\Microsoft\WindowsApps\python.exe" (
    set "PYCMD=%LOCALAPPDATA%\Microsoft\WindowsApps\python.exe"
    goto :run_audit
)

echo [ERROR] Python no encontrado en el sistema.
pause
exit /b 1

:run_audit
"%PYCMD%" auditor_reconciliador_ho.py
if %errorlevel% neq 0 (
    echo.
    echo [AVISO] No se pudo completar la auditoria. Revisa que la VPN Ivanti este conectada.
    timeout /t 3 >nul
    exit /b 1
)

echo.
echo [LISTO] Trabajadores reconciliados 100%% con SAP HO. Refresca el navegador (Ctrl+F5).
timeout /t 3 >nul
exit /b 0
