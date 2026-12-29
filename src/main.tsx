import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';
import { installApiAuthFetch } from './services/apiAuth';

// 必須在任何元件發出請求之前安裝；以 try/catch 保護避免預覽環境限制造成白屏（#123 / #133）
try {
  installApiAuthFetch();
} catch (err) {
  console.warn('[main] installApiAuthFetch failed; continuing with explicit apiFetch():', err);
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <ErrorBoundary sectionLabel="Web Voice Bot 控制台">
        <App />
      </ErrorBoundary>
    </StrictMode>
  );
}
