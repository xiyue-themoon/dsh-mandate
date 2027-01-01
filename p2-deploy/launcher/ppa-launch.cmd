@echo off
REM ============================================================================
REM  PPA launcher shim (W2-3 v0).  All logic lives in launcher\ppa-run.mjs --
REM  batch is only here so a double-click works and a console window appears.
REM  No registry access, no PATH assumptions, no system Node required.
REM
REM  chcp 65001: the launcher prints Chinese; without this a default GBK console
REM  turns it into mojibake (2026-11-19).
REM ============================================================================
chcp 65001 >nul
setlocal EnableExtensions
title Plant Protection Assistant
"%~dp0node.exe" "%~dp0launcher\ppa-run.mjs" %*
if errorlevel 1 pause
endlocal
exit /b 0
