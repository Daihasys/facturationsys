/**
 * Autenticación y autorización del backend.
 *
 * Modelo elegido: tokens de sesión opacos guardados en la base.
 *
 * Se descartó JWT a propósito. Un JWT necesita un secreto de firma, y el único
 * sitio donde podría vivir en esta aplicación es el `.env` que se empaqueta en
 * texto plano junto al ejecutable del cliente: cualquiera podría firmarse un
 * token de administrador. Un token aleatorio guardado en la base no necesita
 * secreto alguno, y además puede revocarse (cerrar sesión invalida de verdad).
 *
 * De la sesión se almacena el SHA-256 del token, nunca el token en claro, para
 * que una copia de la base de datos no permita suplantar sesiones abiertas.
 */

const crypto = require('crypto');

/** Duración de una sesión. Cubre un turno de caja completo. */
const HORAS_DE_SESION = 12;

/** Ventana y umbral para frenar la fuerza bruta. */
const VENTANA_INTENTOS_MINUTOS = 15;
const MAX_INTENTOS_FALLIDOS = 5;

const NOMBRE_CABECERA_TOKEN = 'x-auth-token';

/** Hash del token tal como se guarda en la tabla `sesiones`. */
function hashDeToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/** Genera un token de sesión imposible de adivinar. */
function generarToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Crea una sesión para un usuario y devuelve el token en claro.
 * El token en claro solo existe en esta respuesta: no se guarda en ningún sitio.
 */
function crearSesion(db, usuarioId, callback) {
  const token = generarToken();
  const tokenHash = hashDeToken(token);
  const ahora = new Date();
  const expira = new Date(ahora.getTime() + HORAS_DE_SESION * 60 * 60 * 1000);

  const sql = `
    INSERT INTO sesiones (token_hash, usuario_id, creada_en, expira_en, ultima_actividad)
    VALUES (?, ?, ?, ?, ?)
  `;

  db.run(sql, [tokenHash, usuarioId, ahora.toISOString(), expira.toISOString(), ahora.toISOString()], (err) => {
    if (err) return callback(err);
    callback(null, { token, expiraEn: expira.toISOString() });
  });
}

/** Cierra una sesión concreta. */
function eliminarSesion(db, token, callback) {
  if (!token) return callback(null, 0);
  db.run(`DELETE FROM sesiones WHERE token_hash = ?`, [hashDeToken(token)], function (err) {
    if (err) return callback(err);
    callback(null, this.changes);
  });
}

/** Cierra todas las sesiones de un usuario (cambio de contraseña, baja, etc.). */
function eliminarSesionesDeUsuario(db, usuarioId, callback) {
  db.run(`DELETE FROM sesiones WHERE usuario_id = ?`, [usuarioId], (err) => {
    if (callback) callback(err || null);
  });
}

/** Borra sesiones caducadas e intentos de acceso antiguos. */
function limpiarSesionesExpiradas(db) {
  db.run(`DELETE FROM sesiones WHERE expira_en < ?`, [new Date().toISOString()], (err) => {
    if (err) console.error('[Auth] Error limpiando sesiones expiradas:', err.message);
  });
  const limite = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  db.run(`DELETE FROM intentos_login WHERE fecha < ?`, [limite], (err) => {
    if (err) console.error('[Auth] Error limpiando intentos antiguos:', err.message);
  });
}

/** Lee el token de la cabecera de la petición. */
function tokenDePeticion(req) {
  const cabecera = req.get(NOMBRE_CABECERA_TOKEN);
  if (cabecera && cabecera !== 'undefined' && cabecera !== 'null') return cabecera;

  // También se acepta `Authorization: Bearer <token>`, por si el cliente cambia.
  const autorizacion = req.get('authorization');
  if (autorizacion && autorizacion.startsWith('Bearer ')) return autorizacion.slice(7);

  return null;
}

// --- Control de intentos de acceso -------------------------------------------

/** Registra un intento de acceso, exitoso o no. */
function registrarIntento(db, identificador, accion, exitoso) {
  const sql = `INSERT INTO intentos_login (identificador, accion, exitoso, fecha) VALUES (?, ?, ?, ?)`;
  db.run(sql, [String(identificador || '').toLowerCase(), accion, exitoso ? 1 : 0, new Date().toISOString()], (err) => {
    if (err) console.error('[Auth] Error registrando intento:', err.message);
  });
}

/**
 * Indica si un identificador está bloqueado por acumular fallos recientes.
 * callback(err, { bloqueado, fallos, minutosRestantes })
 */
function estaBloqueado(db, identificador, accion, callback) {
  const desde = new Date(Date.now() - VENTANA_INTENTOS_MINUTOS * 60 * 1000).toISOString();
  const sql = `
    SELECT COUNT(*) as fallos, MAX(fecha) as ultimo
    FROM intentos_login
    WHERE identificador = ? AND accion = ? AND exitoso = 0 AND fecha > ?
  `;

  db.get(sql, [String(identificador || '').toLowerCase(), accion, desde], (err, fila) => {
    if (err) return callback(err);

    const fallos = fila ? fila.fallos : 0;
    if (fallos < MAX_INTENTOS_FALLIDOS) {
      return callback(null, { bloqueado: false, fallos });
    }

    const desbloqueoEn = new Date(new Date(fila.ultimo).getTime() + VENTANA_INTENTOS_MINUTOS * 60 * 1000);
    const minutosRestantes = Math.max(1, Math.ceil((desbloqueoEn - Date.now()) / 60000));
    callback(null, { bloqueado: true, fallos, minutosRestantes });
  });
}

