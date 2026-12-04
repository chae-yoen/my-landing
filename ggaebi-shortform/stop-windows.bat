@echo off
chcp 65001 > nul
title 깨비의 AI 숏폼 메이커 끄기
cd /d "%~dp0"
node scripts\server-ctl.cjs stop
timeout /t 4 > nul
