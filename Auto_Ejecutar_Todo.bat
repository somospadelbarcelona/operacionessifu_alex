@echo off
chcp 65001 >nul
title ORQUESTADOR AUTOMATICO COMPLETO - BCN SIFU
cd /d "%~dp0"

if not exist "logs" mkdir "logs"
set "LOGFILE=%~dp0logs\auto_bats.log"

echo ============================================================================== >> "%LOGFILE%"
echo [%date% %time%] INICIO EJECUCION AUTOMATICA COMPLETA >> "%LOGFILE%"
echo ============================================================================== >> "%LOGFILE%"

REM 1. Asegurar servicios puente (5005) y live server (5006)
netstat -ano | findstr :5005 >nul 2>nul
if %errorlevel% neq 0 (
    echo [%date% %time%] Arrancando supervisor_bridge.py (5005)... >> "%LOGFILE%"
    start "" /min pythonw.exe "%~dp0supervisor_bridge.py"
    timeout /t 2 /nobreak >nul
)

netstat -ano | findstr :5006 >nul 2>nul
if %errorlevel% neq 0 (
    echo [%date% %time%] Arrancando fichajes_live_server.py (5006)... >> "%LOGFILE%"
    start "" /min pythonw.exe "%~dp0fichajes_live_server.py"
    timeout /t 2 /nobreak >nul
)

REM 2. Sincronizacion Maestra SAP HO (incluye auditor_reconciliador_ho.py)
echo [%date% %time%] Ejecutando Sincronizar_Todo_HO.bat... >> "%LOGFILE%"
call "%~dp0Sincronizar_Todo_HO.bat" >> "%LOGFILE%" 2>&1

REM 3. Auditoria y Reconciliacion Autonoma HO (garantia extra de paridad 100%%)
echo [%date% %time%] Ejecutando Auditar_Y_Reconciliar_HO.bat... >> "%LOGFILE%"
call "%~dp0Auditar_Y_Reconciliar_HO.bat" >> "%LOGFILE%" 2>&1

REM 4. Verificacion de estado de fichajes BCN + Girona
echo [%date% %time%] Ejecutando Verificar_Estado_Fichajes.bat... >> "%LOGFILE%"
call "%~dp0Verificar_Estado_Fichajes.bat" >> "%LOGFILE%" 2>&1

REM 5. Publicacion automatica en GitHub
echo [%date% %time%] Ejecutando Publicar_En_GitHub.bat... >> "%LOGFILE%"
call "%~dp0Publicar_En_GitHub.bat" >> "%LOGFILE%" 2>&1

echo [%date% %time%] FIN EJECUCION AUTOMATICA COMPLETA >> "%LOGFILE%"
exit /b 0
