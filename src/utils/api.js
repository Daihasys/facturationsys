/**
 * Puente entre la interfaz y el backend autenticado.
 *
 * El backend ahora exige una cabecera `x-auth-token` en casi todos sus
 * endpoints. En lugar de tocar las ~75 llamadas a `fetch` repartidas por la
 * aplicación, se envuelve `window.fetch` una sola vez: las peticiones al
 * backend salen con el token, y las peticiones a servicios externos (las APIs
 * de la tasa del dólar) quedan intactas.
 *
 * Es una medida puente y está reconocida como tal: la limpieza definitiva es
 * centralizar las llamadas en un cliente HTTP propio (§6.1 de AUDITORIA.md).
 * Hasta entonces, esto garantiza que ninguna llamada se quede sin autenticar
 * por descuido.
 */

export const BASE_URL = 'http://localhost:4000';

const CLAVE_TOKEN = 'authToken';

/** Se invoca cuando el backend responde que la sesión ya no vale. */
let alPerderSesion = null;

/** Registra el manejador de sesión caducada (lo pone AuthContext). */
export function setSessionExpiredHandler(manejador) {
  alPerderSesion = manejador;
}

export function guardarToken(token) {
  try {
    if (token) localStorage.setItem(CLAVE_TOKEN, token);
    else localStorage.removeItem(CLAVE_TOKEN);
  } catch (error) {
    console.error('No se pudo guardar el token de sesión:', error);
  }
}

export function leerToken() {
  try {
    return localStorage.getItem(CLAVE_TOKEN);
  } catch (error) {
    return null;
  }
}

export function borrarToken() {
  guardarToken(null);
}

/** ¿La URL apunta a nuestro backend? */
function esPeticionAlBackend(entrada) {
  const url = typeof entrada === 'string' ? entrada : (entrada && entrada.url) || '';
  return url.startsWith(BASE_URL) || url.startsWith('/api/');
}

let instalado = false;

/**
 * Envuelve `window.fetch`. Idempotente: llamarlo dos veces no encadena
 * envoltorios.
 */
export function installApiInterceptor() {
  if (instalado) return;
  instalado = true;

  const fetchOriginal = window.fetch.bind(window);

  window.fetch = async (entrada, opciones = {}) => {
    if (!esPeticionAlBackend(entrada)) {
      return fetchOriginal(entrada, opciones);
    }

    const token = leerToken();
    const cabeceras = new Headers(opciones.headers || {});
    const yaTraeToken = cabeceras.get('x-auth-token');

    if (yaTraeToken && yaTraeToken !== 'undefined' && yaTraeToken !== 'null') {
      // La petición viene de `apiClient`, que ya puso el token. El interceptor
      // no la toca: si la sobrescribiera y aquí no hubiera token guardado,
      // borraría una cabecera perfectamente válida.
    } else if (token) {
      cabeceras.set('x-auth-token', token);
    } else {
      // Varias pantallas envían 'x-auth-token: undefined' porque destructuran un
      // `token` que el contexto nunca expuso. Se quita para que el backend vea
      // una petición sin token, no una con un token basura.
      cabeceras.delete('x-auth-token');
    }

    const respuesta = await fetchOriginal(entrada, { ...opciones, headers: cabeceras });

    if (respuesta.status === 401 && alPerderSesion) {
      // Sesión inválida o caducada: la aplicación debe volver al login en vez de
      // quedarse mostrando pantallas vacías.
      try {
        const copia = respuesta.clone();
        const cuerpo = await copia.json();
        alPerderSesion(cuerpo && cuerpo.message);
      } catch (error) {
        alPerderSesion();
      }
    }

    return respuesta;
  };
}
