import React, { createContext, useState, useContext, useEffect, useCallback, useRef } from 'react';
import { BASE_URL, guardarToken, leerToken, borrarToken, setSessionExpiredHandler } from '../utils/api';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [user, setUser] = useState(null);
  const [userPermissions, setUserPermissions] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionMessage, setSessionMessage] = useState(null);

  // Evita que varias respuestas 401 seguidas disparen varios cierres de sesión.
  const cerrandoSesion = useRef(false);

  /** Limpia el estado local. No llama al backend. */
  const limpiarSesionLocal = useCallback(() => {
    try {
      localStorage.removeItem('authUser');
      localStorage.removeItem('userPermissions');
    } catch (error) {
      console.error('Error limpiando la sesión local:', error);
    }
    borrarToken();
    setUser(null);
    setIsAuthenticated(false);
    setUserPermissions([]);
  }, []);

  useEffect(() => {
    // La sesión local solo se restaura si además hay token: sin token, el
    // backend rechazaría todo y la interfaz quedaría vacía aparentando estar
    // dentro.
    const storedUser = localStorage.getItem('authUser');
    const token = leerToken();

    if (storedUser && token) {
      setUser(JSON.parse(storedUser));
      setIsAuthenticated(true);
      const storedPermissions = localStorage.getItem('userPermissions');
      if (storedPermissions) {
        setUserPermissions(JSON.parse(storedPermissions));
      }
    } else if (storedUser) {
      limpiarSesionLocal();
    }

    setIsLoading(false);
  }, [limpiarSesionLocal]);

  // Cuando el backend responde 401 (sesión inválida o caducada), la aplicación
  // vuelve al login en lugar de seguir mostrando pantallas que fallan.
  useEffect(() => {
    setSessionExpiredHandler((mensaje) => {
      if (cerrandoSesion.current) return;
      cerrandoSesion.current = true;
      setSessionMessage(mensaje || 'La sesión expiró. Inicia sesión de nuevo.');
      limpiarSesionLocal();
      setTimeout(() => { cerrandoSesion.current = false; }, 1000);
    });
  }, [limpiarSesionLocal]);

  // El login devuelve el identificador en `userId`, no en `id`. Comprobar
  // `user.id` hacía que esta función retornara siempre en la primera línea y
  // que los permisos nunca se refrescaran tras iniciar sesión.
  const refreshPermissions = useCallback(async () => {
    if (!user || !user.userId) return;
    try {
      const response = await fetch(`${BASE_URL}/api/users/${user.userId}/permissions`);
      if (response.ok) {
        const permissions = await response.json();
        setUserPermissions(permissions);
        localStorage.setItem('userPermissions', JSON.stringify(permissions));

        const updatedUser = { ...user, permissions };
        setUser(updatedUser);
        localStorage.setItem('authUser', JSON.stringify(updatedUser));
      }
    } catch (error) {
      console.error('Error refreshing permissions:', error);
    }
  }, [user]);

  useEffect(() => {
    if (isAuthenticated) {
      refreshPermissions();
    }
    // Solo al entrar: refreshPermissions cambia con `user` y volvería a lanzarse
    // en bucle si se incluyera en las dependencias.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const login = (userData) => {
    setSessionMessage(null);

    // El token de sesión se guarda aparte del perfil: el interceptor de api.js
    // lo lee de ahí para cada petición al backend.
    guardarToken(userData.token);

    const { token, ...perfil } = userData;
    localStorage.setItem('authUser', JSON.stringify(perfil));
    setUser(perfil);
    setIsAuthenticated(true);

    if (Array.isArray(perfil.permissions)) {
      setUserPermissions(perfil.permissions);
      localStorage.setItem('userPermissions', JSON.stringify(perfil.permissions));
    } else {
      setUserPermissions([]);
      localStorage.removeItem('userPermissions');
    }
  };

  const logout = async () => {
    try {
      // El backend identifica la sesión por el token de la cabecera, no por lo
      // que diga el cuerpo de la petición.
      if (leerToken()) {
        await fetch(`${BASE_URL}/api/auth/logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        });
      }
    } catch (error) {
      console.error('Error logging out:', error);
    } finally {
      limpiarSesionLocal();
    }
  };

  const hasPermission = (permissionName) => {
    return userPermissions.includes(permissionName);
  };

  const value = {
    isAuthenticated,
    isLoading,
    login,
    logout,
    user,
    userPermissions,
    hasPermission,
    refreshPermissions,
    sessionMessage,
    clearSessionMessage: () => setSessionMessage(null),
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  return useContext(AuthContext);
};
