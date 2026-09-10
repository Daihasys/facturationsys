import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { AuthProvider } from './context/AuthContext';
import { installApiInterceptor } from './utils/api';
import './index.css';

// Debe instalarse antes de que se monte nada: a partir de aquí toda llamada al
// backend viaja con el token de sesión.
installApiInterceptor();

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(
  <React.StrictMode>
    <AuthProvider>
      <App />
    </AuthProvider>
  </React.StrictMode>
);
