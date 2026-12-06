import React from 'react';
import { createRoot } from 'react-dom/client';
import { TavernWorkspace } from './components/TavernWorkspace.js';
import stylesText from './styles.css';

const style = document.createElement('style');
style.id = 'dsh-sillytavern-styles';
style.textContent = stylesText;
document.head.appendChild(style);

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(React.createElement(TavernWorkspace));
}
