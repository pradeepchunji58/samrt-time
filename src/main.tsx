import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {initRuntimeConfig} from './config/runtime.ts';
import './index.css';

async function bootstrap() {
  const cfg = await initRuntimeConfig();

  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register(`${cfg.basePath}sw.js`, {scope: cfg.basePath})
        .catch(() => undefined);
    });
  }

  createRoot(document.getElementById('root')!).render(<App />);
}

void bootstrap();
