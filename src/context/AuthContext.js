import React, { createContext, useState, useContext, useEffect, useCallback, useRef } from 'react';
import api, { setAuthToken } from '../utils/apiClient';
import { guardarToken, leerToken, borrarToken, setSessionExpiredHandler } from '../utils/api';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [user, setUser] = useState(null);
  const [userPermissions, setUserPermissions] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionMessage, setSessionMessage] = useState(null);

  // Evita que varias respuestas 401 seguidas disparen varios cierres de sesión.
  const cerrandoSesion = useRef(false);

  /**
   * El token vive en un único sitio (`localStorage.authToken`) y se reparte a
   * los dos caminos que salen hacia el backend:
   *   - `apiClient`, que usan las pantallas ya migradas.
   *   - el interceptor de `utils/api.js`, que cubre las llamadas a `fetch` que
   *     todavía no se han migrado.
   * Si solo se alimentara uno, media aplicación perdería la sesión.
   */
  const repartirToken = useCallback((token) => {
    guardarToken(token);
    setAuthToken(token || null);
  }, []);

  const limpiarSesionLocal = useCallback(() => {
    try {
      localStorage.removeItem('authUser');
      localStorage.removeItem('userPermissions');
    } catch (error) {
      console.error('Error limpiando la sesión local:', error);
    }
    borrarToken();
    setAuthToken(null);
    setUser(null);
    setIsAuthenticated(false);
    setUserPermissions([]);
  }, []);

  useEffect(() => {
    // La sesión local solo se restaura si además hay token: sin token el
    // backend rechazaría todo y la interfaz quedaría vacía aparentando estar
    // dentro.
    const storedUser = localStorage.getItem('authUser');
    const token = leerToken();

    if (storedUser && token) {
      const parsed = JSON.parse(storedUser);
      // El servidor devuelve `userId`; algunas pantallas usan `id`. Se
      // mantienen los dos para que ninguna quede a medias.
      if (!parsed.id && parsed.userId) parsed.id = parsed.userId;
      if (!parsed.userId && parsed.id) parsed.userId = parsed.id;

      repartirToken(token);
      setUser(parsed);
      setIsAuthenticated(true);

      const storedPermissions = localStorage.getItem('userPermissions');
      if (storedPermissions) {
        setUserPermissions(JSON.parse(storedPermissions));
      }
    } else if (storedUser) {
      limpiarSesionLocal();
    }

    setIsLoading(false);
  }, [limpiarSesionLocal, repartirToken]);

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

  const refreshPermissions = useCallback(async () => {
    const id = user && (user.id || user.userId);
    if (!id) return;
    try {
      const permissions = await api.get(`/api/users/${id}/permissions`);
      setUserPermissions(permissions);
      localStorage.setItem('userPermissions', JSON.stringify(permissions));

      const updatedUser = { ...user, permissions };
      setUser(updatedUser);
      localStorage.setItem('authUser', JSON.stringify(updatedUser));
    } catch (error) {
      console.error('Error refreshing permissions:', error);
    }
  }, [user]);

  useEffect(() => {
    if (isAuthenticated) {
      refreshPermissions();
    }
    // Solo al entrar: refreshPermissions cambia con `user` y volvería a
    // lanzarse en bucle si se incluyera en las dependencias.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const login = (userData) => {
    setSessionMessage(null);

    // El token no se guarda dentro del perfil: va aparte, y el perfil queda
    // limpio en localStorage.
    const { token, ...perfil } = userData;
    perfil.id = userData.userId;
    perfil.userId = userData.userId;

    repartirToken(token);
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
        await api.post('/api/auth/logout', {});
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
