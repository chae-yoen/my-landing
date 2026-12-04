#!/bin/bash
# 깨비의 AI 숏폼 메이커 끄기
cd "$(dirname "$0")" || exit 1
node scripts/server-ctl.cjs stop
