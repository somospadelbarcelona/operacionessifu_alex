@echo off
chcp 65001 >nul
title SIFU UNIFIED BRAIN PRO v2.0 (Puerto 5010)
cd /d "%~dp0"

echo ============================================================================
echo   SIFU OPERACIONES - CEREBRO UNIFICADO PRO (SQLite WAL + FastAPI + IA)
echo   Delegacion Barcelona (0801) ^& Girona (1701)
echo ============================================================================
echo.
echo [1/2] Iniciando SIFU Unified Brain API en http://127.0.0.1:5010 ...
python sifu_unified_api.py
pause
