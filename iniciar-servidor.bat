@echo off
title CONTROL_VAS - Servidor
cd /d "%~dp0"
echo ============================================
echo   CONTROL_VAS - iniciando servidor...
echo   Deixe esta janela aberta enquanto usar o app
echo ============================================
node server.js
pause
