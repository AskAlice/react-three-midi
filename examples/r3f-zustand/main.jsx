import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { setConsoleFunction } from 'three';
import '../shared/demo.css';
import App from './App';
import './night.css';

// @react-three/fiber 9 builds its store on THREE.Clock, which three r183 and later report as
// deprecated on every page load. Nothing in an app can act on that, so that one line is dropped
// until fiber moves to THREE.Timer. Everything else three says still reaches the console.
setConsoleFunction((type, message, ...rest) => {
  if (type === 'warn' && message.startsWith('THREE.Clock: This module has been deprecated')) return;
  console[type](message, ...rest);
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
