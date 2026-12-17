import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import 'katex/dist/katex.min.css';
import './styles/themes.css';
import './styles/app.css';
import './styles/login.css';
import './styles/source-search.css';
import './styles/pdf-original.css';
import './styles/discussion.css';
import { App } from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
