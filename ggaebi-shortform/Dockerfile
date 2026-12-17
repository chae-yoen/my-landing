# 깨비의 AI 숏폼 메이커 — 클라우드 서버용 (Railway 등). PC에서 쓸 때는 필요 없어요.
FROM node:22-bookworm-slim

WORKDIR /app
# 설치 단계는 package 파일이 바뀔 때만 다시 (빌드 빠르게)
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY . .
RUN npm run build

# 클라우드 모드: 모든 접속은 비밀번호 로그인, 데이터는 /data (서버의 영구 저장소에 연결)
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    GGAEBI_CLOUD=1 \
    GGAEBI_DATA_DIR=/data \
    MALLOC_ARENA_MAX=2
# MALLOC_ARENA_MAX: 이미지 처리(sharp)가 스레드마다 메모리를 따로 잡아 쌓이는 걸 줄여요 (메모리 부족으로 렌더링이 멈추지 않게)
# 렌더링 CPU 수는 서버가 실제 할당량을 읽어서 자동으로 정해요 (GGAEBI_CPUS 변수로 직접 정할 수도 있어요)
EXPOSE 8080
CMD ["node", "server/index.js"]
