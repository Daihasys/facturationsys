import React from "react";
import { HashRouter, Routes, Route, Navigate } from "react-router-dom";
import Layout from "./components/layout/Layout";
import Dashboard from "./components/dashboard/Dashboard";
import Products from "./components/pages/Products";
import Sales from "./components/pages/Sales";
import SalesList from "./components/pages/SalesList";
import Categories from "./components/pages/Categories";
import Reports from "./components/pages/Reports";
import Users from "./components/pages/Users";
import Roles from "./components/pages/Roles";
import Backup from "./components/pages/Backup";
import Login from "./components/auth/Login";
import PasswordRecovery from "./components/auth/PasswordRecovery";
import Settings from "./components/pages/Settings";
import ErrorReports from "./components/pages/ErrorReports";
import Offers from "./components/pages/Offers";
import ErrorBoundary from "./components/ErrorBoundary";
import { useAuth } from "./context/AuthContext";
import "./index.css";

// Comprueba que haya sesión iniciada.
const ProtectedRoute = ({ children }) => {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return <div>Cargando...</div>; // Or a loading spinner
  }

  return isAuthenticated ? children : <Navigate to="/login" />;
};

/**
 * Comprueba además el permiso de la pantalla.
 *
 * Antes las rutas solo miraban `isAuthenticated`, así que un vendedor podía
 * escribir #/users o #/roles a mano y entrar. El backend ya rechaza esas
 * llamadas, pero sin esta comprobación vería una pantalla rota en lugar de un
 * aviso claro.
 */
const PermissionRoute = ({ required, children }) => {
  const { hasPermission } = useAuth();
  const permisos = Array.isArray(required) ? required : [required];

  if (!permisos.some((permiso) => hasPermission(permiso))) {
    return (
      <div className="p-10">
        <div className="max-w-lg mx-auto bg-white rounded-xl shadow-lg p-8 text-center">
          <h2 className="text-2xl font-bold text-gray-800 mb-2">Acceso restringido</h2>
          <p className="text-gray-600">No tienes permiso para ver esta sección.</p>
        </div>
      </div>
    );
  }

  return children;
};

const App = () => {
  const { isAuthenticated, logout, isLoading, user } = useAuth();


  if (isLoading) {
    return <div>Cargando aplicación...</div>; // Global app loading state
  }

  return (
    <ErrorBoundary userId={user?.userId}>
      <HashRouter>
        <Routes>
          {/* Public Routes */}
          <Route path="/login" element={isAuthenticated ? <Navigate to="/" /> : <Login />} />
          <Route path="/password-recovery" element={<PasswordRecovery />} />

          {/* Protected Routes (requires authentication) */}
          <Route
            path="/*"
            element={
              <ProtectedRoute>
                <Layout onLogout={logout} />
              </ProtectedRoute>
            }
          >
            <Route index element={<Dashboard />} />
            <Route path="products" element={<PermissionRoute required="products:read"><Products /></PermissionRoute>} />
            <Route path="categories" element={<PermissionRoute required="categories:read"><Categories /></PermissionRoute>} />
            <Route path="sales" element={<PermissionRoute required="sales:create"><Sales /></PermissionRoute>} />
            <Route path="sales/list" element={<PermissionRoute required="sales:read"><SalesList /></PermissionRoute>} />
            <Route path="reports" element={<PermissionRoute required="reports:read"><Reports /></PermissionRoute>} />
            <Route path="backups" element={<PermissionRoute required="backups:read"><Backup /></PermissionRoute>} />
            <Route path="users" element={<PermissionRoute required="users:read"><Users /></PermissionRoute>} />
            <Route path="roles" element={<PermissionRoute required="roles:read"><Roles /></PermissionRoute>} />
            {/* Ajustes es la cuenta propia: cualquiera con sesión puede entrar. */}
            <Route path="settings" element={<Settings />} />
            <Route path="error-reports" element={<PermissionRoute required="errors:view"><ErrorReports /></PermissionRoute>} />
            <Route path="offers" element={<PermissionRoute required="offers:read"><Offers /></PermissionRoute>} />
            <Route path="*" element={<Navigate to="/" />} />
          </Route>
        </Routes>
      </HashRouter>
    </ErrorBoundary>
  );
};

export default App;