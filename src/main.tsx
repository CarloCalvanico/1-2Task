import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import { detectMode } from './platform/mode';

const container = document.getElementById('root');
if (container) {
  createRoot(container).render(
    <StrictMode>
      <App mode={detectMode(window)} />
    </StrictMode>,
  );
}
