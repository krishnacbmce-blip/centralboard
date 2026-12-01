import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Tier 1 Google Maps Platform quota & auth failure listener (Case A)
(window as unknown as { __gmpQuotaTriggered?: boolean }).__gmpQuotaTriggered = false;
(window as unknown as { gm_authFailure?: () => void }).gm_authFailure = () => {
  (window as unknown as { __gmpQuotaTriggered?: boolean }).__gmpQuotaTriggered = true;
  window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
};

const origConsoleError = console.error;
console.error = (...args: unknown[]) => {
  origConsoleError.apply(console, args);
  const msg = args.map((a) => String(a)).join(' ');
  if (msg.includes('OverQuotaMapError') || msg.includes('QuotaExceededError')) {
    (window as unknown as { __gmpQuotaTriggered?: boolean }).__gmpQuotaTriggered = true;
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
