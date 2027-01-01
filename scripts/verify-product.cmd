@echo off
setlocal
set "nodePath=%~dp0..\runtime\build-tools\node\node-v24.24.0-win-x64\node.exe"
if not exist "%nodePath%" set "nodePath=node.exe"
for %%T in (baseline calendar journal instance storage selection collector delivery desktop heartbeat heartbeat-receiver) do (
  "%nodePath%" "%~dp0verify-%%T.mjs"
  if errorlevel 1 exit /b 1
)
if /i "%~1"=="collector" exit /b 0
"%nodePath%" "%~dp0verify-panel.mjs"
exit /b %errorlevel%
