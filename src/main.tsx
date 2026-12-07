import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { bootstrapSession } from '@/api/auth';
import { App } from '@/app/App';

void bootstrapSession().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