/** Borra los fallos acumulados tras un acceso correcto. */
function limpiarIntentos(db, identificador, accion) {
  db.run(
    `DELETE FROM intentos_login WHERE identificador = ? AND accion = ?`,
    [String(identificador || '').toLowerCase(), accion],
    (err) => {
      if (err) console.error('[Auth] Error limpiando intentos:', err.message);
    }
  );
}

// --- Middlewares --------------------------------------------------------------

/**
 * Exige una sesión válida y deja el usuario en `req.user`.
 *
 * Los permisos se leen en cada petición en lugar de copiarse en el token: así
 * un cambio de permisos surte efecto de inmediato, sin obligar a cerrar sesión.
 *
 * @param {function} obtenerDb - Devuelve la conexión actual. Es una función
 *   porque al restaurar un backup la conexión se reemplaza.
 */
function crearRequireAuth(obtenerDb) {
  return function requireAuth(req, res, next) {
    const db = obtenerDb();
    const token = tokenDePeticion(req);

    if (!token) {
      return res.status(401).json({ error: "NO_AUTENTICADO", message: "Sesión requerida." });
    }

    const sql = `
      SELECT s.token_hash, s.expira_en, u.id, u.nombre_usuario, u.nombre_completo, u.rol_id,
             r.nombre as rol
      FROM sesiones s
      JOIN usuarios u ON u.id = s.usuario_id
      LEFT JOIN roles r ON r.id = u.rol_id
      WHERE s.token_hash = ?
    `;

    db.get(sql, [hashDeToken(token)], (err, sesion) => {
      if (err) {
        console.error('[Auth] Error validando sesión:', err.message);
        return res.status(500).json({ error: "Error al validar la sesión." });
      }

      if (!sesion) {
        return res.status(401).json({ error: "SESION_INVALIDA", message: "Sesión inválida. Inicia sesión de nuevo." });
      }

      if (new Date(sesion.expira_en) < new Date()) {
        db.run(`DELETE FROM sesiones WHERE token_hash = ?`, [sesion.token_hash]);
        return res.status(401).json({ error: "SESION_EXPIRADA", message: "La sesión expiró. Inicia sesión de nuevo." });
      }

      const permisosSql = `
        SELECT p.name
        FROM permissions p
        JOIN rol_permisos rp ON rp.permission_id = p.id
        WHERE rp.rol_id = ?
      `;

      db.all(permisosSql, [sesion.rol_id], (permErr, filas) => {
        if (permErr) {
          console.error('[Auth] Error leyendo permisos:', permErr.message);
          return res.status(500).json({ error: "Error al obtener los permisos." });
        }

        req.user = {
          id: sesion.id,
          nombre_usuario: sesion.nombre_usuario,
          nombre_completo: sesion.nombre_completo,
          rol_id: sesion.rol_id,
          rol: sesion.rol,
          permisos: filas.map((f) => f.name),
        };
        req.sessionTokenHash = sesion.token_hash;

        db.run(`UPDATE sesiones SET ultima_actividad = ? WHERE token_hash = ?`,
          [new Date().toISOString(), sesion.token_hash]);

        next();
      });
    });
  };
}

/**
 * Exige un permiso concreto. Debe ir siempre detrás de requireAuth.
 */
function requirePermission(...permisosRequeridos) {
  return function comprobarPermiso(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: "NO_AUTENTICADO", message: "Sesión requerida." });
    }

    const tienePermiso = permisosRequeridos.some((p) => req.user.permisos.includes(p));
    if (!tienePermiso) {
      return res.status(403).json({
        error: "SIN_PERMISO",
        requerido: permisosRequeridos,
        message: "No tienes permiso para realizar esta acción.",
      });
    }

    next();
  };
}

/**
 * Permite la acción si el usuario opera sobre sus propios datos, o si tiene
 * alguno de los permisos indicados. Se usa en las rutas /api/users/:userId/...
 * donde cada quien debe poder gestionar lo suyo sin ser administrador.
 */
function requireSelfOrPermission(nombreParametro, ...permisos) {
  return function comprobarPropioOPermiso(req, res, next) {
    if (!req.user) {
      return res.status(401).json({ error: "NO_AUTENTICADO", message: "Sesión requerida." });
    }

    const cuerpo = req.body || {};
    const objetivo = String(req.params[nombreParametro] ?? cuerpo[nombreParametro] ?? '');
    if (objetivo === String(req.user.id)) return next();

    if (permisos.some((p) => req.user.permisos.includes(p))) return next();

    return res.status(403).json({
      error: "SIN_PERMISO",
      message: "Solo puedes gestionar tu propia cuenta.",
    });
  };
}

module.exports = {
  HORAS_DE_SESION,
  MAX_INTENTOS_FALLIDOS,
  VENTANA_INTENTOS_MINUTOS,
  NOMBRE_CABECERA_TOKEN,
  crearSesion,
  eliminarSesion,
  eliminarSesionesDeUsuario,
  limpiarSesionesExpiradas,
  tokenDePeticion,
  registrarIntento,
  estaBloqueado,
  limpiarIntentos,
  crearRequireAuth,
  requirePermission,
  requireSelfOrPermission,
};
