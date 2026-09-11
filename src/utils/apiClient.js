/**
 * Cliente API centralizado
 * Wrapper alrededor de fetch con manejo de errores y autenticación
 *
 * Uso:
 *   import api from '../../utils/apiClient';
 *   const products = await api.get('/api/products');
 *   const newSale = await api.post('/api/sales', { userId, cart, total });
 */

import config from '../config';

// Nota: estas peticiones salen por `window.fetch`, que `utils/api.js` envuelve
// al arrancar la aplicación. De ahí sale el manejo del 401 (sesión caducada →
// vuelta al login), así que no hace falta repetirlo aquí. Ese interceptor
// respeta la cabecera `x-auth-token` que este cliente ya pone.

// Headers por defecto que se envían en cada petición
let defaultHeaders = {};

/**
 * Inicializa los headers con el token de autenticación
 * @param {string|null} token - Token JWT o null para limpiar
 */
export function setAuthToken(token) {
  if (token) {
    defaultHeaders['x-auth-token'] = token;
  } else {
    delete defaultHeaders['x-auth-token'];
  }
}

/**
 * Construye la URL completa combinando base + endpoint
 */
function buildUrl(endpoint) {
  // Si ya es una URL completa, usarla directamente
  if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
    return endpoint;
  }
  // Si no empieza con /, agregarlo
  const path = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  return `${config.API_BASE_URL}${path}`;
}

/**
 * Procesa la respuesta del servidor
 */
async function handleResponse(response) {
  // Si la respuesta es 204 No Content, retornar null
  if (response.status === 204) {
    return null;
  }

  // Intentar parsear como JSON
  let data;
  try {
    data = await response.json();
  } catch (e) {
    // Si no es JSON, leer como texto
    const text = await response.text();
    data = { message: text || 'Error desconocido' };
  }

  if (!response.ok) {
    // El backend devuelve `message` en lenguaje llano y `error` como código
    // (DEMASIADOS_INTENTOS, SIN_PERMISO, STOCK_INSUFFICIENT...). Se antepone el
    // legible: al revés, el usuario veía el código en pantalla.
    const error = new Error(data.message || data.error || `Error ${response.status}`);
    error.status = response.status;
    error.data = data;
    error.code = data.error;
    throw error;
  }

  return data;
}

/**
 * Obtiene los headers completos para la petición
 */
function getHeaders(customHeaders = {}) {
  return {
    'Content-Type': 'application/json',
    ...defaultHeaders,
    ...customHeaders,
  };
}

const api = {
  /**
   * GET request
   * @param {string} endpoint - Ruta del endpoint (ej: '/api/products')
   * @param {object} params - Opciones adicionales
   * @returns {Promise<any>} - Datos de la respuesta
   */
  async get(endpoint, { headers = {}, signal } = {}) {
    const response = await fetch(buildUrl(endpoint), {
      method: 'GET',
      headers: getHeaders(headers),
      signal,
    });
    return handleResponse(response);
  },

  /**
   * POST request
   * @param {string} endpoint - Ruta del endpoint
   * @param {object} body - Cuerpo de la petición
   * @param {object} options - Opciones adicionales
   * @returns {Promise<any>}
   */
  async post(endpoint, body, { headers = {}, signal } = {}) {
    const response = await fetch(buildUrl(endpoint), {
      method: 'POST',
      headers: getHeaders(headers),
      body: JSON.stringify(body),
      signal,
    });
    return handleResponse(response);
  },

  /**
   * PUT request
   * @param {string} endpoint - Ruta del endpoint
   * @param {object} body - Cuerpo de la petición
   * @param {object} options - Opciones adicionales
   * @returns {Promise<any>}
   */
  async put(endpoint, body, { headers = {}, signal } = {}) {
    const response = await fetch(buildUrl(endpoint), {
      method: 'PUT',
      headers: getHeaders(headers),
      body: JSON.stringify(body),
      signal,
    });
    return handleResponse(response);
  },

  /**
   * DELETE request
   * @param {string} endpoint - Ruta del endpoint
   * @param {object} options - Opciones adicionales
   * @returns {Promise<any>}
   */
  async del(endpoint, { headers = {}, signal } = {}) {
    const response = await fetch(buildUrl(endpoint), {
      method: 'DELETE',
      headers: getHeaders(headers),
      signal,
    });
    return handleResponse(response);
  },
};

export default api;
