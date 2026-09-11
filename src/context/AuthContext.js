import React, { createContext, useState, useContext, useEffect } from 'react';
import api, { setAuthToken } from '../utils/apiClient';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [user, setUser] = useState(null);
  const [userPermissions, setUserPermissions] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [authToken, setAuthTokenState] = useState(null);

  useEffect(() => {
    const storedUser = localStorage.getItem('authUser');
    if (storedUser) {
      const parsedUser = JSON.parse(storedUser);
      // Asegurar que `id` exista incluso si el usuario se guardó antes del normalize
      if (!parsedUser.id && parsedUser.userId) {
        parsedUser.id = parsedUser.userId;
        localStorage.setItem('authUser', JSON.stringify(parsedUser));
      }
      // Restaurar token de sesión si existe
      if (parsedUser.token) {
        setAuthToken(parsedUser.token);
        setAuthTokenState(parsedUser.token);
      }
      setUser(parsedUser);
      setIsAuthenticated(true);
      const storedPermissions = localStorage.getItem('userPermissions');
      if (storedPermissions) {
        setUserPermissions(JSON.parse(storedPermissions));
      }
    }
    setIsLoading(false);
  }, []);

  const refreshPermissions = async () => {
    if (!user || !user.id) return;
    try {
      const permissions = await api.get(`/api/users/${user.id}/permissions`);
      setUserPermissions(permissions);
      localStorage.setItem('userPermissions', JSON.stringify(permissions));

      const updatedUser = { ...user, permissions };
      setUser(updatedUser);
      localStorage.setItem('authUser', JSON.stringify(updatedUser));
    } catch (error) {
      console.error('Error refreshing permissions:', error);
    }
  };

  useEffect(() => {
    if (isAuthenticated) {
      refreshPermissions();
    }
  }, [isAuthenticated]);

  const login = (userData) => {
    // Normalize: el servidor devuelve "userId", pero usamos "id" internamente
    const normalizedUser = {
      ...userData,
      id: userData.userId,  // <-- soluciona el mismatch userId → id
    };
    localStorage.setItem('authUser', JSON.stringify(normalizedUser));
    if (userData.token) {
      setAuthToken(userData.token);
      setAuthTokenState(userData.token);
    }
    setUser(normalizedUser);
    setIsAuthenticated(true);
    if (userData.permissions && Array.isArray(userData.permissions)) {
      setUserPermissions(userData.permissions);
      localStorage.setItem('userPermissions', JSON.stringify(userData.permissions));
    } else {
      setUserPermissions([]);
      localStorage.removeItem('userPermissions');
    }
  };

  const logout = async () => {
    try {
      if (user && user.id) {
        await api.post('/api/auth/logout', { userId: user.id, username: user.username });
      }
    } catch (error) {
      console.error('Error logging out:', error);
    } finally {
      setAuthToken(null);
      setAuthTokenState(null);
      localStorage.removeItem('authUser');
      localStorage.removeItem('userPermissions');
      setUser(null);
      setIsAuthenticated(false);
      setUserPermissions([]);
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
    user, // Expose user data
    userPermissions,
    hasPermission,
    refreshPermissions,
    token: authToken,  // Expose auth token for components using raw fetch
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  return useContext(AuthContext);
};

