@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
title SUBIR CAMBIOS A GITHUB - operacionessifu_alex
color 0F

cd /d "%~dp0"

set "REPO_URL=https://github.com/somospadelbarcelona/operacionessifu_alex.git"
set "WEB_URL=https://somospadelbarcelona.github.io/operacionessifu_alex/"
set "GIT_USER=somospadelbarcelona"
set "GIT_EMAIL=somospadelbarcelona@gmail.com"
set "BRANCH=main"

echo ====================================================================
echo   SUBIR CAMBIOS AUTOMATICAMENTE A GITHUB
echo   Repositorio : https://github.com/somospadelbarcelona/operacionessifu_alex
echo   Cuenta      : %GIT_EMAIL%
echo   Web         : %WEB_URL%
echo ====================================================================
echo.

where git >nul 2>&1
if errorlevel 1 (
    if exist "%ProgramFiles%\Git\cmd\git.exe" set "PATH=%ProgramFiles%\Git\cmd;%PATH%"
    if exist "%ProgramFiles(x86)%\Git\cmd\git.exe" set "PATH=%ProgramFiles(x86)%\Git\cmd;%PATH%"
    if exist "%LOCALAPPDATA%\Programs\Git\cmd\git.exe" set "PATH=%LOCALAPPDATA%\Programs\Git\cmd;%PATH%"
    for /d %%D in ("%LOCALAPPDATA%\GitHubDesktop\app-*") do (
        if exist "%%~D\resources\app\git\cmd\git.exe" set "GHD_GIT=%%~D\resources\app\git\cmd"
    )
    if defined GHD_GIT set "PATH=!GHD_GIT!;%PATH%"
)

where git >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Git no esta instalado o no esta en el PATH.
    pause
    exit /b 1
)

if not exist ".git" (
    git init -b %BRANCH%
)

echo [1/5] Configurando cuenta, rutas largas y repositorio remoto...
git config user.name "%GIT_USER%"
git config user.email "%GIT_EMAIL%"
git config core.longpaths true
git config core.safecrlf false

git remote get-url origin >nul 2>&1
if errorlevel 1 (
    git remote add origin "%REPO_URL%"
) else (
    git remote set-url origin "%REPO_URL%"
)

for /f "delims=" %%b in ('git rev-parse --abbrev-ref HEAD 2^>nul') do set "CURRENT_BRANCH=%%b"
if not "%CURRENT_BRANCH%"=="" set "BRANCH=%CURRENT_BRANCH%"

echo [2/5] Preparando todos los cambios...
git add -A
if errorlevel 1 (
    echo [ERROR] No se pudieron preparar los archivos para subir.
    pause
    exit /b 1
)

echo [3/5] Comprobando si hay cambios nuevos...
git diff --cached --quiet
if errorlevel 1 (
    for /f %%i in ('powershell -NoProfile -Command "Get-Date -Format 'yyyy-MM-dd HH:mm:ss'"') do set "FECHA=%%i"
    if "!FECHA!"=="" set "FECHA=%date% %time%"
    echo       Guardando commit: "Actualizacion automatica !FECHA!"
    git commit -m "Actualizacion automatica !FECHA!"
    if errorlevel 1 (
        echo [ERROR] No se pudo crear el commit.
        pause
        exit /b 1
    )
) else (
    echo       No habia cambios nuevos por guardar; comprobando si falta subir commits...
)

echo [4/5] Subiendo cambios a GitHub (rama %BRANCH%)...
git push -u origin "%BRANCH%"
if errorlevel 1 (
    echo.
    echo [AVISO] Sincronizando con el historial remoto de GitHub...
    git pull --rebase --autostash origin "%BRANCH%" >nul 2>&1
    if errorlevel 1 (
        git rebase --abort >nul 2>&1
        echo [AVISO] Historial remoto distinto. Publicando tu version local actual en GitHub...
        git push --force -u origin "%BRANCH%"
        if errorlevel 1 (
            echo.
            echo ====================================================================
            echo   [ERROR] No se pudo subir a GitHub.
            echo   Si se abrio una ventana de inicio de sesion, entra con:
            echo   %GIT_EMAIL%
            echo   y vuelve a ejecutar SUBIR CAMBIOS.bat
            echo ====================================================================
            pause
            exit /b 1
        )
    ) else (
        git push -u origin "%BRANCH%"
        if errorlevel 1 (
            echo [ERROR] Fallo al subir a GitHub tras sincronizar.
            pause
            exit /b 1
        )
    )
)

echo.
echo [5/5] Finalizado.
echo ====================================================================
echo   [OK] TODOS LOS CAMBIOS SE HAN SUBIDO CORRECTAMENTE A GITHUB
echo   Web (tarda 1-2 minutos en actualizarse):
echo   %WEB_URL%
echo ====================================================================
echo.
timeout /t 5 >nul
exit /b 0
