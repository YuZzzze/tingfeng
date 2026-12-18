@echo off
setlocal
pushd "%~dp0"
if /i "%~1"=="qq" goto bot
if /i "%~1"=="web" goto web
if /i "%~1"=="run" goto service
"tools\node.exe" src\cli.ts %*
goto done
:bot
"tools\node.exe" src\qq-setup.ts "%~2"
goto done
:web
"tools\node.exe" src\panel.ts open
goto done
:service
"tools\node.exe" src\service.ts "%~2"
:done
set result=%errorlevel%
popd
exit /b %result%
