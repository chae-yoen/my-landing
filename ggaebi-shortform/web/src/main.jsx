import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { registerServiceWorker } from './upload.js';
import './styles.css';

createRoot(document.getElementById('root')).render(<App />);

// 백그라운드 업로드·완성 알림용 서비스 워커 (인터넷 주소(https)나 이 PC(localhost)에서만 동작)
registerServiceWorker();
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'open' && e.data.url) window.location.href = e.data.url;
});
