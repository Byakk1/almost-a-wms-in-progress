import React from 'react';
import ReactDOM from 'react-dom/client';
import { unstableSetRender } from 'antd';
import { ThemedAppRoot } from './ThemedAppRoot';
import './index.css';

// React 19 compatibility patch for antd 5 imperative feedback portals
type ContainerWithRoot = (Element | DocumentFragment) & { _reactRoot?: ReactDOM.Root };
unstableSetRender((node, container: ContainerWithRoot) => {
  container._reactRoot ||= ReactDOM.createRoot(container);
  const root = container._reactRoot;
  root.render(node);
  return async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    root.unmount();
  };
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ThemedAppRoot />
  </React.StrictMode>
);

// P0-4: Register lightweight native PWA Service Worker for offline PDA shell resilience
if (typeof window !== 'undefined' && 'serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Non-fatal in non-HTTPS/restricted browser contexts
    });
  });
}
