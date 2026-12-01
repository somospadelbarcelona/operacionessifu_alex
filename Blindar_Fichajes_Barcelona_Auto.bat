@echo off
chcp 65001 >nul
title INSTALADOR CENTINELA 24x7 - CONTROL HORARIO BARCELONA (0801)
color 0A
cd /d "%~dp0"

echo =================================================================
echo   GUARDIAN CENTINELA 24x7 - GRUPO SIFU BARCELONA (0801)
echo   Blindaje automatico de fichajes CTI y carteras de gestores
echo =================================================================
echo.

set "STARTUP_DIR=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "VBS_FILE=%STARTUP_DIR%\SIFU_BCN_Fichajes_Auto.vbs"
set "GUARDIAN_SCRIPT=%~dp0guardian_fichajes_bcn.py"

echo [1/3] Configurando arranque invisible permanente con Windows...
(
echo Set WshShell = CreateObject^("WScript.Shell"^)
echo WshShell.Run "pythonw.exe """ ^& "%GUARDIAN_SCRIPT%" ^& """", 0, False
) > "%VBS_FILE%"

if exist "%VBS_FILE%" (
    echo       -^> Configurado con exito en la carpeta de Inicio de Windows.
) else (
    echo       -^> Aviso: No se pudo escribir en Startup, se ejecutara localmente.
)

echo [2/3] Verificando e iniciando servidor de fichajes (puerto 5006)...
python guardian_fichajes_bcn.py --once

echo.
echo [3/3] Activando Centinela en segundo plano permanente...
start "" pythonw.exe "%GUARDIAN_SCRIPT%"

echo.
echo =================================================================
echo   [EXITO TOTAL] SISTEMA BLINDADO CON EXITO
echo.
echo   * Cada vez que enciendas el ordenador, el vigilante arrancara solo.
echo   * Si el servidor se apaga o se cae, se reinicia solo en 3 segundos.
echo   * Revisa automáticamente el blindaje de carteras (BCN 0801 + Girona 1701).
echo   * Mantiene a Maria Cristina (00052055) con Sonia Canete y tus 63 operarios (17 BCN + 46 Girona).
echo   * No necesitas abrir consolas ni tocar comandos.
echo =================================================================
echo.
timeout /t 3 >nul
exit /b 0
