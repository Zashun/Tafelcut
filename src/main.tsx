import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { HighlightPlayerWindow } from './components/HighlightPlayerWindow';
import './index.css';

const isHighlightPreviewWindow =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('highlightPreview') === '1';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isHighlightPreviewWindow ? <HighlightPlayerWindow /> : <App />}
  </StrictMode>
);
