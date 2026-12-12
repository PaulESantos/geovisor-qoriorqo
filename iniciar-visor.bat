@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================
echo   GeoVisor Qoriorqo - BIM-GIS Digital Twin
echo ============================================
echo.

if not exist "backend\.venv\Scripts\python.exe" (
    echo [ERROR] No se encontro el entorno virtual Python en backend\.venv
    pause
    exit /b 1
)

:: Buscar npm en PATH o en rutas comunes de Windows
set "HAS_NODE=0"
where npm >nul 2>&1
if not errorlevel 1 set "HAS_NODE=1"

if "%HAS_NODE%"=="0" (
    for %%D in (
        "%ProgramFiles%\nodejs"
        "%ProgramFiles(x86)%\nodejs"
        "%LOCALAPPDATA%\Programs\nodejs"
        "%USERPROFILE%\.volta\bin"
    ) do (
        if exist "%%~D\npm.cmd" (
            set "PATH=%%~D;%PATH%"
            set "HAS_NODE=1"
            goto :launch
        )
    )
)

:launch
if "%HAS_NODE%"=="1" (
    echo [Modo Desarrollo] Iniciando Backend Python ^(8000^) + Vite ^(3001^)...
    start "GeoVisor Backend Python (8000)" cmd /k "cd /d ""%~dp0"" && backend\.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000"
    timeout /t 2 /nobreak >nul
    call npm run dev
) else (
    echo [Modo Python Standalone] Iniciando GeoVisor en http://127.0.0.1:8000/geovisor/ ...
    echo ^(Node.js no detectado; sirviendo frontend compilado desde dist/^)
    echo.
    start "" cmd /c "timeout /t 2 /nobreak >nul && start "" "http://127.0.0.1:8000/geovisor/""
    "backend\.venv\Scripts\python.exe" -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000
)
