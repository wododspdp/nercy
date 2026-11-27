/** Standalone wrapper: its only job is to mount the demo into the page. */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Diagnostic } from './Diagnostic.js';

const el = document.getElementById('root');
if (!el) throw new Error('нет #root: разметка страницы не совпадает с index.html');

createRoot(el).render(
  <StrictMode>
    <Diagnostic />
  </StrictMode>,
);
