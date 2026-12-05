import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './styles/global.css';

const localLab = import.meta.env.DEV && ['localhost', '127.0.0.1'].includes(location.hostname) &&
  new URLSearchParams(location.search).has('gazeLab');
const Root = localLab ? React.lazy(() => import('./pages/GazeLabPage')) : App;
ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <React.Suspense fallback={<p>Loading gaze lab…</p>}><Root /></React.Suspense>
  </React.StrictMode>
);
