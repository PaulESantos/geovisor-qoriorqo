@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ==================================================
echo   GeoVisor Qoriorqo - Backend Python (FastAPI)
echo ==================================================
echo.

if not exist "backend\.venv\Scripts\python.exe" (
    echo [ERROR] No se encontro el entorno virtual en backend\.venv
    echo Ejecuta: python -m venv backend\.venv ^&^& backend\.venv\Scripts\python -m pip install -r backend\requirements.txt
    pause
    exit /b 1
)

echo Iniciando GeoVisor en http://127.0.0.1:8000/geovisor/ ...
echo Documentacion API en http://127.0.0.1:8000/docs
echo.

:: Abrir el navegador en segundo plano tras 2 segundos
start "" cmd /c "timeout /t 2 /nobreak >nul && start "" "http://127.0.0.1:8000/geovisor/""

"backend\.venv\Scripts\python.exe" -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000
