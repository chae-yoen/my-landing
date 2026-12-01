import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  optimizeDeps: { include: ['heic2any'] },
  // 크롬 프로필·캡처·서버 코드는 화면 새로고침 감시 대상에서 제외
  server: { watch: { ignored: ['**/.naver-profile/**', '**/naver-debug.png', '**/server/**', '**/tests/**'] } },
});
