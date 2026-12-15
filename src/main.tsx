import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ApplicationErrorBoundary } from './components/common/ApplicationErrorBoundary';
import { installApplicationErrorCapture } from './lib/supabaseBrowser';
import './index.css';

installApplicationErrorCapture();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ApplicationErrorBoundary>
      <App />
    </ApplicationErrorBoundary>
  </StrictMode>,
);
