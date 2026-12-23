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
import { api } from './lib/api';
import { setLanguagePreferences } from './lib/language';

// A local preferences request avoids flashing the wrong language while account
// and proxy status are still loading. A disconnected server must still show a UI.
async function start() {
  try {
    setLanguagePreferences(await api.getLanguages());
  } catch {
    setLanguagePreferences({ uiLanguage: 'system' });
  }
  createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
}
void start();
