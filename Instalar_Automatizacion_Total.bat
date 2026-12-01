@echo off
chcp 65001 >nul
title INSTALADOR AUTOMATIZACION TOTAL DE BATS - BCN SIFU
color 0A
cd /d "%~dp0"

if not exist "logs" mkdir "logs"

REM Crear lanzador VBS invisible para que los BATs automaticos se ejecuten sin ventanas emergentes
set "VBS_AUTO=%~dp0logs\run_auto_silent.vbs"
(
echo Set WshShell = CreateObject^("WScript.Shell"^)
echo WshShell.Run """%~dp0Auto_Ejecutar_Todo.bat""", 0, False
) > "%VBS_AUTO%"

set "VBS_BOOT=%~dp0logs\run_boot_silent.vbs"
(
echo Set WshShell = CreateObject^("WScript.Shell"^)
echo WshShell.Run """%~dp0Blindar_Fichajes_Barcelona_Auto.bat""", 0, False
) > "%VBS_BOOT%"

echo [1/2] Registrando tarea programada cada 30 minutos (SIFU_Auto_Sincronizar_HO)...
schtasks /Create /TN "SIFU_Auto_Sincronizar_HO" /TR "wscript.exe \"%VBS_AUTO%\"" /SC MINUTE /MO 30 /F

echo [2/2] Registrando arranque automatico al iniciar sesion en Startup de usuario...
copy /Y "%VBS_BOOT%" "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\SIFU_Auto_Arranque_Servicios.vbs" >nul
if %errorlevel% equ 0 (
    echo Correcto: arranque automatico instalado en Startup del usuario.
) else (
    echo [AVISO] No se pudo copiar a Startup.
)

echo.
echo [OK] Todos los BATs quedan configurados en modo 100%% automatico y desatendido.
exit /b 0
