// Detect if running inside packaged Electron app (inside app.asar)
const isPackaged = __dirname.includes('app.asar');

// Configure dotenv with correct path
if (isPackaged) {
  // In packaged mode, .env is in resources folder
  const resourcesPath = process.resourcesPath || require('path').dirname(__dirname.replace('app.asar', ''));
  require('dotenv').config({ path: require('path').join(resourcesPath, '.env') });
} else {
  require('dotenv').config();
}

const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const bcrypt = require("bcrypt");
const saltRounds = 10;
const { notifyManualErrorReport, notifyAutomaticError } = require('./utils/telegram');
const { uploadBackup } = require('./utils/dropbox');
const { runMigrations } = require('./database/migrations');
const auth = require('./utils/auth');

// requireAuth recibe un getter de la conexión, no la conexión: al restaurar un
// backup se cierra y se vuelve a abrir, y los middlewares ya están registrados.
const requireAuth = auth.crearRequireAuth(() => db);
const requirePermission = auth.requirePermission;
const requireSelfOrPermission = auth.requireSelfOrPermission;


const app = express();
// El puerto se puede fijar por entorno. Sirve para levantar una segunda
// instancia sin chocar con la que ya esté corriendo, y para diagnosticar.
const port = Number(process.env.PORT) || 4000;

// Middleware
// La aplicación se sirve desde file:// dentro de Electron y habla con este
// servidor en localhost. No hay ningún origen web legítimo, así que CORS queda
// deshabilitado: con `cors()` abierto, cualquier página que el usuario tuviera
// abierta en su navegador podía leer y escribir en la base del negocio.
app.use(cors({ origin: false }));
app.use(express.json({ limit: '10mb' }));

// --- Database Connection ---
let db; // Use let to allow reopening
let limpiezaSesiones = null; // temporizador de poda de sesiones caducadas

// In packaged mode, database is inside app.asar which is read-only
// We copy it to a 'data' folder in the installation directory (same folder as the .exe)
let dbPath;
let appInstallDir; // Store this for later use (backups)

if (isPackaged) {
  // Get the installation directory (where the .exe is located)
  // process.resourcesPath points to /resources, go up one level to get install dir
  appInstallDir = path.dirname(process.resourcesPath);

  // Create 'data' folder in installation directory
  const dataDir = path.join(appInstallDir, 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  dbPath = path.join(dataDir, 'facturacion.db');

  // Copy database from app.asar.unpacked to data folder if it doesn't exist
  if (!fs.existsSync(dbPath)) {
    // The database should be in app.asar.unpacked due to asarUnpack config
    const unpackedPath = __dirname.replace('app.asar', 'app.asar.unpacked');
    const sourceDb = path.join(unpackedPath, 'database', 'facturacion.db');

    // Also try the original path (inside asar, for fallback)
    const asarSourceDb = path.join(__dirname, 'database', 'facturacion.db');

    let sourceToCopy = null;
    if (fs.existsSync(sourceDb)) {
      sourceToCopy = sourceDb;
    } else if (fs.existsSync(asarSourceDb)) {
      sourceToCopy = asarSourceDb;
    }

    if (sourceToCopy) {
      try {
        fs.copyFileSync(sourceToCopy, dbPath);
        console.log('[Server] Database copied to:', dbPath);
      } catch (err) {
        console.error('[Server] Error copying database:', err.message);
      }
    } else {
      console.error('[Server] No source database found!');
    }
  }

  console.log('[Server] Running in packaged mode');
  console.log('[Server] Install directory:', appInstallDir);
  console.log('[Server] Database path:', dbPath);
} else {
  appInstallDir = __dirname; // For development
  dbPath = path.resolve(__dirname, "database/facturacion.db");
}

function connectToDatabase(onReady) {
  const done = typeof onReady === 'function' ? onReady : () => {};

  db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
      console.error("Error connecting to the database:", err.message);
      return done(err);
    }

    console.log("Connected to the SQLite database.");
    db.configure("busyTimeout", 5000);

    // Crea las tablas que puedan faltar antes de migrar, para que una base
    // recién creada pase por el mismo camino que una ya existente.
    initializeDatabase();

    // Las migraciones dejan el esquema al día y reparan las referencias rotas
    // que quedaron de cuando las claves foráneas estaban desactivadas.
    runMigrations(db, backupDir, (migErr) => {
      if (migErr) {
        console.error("[Migraciones] Error:", migErr.message);
        console.error("[Migraciones] El servidor sigue con el esquema anterior. Revisar antes de operar.");
        return done(migErr);
      }

      // SQLite ignora las claves foráneas salvo que se activen en cada conexión.
      // Sin esto, todos los ON DELETE CASCADE del esquema son decorativos.
      db.run("PRAGMA foreign_keys = ON", (pragmaErr) => {
        if (pragmaErr) {
          console.error("Error activando claves foráneas:", pragmaErr.message);
          return done(pragmaErr);
        }
        console.log("Claves foráneas activadas.");

        // Poda de sesiones caducadas e intentos de acceso antiguos.
        auth.limpiarSesionesExpiradas(db);
        if (limpiezaSesiones) clearInterval(limpiezaSesiones);
        limpiezaSesiones = setInterval(() => auth.limpiarSesionesExpiradas(db), 60 * 60 * 1000);
        limpiezaSesiones.unref();

        done(null);
      });
    });
  });
}

// --- Ayudantes de base de datos ---
// sqlite3 solo ofrece callbacks. Estas envolturas permiten escribir las
// operaciones con varios pasos —como registrar una venta— de forma secuencial
// y con un manejo de errores fiable, en vez de anidar callbacks y llevar la
// cuenta de los pendientes a mano.

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

/**
 * Redondea a dos decimales evitando el error del binario flotante.
 * Sin esto, 0.1 + 0.2 acaba guardándose como 0.30000000000000004 en la factura.
 */
function redondearMoneda(valor) {
  return Math.round((Number(valor) + Number.EPSILON) * 100) / 100;
}

/** Alícuota de IVA configurada. Antes era la constante 0.16 en un componente. */
async function leerAlicuotaIva() {
  const fila = await dbGet(`SELECT valor FROM configuracion WHERE clave = 'alicuota_iva'`);
  const alicuota = fila ? Number(fila.valor) : NaN;
  if (!Number.isFinite(alicuota) || alicuota < 0 || alicuota > 1) {
    console.warn('[Config] Alícuota de IVA inválida o ausente; se aplica 0.');
    return 0;
  }
  return alicuota;
}

// Helper function for audit logging
function createAuditLog(userId, action, details) {
  const sql = `INSERT INTO bitacora_acciones (usuario_id, accion, detalles, fecha) VALUES (?, ?, ?, ?)`;
  const timestamp = new Date().toISOString();
  db.run(sql, [userId, action, details ? JSON.stringify(details) : null, timestamp], (err) => {
    if (err) {
      console.error("Error creating audit log:", err.message);
    }
  });
}




function initializeDatabase() {
  db.serialize(() => {
    db.run(`
      CREATE TABLE IF NOT EXISTS preguntas_seguridad (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pregunta TEXT NOT NULL UNIQUE
      )
    `);
    db.run(`
      CREATE TABLE IF NOT EXISTS respuestas_seguridad_usuario (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usuario_id INTEGER NOT NULL,
        pregunta_id INTEGER NOT NULL,
        respuesta TEXT NOT NULL,
        FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE,
        FOREIGN KEY (pregunta_id) REFERENCES preguntas_seguridad(id)
      )
    `);
    db.run(`
      CREATE TABLE IF NOT EXISTS tasas_de_cambio (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tasa REAL NOT NULL,
        fecha DATE NOT NULL,
        fecha_hora DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS bitacora_acciones (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        usuario_id INTEGER,
        accion VARCHAR(255) NOT NULL,
        detalles TEXT,
        fecha DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL
      )
    `);

    // Tabla de configuración de backups automáticos
    db.run(`
      CREATE TABLE IF NOT EXISTS backup_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled BOOLEAN NOT NULL DEFAULT 0,
        interval_value INTEGER NOT NULL DEFAULT 24,
        interval_unit TEXT NOT NULL DEFAULT 'hours',
        last_backup TEXT,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Insert default exchange rate removed - system now relies on API data

    // Insert default backup config if not exists
    db.run(`INSERT OR IGNORE INTO backup_config (id, enabled, interval_value, interval_unit) VALUES (1, 0, 24, 'hours')`);

    const questions = [
      "¿Cuál es el nombre de tu primera mascota?",
      "¿Cuál es tu comida favorita?",
      "¿En qué ciudad naciste?",
      "¿Cuál es el nombre de soltera de tu madre?",
      "¿Cuál fue tu primer coche?",
    ];
    const sql = `INSERT OR IGNORE INTO preguntas_seguridad (pregunta) VALUES (?)`;
    questions.forEach((q) => {
      db.run(sql, [q]);
    });
  });
}

// --- Backup Logic ---
// Use 'data/backups' folder in installation directory for packaged mode
let backupDir;
if (isPackaged) {
  backupDir = path.join(appInstallDir, 'data', 'backups');
} else {
  backupDir = path.resolve(__dirname, "database/backups");
}
if (!fs.existsSync(backupDir)) {
  fs.mkdirSync(backupDir, { recursive: true });
}

// Se conecta después de resolver backupDir: las migraciones dejan ahí el
// respaldo previo antes de tocar el esquema.
connectToDatabase();

// Variables for automatic backups
let backupInterval = null;

function createBackup(userId, type = "auto", callback) {
  // Use Venezuela timezone (UTC-4) for backup filenames
  const now = new Date();
  const venezuelaTime = new Date(now.getTime() - (4 * 60 * 60 * 1000));
  const timestamp = venezuelaTime.toISOString().replace(/[:.]/g, "-").replace("Z", "");
  const backupFileName = `backup-${timestamp}.db`;
  const backupFilePath = path.join(backupDir, backupFileName);
  const sql = `VACUUM INTO ?`;

  db.run(sql, [backupFilePath], function (err) {
    if (err) {
      console.error(`[Backup] Error on ${type} backup:`, err.message);
      if (callback) callback(err);
      return;
    }
    const successMsg = `Copia de seguridad '${backupFileName}' creada exitosamente.`;
    console.log(`[Backup] ${successMsg}`);

    // Update last_backup timestamp in config
    const updateSql = `UPDATE backup_config SET last_backup = ?, updated_at = ? WHERE id = 1`;
    const now = new Date().toISOString();
    db.run(updateSql, [now, now], (updateErr) => {
      if (updateErr) console.error('[Backup] Error updating last_backup:', updateErr.message);
    });

    createAuditLog(userId || null, `Backup Creado (${type})`, { filename: backupFileName, type: type });

    // Cleanup old backups after creating new one
    cleanupOldBackups();

    // Upload to Dropbox cloud storage
    uploadBackup(backupFilePath).then(result => {
      if (result.success) {
        console.log(`[Backup] Cloud upload successful: ${result.path}`);
        createAuditLog(userId || null, `Backup Subido a Dropbox`, { filename: backupFileName, cloudPath: result.path });
      } else {
        console.warn(`[Backup] Cloud upload failed: ${result.error}`);
      }
    }).catch(cloudErr => {
      console.error('[Backup] Cloud upload error:', cloudErr.message);
    });

    if (callback) callback(null, successMsg, backupFileName);
  });
}

// Cleanup old backups using 3-2-1 strategy
function cleanupOldBackups() {
  try {
    const files = fs.readdirSync(backupDir)
      .filter(file => file.startsWith("backup-") && file.endsWith(".db"))
      .map(file => {
        const filePath = path.join(backupDir, file);
        const stats = fs.statSync(filePath);
        return {
          name: file,
          path: filePath,
          mtime: stats.mtime
        };
      })
      .sort((a, b) => b.mtime - a.mtime); // Más reciente primero

    if (files.length <= 60) {
      return; // No hay necesidad de limpiar
    }

    const now = new Date();
    const oneDayAgo = new Date(now - 24 * 60 * 60 * 1000);
    const oneWeekAgo = new Date(now - 7 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(now - 30 * 24 * 60 * 60 * 1000);

    const toKeep = new Set();
    const categorized = {
      last24h: [],
      lastWeek: [],
      lastMonth: [],
      older: []
    };

    // Categorizar backups
    files.forEach(file => {
      if (file.mtime > oneDayAgo) {
        categorized.last24h.push(file);
      } else if (file.mtime > oneWeekAgo) {
        categorized.lastWeek.push(file);
      } else if (file.mtime > oneMonthAgo) {
        categorized.lastMonth.push(file);
      } else {
        categorized.older.push(file);
      }
    });

    // Últimas 24 horas: mantener máximo 30
    categorized.last24h.slice(0, 30).forEach(f => toKeep.add(f.path));

    // Última semana: 1 por día
    const dailyBackups = {};
    categorized.lastWeek.forEach(file => {
      const dateKey = file.mtime.toISOString().split('T')[0];
      if (!dailyBackups[dateKey] || file.mtime > dailyBackups[dateKey].mtime) {
        dailyBackups[dateKey] = file;
      }
    });
    Object.values(dailyBackups).forEach(f => toKeep.add(f.path));

    // Último mes: 1 por semana
    const weeklyBackups = {};
    categorized.lastMonth.forEach(file => {
      const weekKey = getWeekKey(file.mtime);
      if (!weeklyBackups[weekKey] || file.mtime > weeklyBackups[weekKey].mtime) {
        weeklyBackups[weekKey] = file;
      }
    });
    Object.values(weeklyBackups).forEach(f => toKeep.add(f.path));

    // Eliminar backups no necesarios
    let deletedCount = 0;
    files.forEach(file => {
      if (!toKeep.has(file.path)) {
        try {
          fs.unlinkSync(file.path);
          deletedCount++;
        } catch (err) {
          console.error(`[Backup Cleanup] Error deleting ${file.name}:`, err.message);
        }
      }
    });

    if (deletedCount > 0) {
      console.log(`[Backup Cleanup] Eliminados ${deletedCount} backups antiguos. Mantenidos: ${toKeep.size}`);
    }
  } catch (err) {
    console.error('[Backup Cleanup] Error during cleanup:', err.message);
  }
}

// Helper function to get week key (year-week)
function getWeekKey(date) {
  const d = new Date(date);
  const yearStart = new Date(d.getFullYear(), 0, 1);
  const weekNo = Math.ceil((((d - yearStart) / 86400000) + yearStart.getDay() + 1) / 7);
  return `${d.getFullYear()}-W${weekNo}`;
}

// Load backup configuration from database
function loadBackupConfig(callback) {
  const sql = `SELECT * FROM backup_config WHERE id = 1`;
  db.get(sql, [], (err, row) => {
    if (err) {
      console.error('[Backup Config] Error loading:', err.message);
      if (callback) callback(err, null);
      return;
    }
    if (callback) callback(null, row);
  });
}

// Convert interval to milliseconds
function getIntervalMilliseconds(value, unit) {
  const multipliers = {
    'minutes': 60 * 1000,
    'hours': 60 * 60 * 1000
  };
  return value * (multipliers[unit] || multipliers['hours']);
}

// Start automatic backups based on config
function startAutomaticBackups() {
  loadBackupConfig((err, config) => {
    if (err || !config) {
      console.error('[Backup] Cannot start automatic backups: config not loaded');
      return;
    }

    if (!config.enabled) {
      console.log('[Backup] Automatic backups are disabled');
      return;
    }

    // Stop existing interval if any
    if (backupInterval) {
      clearInterval(backupInterval);
    }

    const intervalMs = getIntervalMilliseconds(config.interval_value, config.interval_unit);
    const intervalText = `${config.interval_value} ${config.interval_unit}`;

    console.log(`[Backup] Starting automatic backups every ${intervalText}`);

    // Create initial backup immediately
    createBackup(null, 'auto (inicial)');

    // Set recurring backups
    backupInterval = setInterval(() => {
      createBackup(null, 'auto');
    }, intervalMs);
  });
}

// Stop automatic backups
function stopAutomaticBackups() {
  if (backupInterval) {
    clearInterval(backupInterval);
    backupInterval = null;
    console.log('[Backup] Automatic backups stopped');
  }
}

// Start automatic backups on server initialization
setTimeout(() => {
  loadBackupConfig((err, config) => {
    if (!err && config && config.enabled) {
      startAutomaticBackups();
    }
  });
}, 2000); // Wait 2 seconds for DB to be fully initialized

// --- Authentication Endpoints ---
app.post("/api/auth/login", (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: "Usuario y contraseña son obligatorios." });
  }

  // Freno a la fuerza bruta: antes no había ningún límite de intentos y el único
  // coste de probar contraseñas era el de bcrypt.
  auth.estaBloqueado(db, username, 'login', (bloqueoErr, bloqueo) => {
    if (bloqueoErr) {
      console.error("Error comprobando intentos de acceso:", bloqueoErr.message);
      return res.status(500).json({ error: "Error al validar el acceso." });
    }

    if (bloqueo.bloqueado) {
      return res.status(429).json({
        error: "DEMASIADOS_INTENTOS",
        message: `Demasiados intentos fallidos. Espera ${bloqueo.minutosRestantes} minuto(s) e inténtalo de nuevo.`
      });
    }

    const userSql = `
      SELECT u.id, u.nombre_usuario, u.nombre_completo, u.contrasena, u.rol_id, r.nombre as role
      FROM usuarios u
      LEFT JOIN roles r ON u.rol_id = r.id
      WHERE u.nombre_usuario = ?
    `;

    db.get(userSql, [username], async (err, user) => {
      if (err) {
        console.error("Error buscando el usuario:", err.message);
        return res.status(500).json({ error: "Error al iniciar sesión." });
      }

      // Mismo mensaje y mismo registro tanto si el usuario no existe como si la
      // contraseña es incorrecta, para no revelar qué usuarios existen.
      if (!user || !(await bcrypt.compare(password, user.contrasena))) {
        auth.registrarIntento(db, username, 'login', false);
        return res.status(401).json({ error: "Credenciales inválidas." });
      }

      const permissionsSql = `
        SELECT p.name FROM permissions p
        JOIN rol_permisos rp ON p.id = rp.permission_id
        WHERE rp.rol_id = ?
      `;

      db.all(permissionsSql, [user.rol_id], (permErr, permissions) => {
        if (permErr) {
          console.error("Error fetching permissions:", permErr);
          return res.status(500).json({ error: "Error al obtener los permisos del usuario." });
        }

        auth.crearSesion(db, user.id, (sesionErr, sesion) => {
          if (sesionErr) {
            console.error("Error creando la sesión:", sesionErr.message);
            return res.status(500).json({ error: "Error al iniciar la sesión." });
          }

          auth.limpiarIntentos(db, username, 'login');

          res.json({
            message: "Inicio de sesión exitoso.",
            token: sesion.token,
            expiraEn: sesion.expiraEn,
            userId: user.id,
            name: user.nombre_completo,
            username: user.nombre_usuario,
            role: user.role || 'Sin rol',
            permissions: permissions.map(p => p.name),
          });

          createAuditLog(user.id, "Inicio de Sesión", { username: user.nombre_usuario });
        });
      });
    });
  });
});


app.post("/api/auth/logout", requireAuth, (req, res) => {
  const token = auth.tokenDePeticion(req);
  const { id, nombre_usuario } = req.user;

  // Cerrar sesión ahora invalida el token de verdad; antes solo escribía en la
  // bitácora y el "token" del cliente no existía.
  auth.eliminarSesion(db, token, (err) => {
    if (err) {
      console.error("Error cerrando la sesión:", err.message);
      return res.status(500).json({ error: "Error al cerrar la sesión." });
    }
    createAuditLog(id, "Cierre de Sesión", { username: nombre_usuario });
    res.json({ message: "Sesión cerrada exitosamente." });
  });
});


app.get("/api/security-questions", (req, res) => {
  const sql = `SELECT id, pregunta FROM preguntas_seguridad`;
  db.all(sql, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener las preguntas de seguridad." });
      return;
    }
    res.json(rows);
  });
});

// Ruta del flujo de recuperación de contraseña (busca por nombre de usuario).
// Antes era /api/users/:username/security-questions y tapaba a
// /api/users/:userId/security-questions, que quedaba inalcanzable: la pantalla
// de Ajustes pedía las preguntas por id y siempre recibía una lista vacía.
app.get("/api/password-recovery/:username/security-questions", (req, res) => {
  const { username } = req.params;
  const sql = `
    SELECT ps.id, ps.pregunta FROM preguntas_seguridad ps
    JOIN respuestas_seguridad_usuario rsu ON ps.id = rsu.pregunta_id
    JOIN usuarios u ON rsu.usuario_id = u.id
    WHERE u.nombre_usuario = ?
  `;
  db.all(sql, [username], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener las preguntas de seguridad del usuario." });
      return;
    }
    res.json(rows);
  });
});

app.post("/api/auth/recover-password", async (req, res) => {
  const { username, newPassword, answers } = req.body;

  if (!username || !newPassword || !answers || !Array.isArray(answers)) {
    return res.status(400).json({ error: "Datos inválidos." });
  }

  if (typeof newPassword !== 'string' || newPassword.length < 6) {
    return res.status(400).json({ error: "La nueva contraseña debe tener al menos 6 caracteres." });
  }

  // Este endpoint cambia la contraseña sin conocer la anterior, así que es el
  // camino más goloso para un atacante. Sin límite de intentos, las respuestas
  // de seguridad se podían adivinar por fuerza bruta sin coste.
  auth.estaBloqueado(db, username, 'recuperacion', (bloqueoErr, bloqueo) => {
    if (bloqueoErr) {
      console.error("Error comprobando intentos de recuperación:", bloqueoErr.message);
      return res.status(500).json({ error: "Error al validar el acceso." });
    }

    if (bloqueo.bloqueado) {
      return res.status(429).json({
        error: "DEMASIADOS_INTENTOS",
        message: `Demasiados intentos fallidos. Espera ${bloqueo.minutosRestantes} minuto(s) e inténtalo de nuevo.`
      });
    }

    const getAnswersSql = `
      SELECT rsu.respuesta FROM respuestas_seguridad_usuario rsu
      JOIN usuarios u ON rsu.usuario_id = u.id
      WHERE u.nombre_usuario = ? ORDER BY rsu.pregunta_id
    `;

    db.all(getAnswersSql, [username], async (err, storedAnswers) => {
      if (err || storedAnswers.length === 0 || storedAnswers.length !== answers.length) {
        auth.registrarIntento(db, username, 'recuperacion', false);
        return res.status(400).json({ error: "Error en las respuestas." });
      }

      const allAnswersMatch = await Promise.all(
        storedAnswers.map((stored, index) => bcrypt.compare(String(answers[index] ?? ''), stored.respuesta))
      ).then((results) => results.every(Boolean));

      if (!allAnswersMatch) {
        auth.registrarIntento(db, username, 'recuperacion', false);
        return res.status(401).json({ error: "Las respuestas de seguridad no coinciden." });
      }

      const hashedPassword = await bcrypt.hash(newPassword, saltRounds);
      const updateSql = `UPDATE usuarios SET contrasena = ? WHERE nombre_usuario = ?`;

      db.run(updateSql, [hashedPassword, username], (updateErr) => {
        if (updateErr) {
          return res.status(500).json({ error: "Error al actualizar la contraseña." });
        }

        auth.limpiarIntentos(db, username, 'recuperacion');
        res.json({ message: "Contraseña actualizada exitosamente." });

        db.get(`SELECT id FROM usuarios WHERE nombre_usuario = ?`, [username], (getErr, row) => {
          if (row) {
            // Cambiar la contraseña invalida cualquier sesión abierta: si alguien
            // se había colado, queda fuera.
            auth.eliminarSesionesDeUsuario(db, row.id);
            createAuditLog(row.id, "Recuperación de Contraseña", { username: username });
          }
        });
      });
    });
  });
});

// --- API Endpoints ---

// Products
app.get("/api/products", requireAuth, requirePermission("products:read"), (req, res) => {
  const sql = `SELECT id, nombre as name, descripcion as description, precio_costo, precio_venta, barcode, categoria, image_url, stock FROM productos ORDER BY id DESC`;
  db.all(sql, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener los products." });
      return;
    }
    res.json(rows);
  });
});

app.get("/api/products/check-barcode/:barcode", requireAuth, requirePermission("products:read"), (req, res) => {
  const { barcode } = req.params;
  const sql = `SELECT id FROM productos WHERE barcode = ?`;
  db.get(sql, [barcode], (err, row) => {
    if (err) {
      return res.status(500).json({ error: "Error al verificar el código de barras." });
    }
    res.json({ exists: !!row });
  });
});

app.post("/api/products", requireAuth, requirePermission("products:create"), async (req, res) => {
  const { nombre, descripcion, precio_costo, precio_venta, barcode, categoria, image_url, stock } = req.body;
  const stockInicial = Number.isFinite(Number(stock)) ? Math.max(0, parseInt(stock, 10) || 0) : 0;

  try {
    const resultado = await dbRun(
      `INSERT INTO productos (nombre, descripcion, precio_costo, precio_venta, barcode, categoria, image_url, stock)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [nombre, descripcion, precio_costo, precio_venta, barcode, categoria, image_url, stockInicial]
    );

    // El stock inicial también deja rastro, para que el libro de movimientos
    // explique cada unidad desde el principio.
    if (stockInicial > 0) {
      await dbRun(
        `INSERT INTO movimientos_stock
           (producto_id, tipo, cantidad, stock_anterior, stock_nuevo, usuario_id,
            referencia_tipo, referencia_id, observacion)
         VALUES (?, 'entrada', ?, 0, ?, ?, 'producto', ?, 'Stock inicial')`,
        [resultado.lastID, stockInicial, stockInicial, req.user.id, resultado.lastID]
      );
    }

    res.status(201).json({ message: "Producto agregado exitosamente.", productId: resultado.lastID });
    createAuditLog(req.user.id, "Producto Creado", {
      newProductId: resultado.lastID, name: nombre, stock: stockInicial
    });
  } catch (err) {
    console.error("Error al guardar el producto:", err.message);
    res.status(500).json({ error: "Error al guardar el producto.", details: err.message });
  }
});

app.put("/api/products/:id", requireAuth, requirePermission("products:update"), async (req, res) => {
  const { id } = req.params;
  const { nombre, descripcion, precio_costo, precio_venta, barcode, categoria, image_url, stock } = req.body;

  try {
    const actual = await dbGet(`SELECT stock FROM productos WHERE id = ?`, [id]);
    if (!actual) {
      return res.status(404).json({ error: "Producto no encontrado." });
    }

    // El stock solo se toca si viene en la petición: editar el precio de un
    // producto no debe reescribir sus existencias.
    const ajustaStock = stock !== undefined && stock !== null && stock !== '';
    const stockAnterior = actual.stock || 0;
    const stockNuevo = ajustaStock ? Math.max(0, parseInt(stock, 10) || 0) : stockAnterior;

    await dbRun("BEGIN IMMEDIATE");
    try {
      await dbRun(
        `UPDATE productos SET nombre = ?, descripcion = ?, precio_costo = ?, precio_venta = ?,
                              barcode = ?, categoria = ?, image_url = ?, stock = ?
         WHERE id = ?`,
        [nombre, descripcion, precio_costo, precio_venta, barcode, categoria, image_url, stockNuevo, id]
      );

      const diferencia = stockNuevo - stockAnterior;
      if (diferencia !== 0) {
        await dbRun(
          `INSERT INTO movimientos_stock
             (producto_id, tipo, cantidad, stock_anterior, stock_nuevo, usuario_id,
              referencia_tipo, referencia_id, observacion)
           VALUES (?, ?, ?, ?, ?, ?, 'producto', ?, ?)`,
          [
            id,
            diferencia > 0 ? 'entrada' : 'salida',
            Math.abs(diferencia),
            stockAnterior,
            stockNuevo,
            req.user.id,
            id,
            `Ajuste manual: ${diferencia > 0 ? '+' : ''}${diferencia} unidades`,
          ]
        );
      }

      await dbRun("COMMIT");
    } catch (errorTransaccion) {
      await dbRun("ROLLBACK").catch(() => {});
      throw errorTransaccion;
    }

    res.json({ message: "Producto actualizado exitosamente." });
    createAuditLog(req.user.id, "Producto Actualizado", {
      updatedProductId: id, name: nombre,
      ...(stockNuevo !== stockAnterior ? { stockAnterior, stockNuevo } : {})
    });
  } catch (err) {
    console.error("Error al actualizar el producto:", err.message);
    res.status(500).json({ error: "Error al actualizar el producto." });
  }
});

// Productos con existencias bajas, para avisar de reposición.
app.get("/api/inventory/low-stock", requireAuth, requirePermission("products:read"), (req, res) => {
  const umbral = parseInt(req.query.threshold, 10) || 10;
  const sql = `SELECT id, nombre as name, stock FROM productos WHERE stock <= ? AND stock > 0 ORDER BY stock ASC`;
  db.all(sql, [umbral], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener productos con stock bajo." });
    }
    res.json(rows);
  });
});

// Movimientos de inventario de un producto, para auditar un descuadre.
app.get("/api/inventory/movements/:productoId", requireAuth, requirePermission("products:read"), (req, res) => {
  const { productoId } = req.params;
  const sql = `
    SELECT m.id, m.tipo, m.cantidad, m.stock_anterior, m.stock_nuevo, m.fecha,
           m.referencia_tipo, m.referencia_id, m.observacion,
           COALESCE(u.nombre_usuario, 'Sistema') as usuario
    FROM movimientos_stock m
    LEFT JOIN usuarios u ON u.id = m.usuario_id
    WHERE m.producto_id = ?
    ORDER BY m.fecha DESC, m.id DESC
    LIMIT 200
  `;
  db.all(sql, [productoId], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener los movimientos de inventario." });
    }
    res.json(rows);
  });
});

app.delete("/api/products/:id", requireAuth, requirePermission("products:delete"), (req, res) => {
  const { id } = req.params;

  // El historial de ventas se conserva solo: factura_detalles.producto_id es
  // ON DELETE SET NULL y cada línea guarda su propio snapshot del producto
  // (nombre, descripción, categoría, código de barras).
  //
  // Antes este endpoint hacía `UPDATE factura_detalles SET producto_id = NULL`
  // a mano, pero la columna era NOT NULL, así que borrar un producto que tuviera
  // ventas fallaba siempre con error 500.
  const contarVentasSql = `SELECT COUNT(*) as count FROM factura_detalles WHERE producto_id = ?`;

  db.get(contarVentasSql, [id], (err, row) => {
    if (err) {
      return res.status(500).json({ error: "Error al verificar producto." });
    }

    const ventasCount = row.count;

    db.run(`DELETE FROM productos WHERE id = ?`, [id], function (deleteErr) {
      if (deleteErr) {
        console.error("Error al eliminar el producto:", deleteErr.message);
        return res.status(500).json({ error: "Error al eliminar el producto." });
      }

      if (this.changes === 0) {
        return res.status(404).json({ error: "Producto no encontrado." });
      }

      res.json({
        success: true,
        message: ventasCount > 0
          ? `Producto eliminado exitosamente. ${ventasCount} venta(s) histórica(s) preservada(s).`
          : "Producto eliminado exitosamente.",
        preservedSales: ventasCount
      });

      createAuditLog(req.user.id, "Producto Eliminado", { deletedProductId: id, preservedSales: ventasCount });
    });
  });
});

// Categories
app.get("/api/categories", requireAuth, requirePermission("categories:read"), (req, res) => {
  const sql = `SELECT id_categoria as id, nombre_categoria as name, descripcion as description FROM categorias ORDER BY id_categoria DESC`;
  db.all(sql, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener las categorías." });
      return;
    }
    res.json(rows);
  });
});

app.post("/api/categories", requireAuth, requirePermission("categories:create"), (req, res) => {
  const { name, description } = req.body;
  const sql = `INSERT INTO categorias (nombre_categoria, descripcion) VALUES (?, ?)`;
  db.run(sql, [name, description], function (err) {
    if (err) {
      return res.status(500).json({ error: "Error al guardar la categoría." });
    }
    res.status(201).json({ message: "Categoría agregada exitosamente.", categoryId: this.lastID });
    createAuditLog(req.user.id, "Categoría Creada", { newCategoryId: this.lastID, name: name });
  });
});

app.put("/api/categories/:id", requireAuth, requirePermission("categories:update"), (req, res) => {
  const { id } = req.params;
  const { name, description } = req.body;
  const sql = `UPDATE categorias SET nombre_categoria = ?, descripcion = ? WHERE id_categoria = ?`;
  db.run(sql, [name, description, id], function (err) {
    if (err) {
      return res.status(500).json({ error: "Error al actualizar la categoría." });
    }
    res.json({ message: "Categoría actualizada exitosamente." });
    createAuditLog(req.user.id, "Categoría Actualizada", { updatedCategoryId: id, name: name });
  });
});

app.delete("/api/categories/:id", requireAuth, requirePermission("categories:delete"), (req, res) => {
  const { id } = req.params;

  // PASO 1: Obtener nombre de categoría
  db.get(`SELECT nombre_categoria FROM categorias WHERE id_categoria = ?`, [id], (err, category) => {
    if (err) {
      return res.status(500).json({ error: "Error al buscar categoría." });
    }

    if (!category) {
      return res.status(404).json({ error: "Categoría no encontrada." });
    }

    // PASO 2: Verificar productos asociados
    const checkSql = `SELECT COUNT(*) as count FROM productos WHERE categoria = ?`;

    db.get(checkSql, [category.nombre_categoria], (checkErr, row) => {
      if (checkErr) {
        return res.status(500).json({ error: "Error al verificar productos asociados." });
      }

      const productCount = row.count;

      if (productCount > 0) {
        // Bloquear borrado - tiene productos
        return res.status(400).json({
          error: "CATEGORY_HAS_PRODUCTS",
          count: productCount,
          categoryName: category.nombre_categoria,
          message: `No se puede eliminar "${category.nombre_categoria}" porque tiene ${productCount} producto(s) asociado(s).`
        });
      }

      // PASO 3: Categoría vacía - borrar
      db.run(`DELETE FROM categorias WHERE id_categoria = ?`, [id], function (deleteErr) {
        if (deleteErr) {
          return res.status(500).json({ error: "Error al eliminar la categoría." });
        }

        res.json({
          success: true,
          message: "Categoría eliminada exitosamente."
        });

        createAuditLog(req.user.id, "Categoría Eliminada", {
          deletedCategoryId: id,
          categoryName: category.nombre_categoria
        });
      });
    });
  });
});

// Sales
app.get("/api/sales", requireAuth, requirePermission("sales:read"), (req, res) => {
  const sql = `SELECT f.id, f.total_usd, f.estado, f.fecha_factura, f.ticket_impreso, u.nombre_completo as usuario_nombre
    FROM facturas f JOIN usuarios u ON f.usuario_id = u.id ORDER BY f.fecha_factura DESC`;
  db.all(sql, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener las ventas." });
      return;
    }
    res.json(rows);
  });
});

// Nota: aquí había una segunda definición de GET /api/sales/:id/ticket que
// Express resolvía antes que la de más abajo y que usaba un JOIN interno con
// productos, por lo que los tickets perdían las líneas de productos borrados.
// Se eliminó; la versión buena (con LEFT JOIN y COALESCE sobre los snapshots)
// es la única que queda.

app.get("/api/sales/:id", requireAuth, requirePermission("sales:read"), (req, res) => {
  // LEFT JOIN + COALESCE: si el producto fue borrado, se usan los datos que
  // quedaron congelados en la línea de la factura.
  const { id } = req.params;
  const sql = `
    SELECT
      fd.cantidad,
      fd.precio_unitario_usd,
      fd.subtotal_usd,
      COALESCE(fd.nombre_producto, p.nombre) as producto_nombre,
      COALESCE(fd.barcode_producto, p.barcode) as producto_barcode
    FROM factura_detalles fd
    LEFT JOIN productos p ON fd.producto_id = p.id
    WHERE fd.factura_id = ?
  `;
  db.all(sql, [id], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener los detalles de la venta." });
      return;
    }
    res.json(rows);
  });
});

// Create new sale
/**
 * Registra una venta.
 *
 * El cliente envía únicamente qué producto y cuánta cantidad. Todo lo demás
 * —precio unitario, oferta vigente, base imponible, IVA, total y tasa de
 * cambio— lo resuelve el servidor contra la base de datos.
 *
 * Antes el navegador enviaba `cart` con los precios y un `total` ya calculado,
 * y el servidor los guardaba tal cual: se podía registrar una venta de
 * cualquier importe. Además el IVA se calculaba en el cliente y solo se
 * guardaba dentro del total, con lo que las líneas y el total nunca cuadraban.
 */
app.post("/api/sales", requireAuth, requirePermission("sales:create"), async (req, res) => {
  const { items } = req.body;

  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: "La venta no tiene productos." });
  }

  // Normaliza y valida las cantidades antes de tocar la base.
  const lineasPedidas = [];
  for (const item of items) {
    const productoId = Number(item && item.producto_id);
    const cantidad = Number(item && item.cantidad);

    if (!Number.isInteger(productoId) || productoId <= 0) {
      return res.status(400).json({ error: "Hay un producto inválido en la venta." });
    }
    if (!Number.isInteger(cantidad) || cantidad <= 0) {
      return res.status(400).json({ error: "Las cantidades deben ser números enteros mayores que cero." });
    }
    lineasPedidas.push({ productoId, cantidad });
  }

  // Agrupa repeticiones del mismo producto en una sola línea.
  const agrupadas = new Map();
  for (const linea of lineasPedidas) {
    agrupadas.set(linea.productoId, (agrupadas.get(linea.productoId) || 0) + linea.cantidad);
  }

  try {
    // --- Tasa de cambio vigente ---------------------------------------------
    // Sin tasa la venta no se registra. Antes el servidor caía a 1.0 en
    // silencio y guardaba una factura con total_ves igual a total_usd.
    const tasaRow = await dbGet(`SELECT id, tasa FROM tasas_de_cambio ORDER BY fecha_hora DESC LIMIT 1`);
    if (!tasaRow || !(tasaRow.tasa > 0)) {
      return res.status(409).json({
        error: "SIN_TASA_DE_CAMBIO",
        message: "No hay tasa de cambio registrada. Actualízala antes de facturar."
      });
    }

    // --- Precios reales, desde la base ---------------------------------------
    const alicuota = await leerAlicuotaIva();
    const lineas = [];

    const faltantesDeStock = [];

    for (const [productoId, cantidad] of agrupadas) {
      const producto = await dbGet(
        `SELECT id, nombre, descripcion, categoria, barcode, precio_venta, precio_costo, stock
         FROM productos WHERE id = ?`,
        [productoId]
      );

      if (!producto) {
        // Antes esto pasaba desapercibido: el INSERT ... SELECT insertaba cero
        // filas sin error y la línea desaparecía de la factura, pero su importe
        // seguía contando en el total.
        return res.status(400).json({
          error: "PRODUCTO_NO_ENCONTRADO",
          message: `El producto con id ${productoId} ya no existe.`
        });
      }

      // Oferta vigente, si la hay. El precio lo decide el servidor, no el cliente.
      const oferta = await dbGet(
        `SELECT precio_oferta FROM ofertas
         WHERE producto_id = ? AND activo = 1
           AND date('now') >= date(fecha_inicio) AND date('now') <= date(fecha_fin)
         ORDER BY precio_oferta ASC LIMIT 1`,
        [productoId]
      );

      // Existencias. Se acumulan todos los faltantes en lugar de cortar en el
      // primero, para que el cajero vea de una vez todo lo que no alcanza.
      const disponible = producto.stock || 0;
      if (cantidad > disponible) {
        faltantesDeStock.push(`"${producto.nombre}": pediste ${cantidad}, hay ${disponible}`);
      }

      const precioUnitario = oferta ? oferta.precio_oferta : producto.precio_venta;
      lineas.push({
        producto,
        cantidad,
        precioUnitario,
        subtotal: redondearMoneda(precioUnitario * cantidad),
        enOferta: Boolean(oferta),
      });
    }

    if (faltantesDeStock.length > 0) {
      return res.status(400).json({
        error: "STOCK_INSUFFICIENT",
        message: `Stock insuficiente:\n${faltantesDeStock.join('\n')}`,
        details: faltantesDeStock,
      });
    }

    // --- Importes ------------------------------------------------------------
    const baseImponible = redondearMoneda(lineas.reduce((suma, l) => suma + l.subtotal, 0));
    const montoIva = redondearMoneda(baseImponible * alicuota);
    const totalUsd = redondearMoneda(baseImponible + montoIva);
    const totalVes = redondearMoneda(totalUsd * tasaRow.tasa);

    // --- Escritura atómica ---------------------------------------------------
    // BEGIN IMMEDIATE toma el bloqueo de escritura desde el principio, en vez de
    // descubrir a mitad de la transacción que otra petición está escribiendo.
    await dbRun("BEGIN IMMEDIATE");

    try {
      const facturaResultado = await dbRun(
        `INSERT INTO facturas
           (usuario_id, tasa_id, tasa_aplicada, base_imponible, monto_iva, alicuota_iva,
            total_usd, total_ves, estado)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Completada')`,
        [req.user.id, tasaRow.id, tasaRow.tasa, baseImponible, montoIva, alicuota, totalUsd, totalVes]
      );

      const facturaId = facturaResultado.lastID;

      for (const linea of lineas) {
        await dbRun(
          `INSERT INTO factura_detalles
             (factura_id, producto_id, cantidad, precio_unitario_usd, subtotal_usd,
              nombre_producto, descripcion_producto, categoria_producto, barcode_producto,
              precio_costo_producto)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            facturaId,
            linea.producto.id,
            linea.cantidad,
            linea.precioUnitario,
            linea.subtotal,
            linea.producto.nombre,
            linea.producto.descripcion,
            linea.producto.categoria,
            linea.producto.barcode,
            linea.producto.precio_costo,
          ]
        );

        // Descuento de existencias, dentro de la misma transacción que la
        // factura: o se guardan las dos cosas, o no se guarda ninguna.
        //
        // La condición `stock >= ?` es la guarda contra carreras: si entre la
        // comprobación de arriba y este punto otra caja se llevó las últimas
        // unidades, el UPDATE no afecta ninguna fila y la venta se revierte
        // entera, en lugar de dejar el stock en negativo.
        const descuento = await dbRun(
          `UPDATE productos SET stock = stock - ? WHERE id = ? AND stock >= ?`,
          [linea.cantidad, linea.producto.id, linea.cantidad]
        );

        if (descuento.changes === 0) {
          throw new Error(
            `STOCK_AGOTADO:${linea.producto.nombre}`
          );
        }

        const stockAnterior = linea.producto.stock || 0;
        await dbRun(
          `INSERT INTO movimientos_stock
             (producto_id, tipo, cantidad, stock_anterior, stock_nuevo, usuario_id,
              referencia_tipo, referencia_id, observacion)
           VALUES (?, 'venta', ?, ?, ?, ?, 'factura', ?, NULL)`,
          [
            linea.producto.id,
            linea.cantidad,
            stockAnterior,
            stockAnterior - linea.cantidad,
            req.user.id,
            facturaId,
          ]
        );
      }

      await dbRun("COMMIT");

      createAuditLog(req.user.id, "Venta Creada", {
        facturaId,
        base_imponible: baseImponible,
        monto_iva: montoIva,
        total_usd: totalUsd,
        tasa: tasaRow.tasa,
      });

      res.status(201).json({
        message: "Venta registrada exitosamente.",
        saleId: facturaId,
        base_imponible: baseImponible,
        monto_iva: montoIva,
        alicuota_iva: alicuota,
        total: totalUsd,
        total_ves: totalVes,
        tasa_aplicada: tasaRow.tasa,
      });
    } catch (errorTransaccion) {
      await dbRun("ROLLBACK").catch(() => {});
      throw errorTransaccion;
    }
  } catch (error) {
    // Carrera por las últimas unidades: otra caja se adelantó entre la
    // comprobación y el descuento.
    if (error.message && error.message.startsWith('STOCK_AGOTADO:')) {
      const nombre = error.message.slice('STOCK_AGOTADO:'.length);
      return res.status(409).json({
        error: "STOCK_INSUFFICIENT",
        message: `Otra venta se llevó las últimas unidades de "${nombre}". Revisa el carrito.`,
      });
    }
    console.error("Error registrando la venta:", error.message);
    res.status(500).json({ error: "Error al registrar la venta." });
  }
});

/**
 * Anula una venta y devuelve la mercancía al inventario.
 *
 * Antes solo marcaba la factura como anulada: el stock descontado no volvía,
 * así que cada anulación dejaba el inventario corto para siempre.
 */
app.put("/api/sales/:id/void", requireAuth, requirePermission("sales:void"), async (req, res) => {
  const { id } = req.params;

  try {
    await dbRun("BEGIN IMMEDIATE");

    try {
      const anulacion = await dbRun(
        `UPDATE facturas SET estado = 'Anulada' WHERE id = ? AND estado = 'Completada'`,
        [id]
      );

      if (anulacion.changes === 0) {
        await dbRun("ROLLBACK");
        return res.status(404).json({ error: "Venta no encontrada o ya anulada." });
      }

      // Solo se reponen las líneas cuyo producto aún existe. Las de productos
      // borrados conservan su snapshot en la factura, pero no hay inventario
      // al que devolverlas.
      const lineas = await dbAll(
        `SELECT producto_id, cantidad, nombre_producto FROM factura_detalles
         WHERE factura_id = ? AND producto_id IS NOT NULL`,
        [id]
      );

      for (const linea of lineas) {
        const producto = await dbGet(`SELECT stock, nombre FROM productos WHERE id = ?`, [linea.producto_id]);
        if (!producto) continue;

        await dbRun(`UPDATE productos SET stock = stock + ? WHERE id = ?`, [linea.cantidad, linea.producto_id]);

        await dbRun(
          `INSERT INTO movimientos_stock
             (producto_id, tipo, cantidad, stock_anterior, stock_nuevo, usuario_id,
              referencia_tipo, referencia_id, observacion)
           VALUES (?, 'anulacion', ?, ?, ?, ?, 'factura', ?, 'Devolución por anulación de venta')`,
          [
            linea.producto_id,
            linea.cantidad,
            producto.stock || 0,
            (producto.stock || 0) + linea.cantidad,
            req.user.id,
            id,
          ]
        );
      }

      await dbRun("COMMIT");

      createAuditLog(req.user.id, "Venta Anulada", {
        voidedSaleId: id,
        lineasRepuestas: lineas.length,
      });

      res.json({
        message: "Venta anulada exitosamente.",
        stockRepuesto: lineas.length,
      });
    } catch (errorTransaccion) {
      await dbRun("ROLLBACK").catch(() => {});
      throw errorTransaccion;
    }
  } catch (error) {
    console.error("Error anulando la venta:", error.message);
    res.status(500).json({ error: "Error al anular la venta." });
  }
});

// Get sale ticket data with print status
app.get("/api/sales/:id/ticket", requireAuth, requirePermission("sales:read"), (req, res) => {
  const { id } = req.params;

  // Se devuelve el desglose fiscal y la tasa congelada en la factura. El ticket
  // debe imprimirse con la tasa de la venta, no con la del momento de imprimir.
  const sql = `
    SELECT
      f.id as factura_id,
      f.total_usd,
      f.total_ves,
      f.base_imponible,
      f.monto_iva,
      f.alicuota_iva,
      f.tasa_aplicada,
      f.fecha_factura,
      f.ticket_impreso,
      f.estado,
      u.nombre_completo as usuario_nombre
    FROM facturas f
    JOIN usuarios u ON f.usuario_id = u.id
    WHERE f.id = ?
  `;

  db.get(sql, [id], (err, factura) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener la factura." });
    }

    if (!factura) {
      return res.status(404).json({ error: "Factura no encontrada." });
    }

    // Get productos for this sale - usa snapshots si producto fue borrado
    const productosSql = `
      SELECT 
        fd.cantidad,
        fd.precio_unitario_usd,
        fd.subtotal_usd,
        COALESCE(fd.nombre_producto, p.nombre) as nombre,
        COALESCE(fd.descripcion_producto, p.descripcion) as descripcion
      FROM factura_detalles fd
      LEFT JOIN productos p ON fd.producto_id = p.id
      WHERE fd.factura_id = ?
    `;

    db.all(productosSql, [id], (prodErr, productos) => {
      if (prodErr) {
        return res.status(500).json({ error: "Error al obtener productos." });
      }

      res.json({
        ...factura,
        productos
      });
    });
  });
});

// Mark ticket as printed
// Cabecera de una venta sin sus líneas. La usa el listado de ventas para saber
// si el ticket ya se imprimió sin traerse la factura entera.
app.get("/api/sales/:id/metadata", requireAuth, requirePermission("sales:read"), (req, res) => {
  const { id } = req.params;
  const sql = `
    SELECT f.id, f.total_usd, f.base_imponible, f.monto_iva, f.tasa_aplicada,
           f.estado, f.fecha_factura, f.ticket_impreso,
           u.nombre_completo as usuario_nombre
    FROM facturas f
    JOIN usuarios u ON f.usuario_id = u.id
    WHERE f.id = ?
  `;
  db.get(sql, [id], (err, row) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener los datos de la venta." });
    }
    if (!row) {
      return res.status(404).json({ error: "Venta no encontrada." });
    }
    res.json(row);
  });
});

app.post("/api/sales/:id/mark-printed", requireAuth, requirePermission("sales:create", "sales:reprint"), (req, res) => {
  const { id } = req.params;

  db.run(
    `UPDATE facturas SET ticket_impreso = 1 WHERE id = ?`,
    [id],
    function (err) {
      if (err) {
        return res.status(500).json({ error: "Error al marcar ticket." });
      }

      if (this.changes === 0) {
        return res.status(404).json({ error: "Factura no encontrada." });
      }

      res.json({ success: true, message: "Ticket marcado como impreso." });
    }
  );
});


// Dashboard Statistics Endpoints

// Get daily sales for specific user
app.get("/api/sales/daily/:userId", requireAuth, requireSelfOrPermission("userId", "dashboard:view_ventas_usuario", "reports:read"), (req, res) => {
  const { userId } = req.params;
  const today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD

  const sql = `
    SELECT 
      COUNT(*) as numeroTransacciones,
      ROUND(COALESCE(SUM(total_usd), 0), 2) as totalVentas
    FROM facturas
    WHERE usuario_id = ? 
      AND DATE(fecha_factura) = ?
      AND estado = 'Completada'
  `;

  db.get(sql, [userId, today], (err, row) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener ventas diarias." });
    }

    const promedioVenta = row.numeroTransacciones > 0
      ? row.totalVentas / row.numeroTransacciones
      : 0;

    res.json({
      totalVentas: parseFloat(row.totalVentas || 0),
      numeroTransacciones: row.numeroTransacciones || 0,
      promedioVenta: parseFloat(promedioVenta.toFixed(2))
    });
  });
});

// Get weekly sales for specific user
app.get("/api/sales/weekly/:userId", requireAuth, requireSelfOrPermission("userId", "dashboard:view_ventas_usuario", "reports:read"), (req, res) => {
  const { userId } = req.params;

  const sql = `
    SELECT 
      CASE CAST(strftime('%w', fecha_factura) AS INTEGER)
        WHEN 0 THEN 'Dom'
        WHEN 1 THEN 'Lun'
        WHEN 2 THEN 'Mar'
        WHEN 3 THEN 'Mié'
        WHEN 4 THEN 'Jue'
        WHEN 5 THEN 'Vie'
        WHEN 6 THEN 'Sáb'
      END as day,
      strftime('%w', fecha_factura) as dayNum,
      COUNT(*) as ventas,
      ROUND(COALESCE(SUM(total_usd), 0), 2) as total
    FROM facturas
    WHERE usuario_id = ? 
      AND DATE(fecha_factura) >= DATE('now', '-7 days')
      AND estado = 'Completada'
    GROUP BY dayNum
    ORDER BY dayNum
  `;

  db.all(sql, [userId], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener ventas semanales." });
    }

    // Crear array con todos los días de la semana
    const daysMap = {
      1: 'Lun', 2: 'Mar', 3: 'Mié', 4: 'Jue',
      5: 'Vie', 6: 'Sáb', 0: 'Dom'
    };

    const weekData = [1, 2, 3, 4, 5, 6, 0].map(dayNum => {
      const dayData = rows.find(r => parseInt(r.dayNum) === dayNum);
      return {
        day: daysMap[dayNum],
        ventas: dayData ? dayData.ventas : 0,
        total: dayData ? parseFloat(dayData.total).toFixed(2) : "0.00"
      };
    });

    res.json(weekData);
  });
});

// Get monthly sales (all users)
app.get("/api/dashboard/monthly-sales", requireAuth, requirePermission("dashboard:view_ventas_mensuales"), (req, res) => {
  const months = parseInt(req.query.months) || 6;

  const sql = `
    SELECT 
      CASE CAST(strftime('%m', fecha_factura) AS INTEGER)
        WHEN 1 THEN 'Ene' WHEN 2 THEN 'Feb' WHEN 3 THEN 'Mar'
        WHEN 4 THEN 'Abr' WHEN 5 THEN 'May' WHEN 6 THEN 'Jun'
        WHEN 7 THEN 'Jul' WHEN 8 THEN 'Ago' WHEN 9 THEN 'Sep'
        WHEN 10 THEN 'Oct' WHEN 11 THEN 'Nov' WHEN 12 THEN 'Dic'
      END as name,
      strftime('%m', fecha_factura) as monthNum,
      COUNT(*) as ventas
    FROM facturas
    WHERE DATE(fecha_factura) >= DATE('now', '-${months} months')
      AND estado = 'Completada'
    GROUP BY monthNum
    ORDER BY monthNum
  `;

  db.all(sql, [], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener ventas mensuales." });
    }
    res.json(rows);
  });
});

// Get best sellers
app.get("/api/dashboard/best-sellers", requireAuth, requirePermission("dashboard:view_productos_vendidos"), (req, res) => {
  const limit = parseInt(req.query.limit) || 5;

  // LEFT JOIN + snapshot: un producto descatalogado no debe borrarse del
  // ranking histórico de lo más vendido.
  const sql = `
    SELECT
      COALESCE(fd.nombre_producto, p.nombre) as name,
      SUM(fd.cantidad) as sold
    FROM factura_detalles fd
    LEFT JOIN productos p ON fd.producto_id = p.id
    JOIN facturas f ON fd.factura_id = f.id
    WHERE f.estado = 'Completada'
    GROUP BY COALESCE(fd.nombre_producto, p.nombre)
    ORDER BY sold DESC
    LIMIT ?
  `;

  db.all(sql, [limit], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener productos más vendidos." });
    }
    res.json(rows);
  });
});

// Get sales by user (top users)
app.get("/api/dashboard/sales-by-user", requireAuth, requirePermission("dashboard:view_ventas_usuario"), (req, res) => {
  const limit = parseInt(req.query.limit) || 5;
  const period = req.query.period || 'day'; // day, week, month

  let dateFilter = "";
  if (period === 'day') {
    dateFilter = "AND DATE(f.fecha_factura) = DATE('now')";
  } else if (period === 'week') {
    dateFilter = "AND DATE(f.fecha_factura) >= DATE('now', '-7 days')";
  } else if (period === 'month') {
    dateFilter = "AND DATE(f.fecha_factura) >= DATE('now', 'start of month')";
  }

  // Color palette for users
  const colors = ['#1d3552', '#264264', '#3b6395', '#5287c9', '#a0bcec'];

  const sql = `
    SELECT 
      u.nombre_usuario as name,
      ROUND(COALESCE(SUM(f.total_usd), 0), 2) as value
    FROM usuarios u
    LEFT JOIN facturas f ON u.id = f.usuario_id AND f.estado = 'Completada' ${dateFilter}
    GROUP BY u.id
    HAVING value > 0
    ORDER BY value DESC
    LIMIT ?
  `;

  db.all(sql, [limit], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener ventas por usuario." });
    }

    const result = rows.map((row, index) => ({
      name: row.name,
      value: parseFloat(row.value),
      fill: colors[index % colors.length]
    }));

    res.json(result);
  });
});

// Get daily profit
app.get("/api/dashboard/daily-profit", requireAuth, requirePermission("dashboard:view_ganancia_dia"), (req, res) => {
  const today = new Date().toISOString().split('T')[0];

  // La ganancia se calcula sobre la base imponible (sin IVA, que no es ingreso
  // del negocio) y contra el costo congelado en la línea de la factura.
  //
  // Antes hacía un JOIN interno con productos y usaba p.precio_costo, el costo
  // ACTUAL: cambiar el costo de un producto reescribía la ganancia de todas las
  // ventas pasadas, y las ventas de productos ya borrados desaparecían del
  // cálculo.
  const sql = `
    SELECT
      ROUND(COALESCE(SUM(fd.subtotal_usd), 0), 2) as totalVentas,
      ROUND(COALESCE(SUM(fd.cantidad * COALESCE(fd.precio_costo_producto, p.precio_costo, 0)), 0), 2) as totalCosto
    FROM factura_detalles fd
    LEFT JOIN productos p ON fd.producto_id = p.id
    JOIN facturas f ON fd.factura_id = f.id
    WHERE DATE(f.fecha_factura) = ?
      AND f.estado = 'Completada'
  `;

  db.get(sql, [today], (err, row) => {
    if (err) {
      return res.status(500).json({ error: "Error al calcular ganancia del día." });
    }

    const ganancia = (row.totalVentas - row.totalCosto).toFixed(2);
    res.json({ ganancia: parseFloat(ganancia) });
  });
});

// Get monthly total
app.get("/api/dashboard/monthly-total", requireAuth, requirePermission("dashboard:view_total_facturado"), (req, res) => {
  const sql = `
    SELECT ROUND(COALESCE(SUM(total_usd), 0), 2) as total
    FROM facturas
    WHERE DATE(fecha_factura) >= DATE('now', 'start of month')
      AND estado = 'Completada'
  `;

  db.get(sql, [], (err, row) => {
    if (err) {
      return res.status(500).json({ error: "Error al calcular total facturado del mes." });
    }

    res.json({ total: parseFloat(row.total).toFixed(2) });
  });
});


// Reports Endpoints

// Get all sales (with optional date filtering)
app.get("/api/reports/sales", requireAuth, requirePermission("reports:read"), (req, res) => {
  const { startDate, endDate } = req.query;

  // Se devuelve el desglose además del total, para que un reporte pueda
  // distinguir la base imponible del IVA en vez de mezclarlos.
  let sql = `
    SELECT
      f.id,
      DATE(f.fecha_factura) as fecha,
      ROUND(f.total_usd, 2) as montoUSD,
      ROUND(f.total_ves, 2) as montoBS,
      ROUND(COALESCE(f.base_imponible, f.total_usd), 2) as baseUSD,
      ROUND(COALESCE(f.monto_iva, 0), 2) as ivaUSD,
      f.tasa_aplicada as tasa,
      u.nombre_usuario as usuario
    FROM facturas f
    JOIN usuarios u ON f.usuario_id = u.id
    WHERE f.estado = 'Completada'
  `;

  const params = [];

  if (startDate && endDate) {
    sql += ` AND DATE(f.fecha_factura) BETWEEN ? AND ?`;
    params.push(startDate, endDate);
  }

  sql += ` ORDER BY f.fecha_factura DESC`;

  db.all(sql, params, (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener historial de ventas." });
    }
    res.json(rows);
  });
});

// Get sales aggregated for charts (daily/weekly/monthly)
app.get("/api/reports/sales/chart/:timeframe", requireAuth, requirePermission("reports:read"), (req, res) => {
  const { timeframe } = req.params;

  let sql;

  switch (timeframe) {
    case 'diario':
      sql = `
        SELECT 
          CASE CAST(strftime('%w', fecha_factura) AS INTEGER)
            WHEN 0 THEN 'Dom' WHEN 1 THEN 'Lun' WHEN 2 THEN 'Mar'
            WHEN 3 THEN 'Mié' WHEN 4 THEN 'Jue' WHEN 5 THEN 'Vie' WHEN 6 THEN 'Sáb'
          END as name,
          ROUND(SUM(total_usd), 2) as ventas
        FROM facturas
        WHERE DATE(fecha_factura) >= DATE('now', '-7 days')
          AND estado = 'Completada'
        GROUP BY name
        ORDER BY strftime('%w', fecha_factura)
      `;
      break;
    case 'semanal':
      sql = `
        SELECT 
          'Sem ' || ((strftime('%j', fecha_factura)-1)/7 + 1) as name,
          ROUND(SUM(total_usd), 2) as ventas
        FROM facturas
        WHERE DATE(fecha_factura) >= DATE('now', '-28 days')
          AND estado = 'Completada'
        GROUP BY name
        ORDER BY fecha_factura
        LIMIT 4
      `;
      break;
    case 'mensual':
      sql = `
        SELECT 
          CASE CAST(strftime('%m', fecha_factura) AS INTEGER)
            WHEN 1 THEN 'Ene' WHEN 2 THEN 'Feb' WHEN 3 THEN 'Mar'
            WHEN 4 THEN 'Abr' WHEN 5 THEN 'May' WHEN 6 THEN 'Jun'
            WHEN 7 THEN 'Jul' WHEN 8 THEN 'Ago' WHEN 9 THEN 'Sep'
            WHEN 10 THEN 'Oct' WHEN 11 THEN 'Nov' WHEN 12 THEN 'Dic'
          END as name,
          ROUND(SUM(total_usd), 2) as ventas
        FROM facturas
        WHERE DATE(fecha_factura) >= DATE('now', '-6 months')
          AND estado = 'Completada'
        GROUP BY strftime('%m', fecha_factura)
        ORDER BY fecha_factura
      `;
      break;
    default:
      return res.status(400).json({ error: "Timeframe inválido" });
  }

  db.all(sql, [], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener datos de gráfica." });
    }
    res.json(rows);
  });
});

// Get all products for reports
app.get("/api/reports/products", requireAuth, requirePermission("reports:read"), (req, res) => {
  const sql = `
    SELECT 
      p.id,
      p.nombre as name,
      p.descripcion,
      p.barcode,
      p.categoria,
      ROUND(p.precio_costo, 2) as precio_costo,
      ROUND(p.precio_venta, 2) as precio_venta,
      COALESCE(SUM(fd.cantidad), 0) as sold
    FROM productos p
    LEFT JOIN factura_detalles fd ON p.id = fd.producto_id
    LEFT JOIN facturas f ON fd.factura_id = f.id AND f.estado = 'Completada'
    GROUP BY p.id
    ORDER BY p.id ASC
  `;

  db.all(sql, [], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener productos." });
    }
    res.json(rows);
  });
});





// Dollar History Endpoints - Removed duplicate endpoint, using the one below at line ~1770

// Backups
app.get("/api/backups", requireAuth, requirePermission("backups:read"), (req, res) => {
  fs.readdir(backupDir, (err, files) => {
    if (err) {
      return res.status(500).json({ error: "No se pudo leer el directorio de backups." });
    }
    // Incluye también los respaldos que crea el sistema de migraciones: si una
    // actualización de esquema sale mal, esa copia es la vía de vuelta y debe
    // poder elegirse desde la interfaz.
    const backups = files
      .filter(file => (file.startsWith("backup-") || file.startsWith("pre-migracion-")) && file.endsWith(".db"))
      .map(file => {
        const stats = fs.statSync(path.join(backupDir, file));
        return {
          filename: file,
          createdAt: stats.mtime,
          size: stats.size,
          tipo: file.startsWith("pre-migracion-") ? "Previo a actualización" : "Copia de seguridad"
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json(backups);
  });
});

app.post("/api/backups/create", requireAuth, requirePermission("backups:create"), (req, res) => {
  // El usuario sale de la sesión, no del cuerpo de la petición: el cliente ya no
  // decide a quién se le atribuye la acción.
  createBackup(req.user.id, "manual", (err, message) => {
    if (err) {
      return res.status(500).json({ error: "No se pudo crear la copia de seguridad." });
    }
    res.status(201).json({ message });
    // Note: createAuditLog is called internally by createBackup
  });
});

// Solo nombres generados por createBackup o por el sistema de migraciones.
// Sin esta lista blanca, un `filename` con "../" copiaba cualquier archivo del
// disco encima de la base de datos de producción.
const NOMBRE_BACKUP_VALIDO = /^(backup|pre-migracion)-[A-Za-z0-9._-]+\.db$/;

/** Comprueba que el archivo empiece con la cabecera de una base SQLite. */
function esArchivoSQLite(rutaArchivo) {
  let fd;
  try {
    fd = fs.openSync(rutaArchivo, 'r');
    const cabecera = Buffer.alloc(16);
    fs.readSync(fd, cabecera, 0, 16, 0);
    return cabecera.toString('utf8', 0, 15) === 'SQLite format 3';
  } catch (err) {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

app.post("/api/backups/restore", requireAuth, requirePermission("backups:restore"), (req, res) => {
  const { filename } = req.body;

  if (typeof filename !== 'string' || !NOMBRE_BACKUP_VALIDO.test(filename)) {
    return res.status(400).json({ error: "Nombre de archivo de backup inválido." });
  }

  const backupFilePath = path.join(backupDir, filename);

  // Defensa en profundidad: la ruta resuelta debe quedar dentro de backupDir.
  const dentroDeBackupDir = path.resolve(backupFilePath).startsWith(path.resolve(backupDir) + path.sep);
  if (!dentroDeBackupDir) {
    return res.status(400).json({ error: "Ruta de backup inválida." });
  }

  if (!fs.existsSync(backupFilePath)) {
    return res.status(404).json({ error: "El archivo de backup no existe." });
  }

  if (!esArchivoSQLite(backupFilePath)) {
    return res.status(400).json({ error: "El archivo no es una base de datos SQLite válida." });
  }

  // Respaldo de la base actual antes de sobrescribirla: si el backup elegido
  // resulta estar dañado, todavía se puede volver atrás.
  const marca = new Date().toISOString().replace(/[:.]/g, "-").replace("Z", "");
  const respaldoPrevio = path.join(backupDir, `backup-pre-restauracion-${marca}.db`);

  db.run(`VACUUM INTO ?`, [respaldoPrevio], (vacuumErr) => {
    if (vacuumErr) {
      console.error("[Restore] No se pudo respaldar la base actual:", vacuumErr.message);
      return res.status(500).json({ error: "No se pudo respaldar la base actual antes de restaurar." });
    }

    db.close(err => {
      if (err) {
        return res.status(500).json({ error: "No se pudo cerrar la base de datos para restaurar." });
      }

      fs.copyFile(backupFilePath, dbPath, (copyErr) => {
        if (copyErr) {
          // Reconecta a lo que haya quedado para no dejar el servidor sin base.
          connectToDatabase();
          return res.status(500).json({ error: "Ocurrió un error al restaurar la base de datos." });
        }

        // El backup restaurado puede tener un esquema viejo: connectToDatabase
        // vuelve a pasar las migraciones sobre él.
        connectToDatabase((readyErr) => {
          if (readyErr) {
            return res.status(500).json({
              error: "La base se restauró pero no se pudo preparar. Revisar los registros del servidor."
            });
          }
          createAuditLog(req.user.id, "Backup Restaurado", { filename, respaldoPrevio: path.basename(respaldoPrevio) });
          res.json({ message: "Restauración completada. La aplicación se recargará." });
        });
      });
    });
  });
});

/**
 * Parámetros con los que se facturará: alícuota de IVA y tasa de cambio vigente.
 *
 * La pantalla de ventas los usa para previsualizar el importe. Se sirven desde
 * aquí, y no desde la API externa del dólar, para que lo que ve el cajero en
 * pantalla sea exactamente lo que el servidor va a cobrar: si la vista previa
 * usara una tasa distinta, el ticket saldría por otro importe.
 */
app.get("/api/settings/tax", requireAuth, async (req, res) => {
  try {
    const tasaRow = await dbGet(`SELECT tasa FROM tasas_de_cambio ORDER BY fecha_hora DESC LIMIT 1`);
    res.json({
      alicuota_iva: await leerAlicuotaIva(),
      tasa: tasaRow ? tasaRow.tasa : null,
    });
  } catch (error) {
    console.error("Error leyendo los parámetros de venta:", error.message);
    res.status(500).json({ error: "Error al obtener la configuración de venta." });
  }
});

// Backup Configuration Endpoints
app.get("/api/settings/backup-config", requireAuth, requirePermission("backups:read", "backups:configure"), (req, res) => {
  loadBackupConfig((err, config) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener configuración de backups." });
    }
    res.json({
      enabled: Boolean(config.enabled),
      interval_value: config.interval_value,
      interval_unit: config.interval_unit,
      last_backup: config.last_backup
    });
  });
});

app.post("/api/settings/backup-config", requireAuth, requirePermission("backups:configure"), (req, res) => {
  const { enabled, interval_value, interval_unit } = req.body;

  // Validations
  if (typeof enabled !== 'boolean') {
    return res.status(400).json({ error: "'enabled' debe ser un valor booleano." });
  }

  if (!interval_value || interval_value < 1) {
    return res.status(400).json({ error: "El intervalo debe ser mayor a 0." });
  }

  if (!['minutes', 'hours'].includes(interval_unit)) {
    return res.status(400).json({ error: "La unidad debe ser 'minutes' o 'hours'." });
  }

  // Additional validations for reasonable ranges
  if (interval_unit === 'minutes' && (interval_value < 8 || interval_value > 1440)) {
    return res.status(400).json({ error: "El intervalo en minutos debe estar entre 8 y 1440 (24 horas)." });
  }

  if (interval_unit === 'hours' && (interval_value < 1 || interval_value > 72)) {
    return res.status(400).json({ error: "El intervalo en horas debe estar entre 1 y 72 (3 días)." });
  }

  const updateSql = `UPDATE backup_config SET enabled = ?, interval_value = ?, interval_unit = ?, updated_at = ? WHERE id = 1`;
  const now = new Date().toISOString();

  db.run(updateSql, [enabled ? 1 : 0, interval_value, interval_unit, now], function (err) {
    if (err) {
      return res.status(500).json({ error: "Error al actualizar la configuración." });
    }

    // Stop current backups
    stopAutomaticBackups();

    // Start backups if enabled
    if (enabled) {
      setTimeout(() => startAutomaticBackups(), 500);
    }

    createAuditLog(req.user.id, "Configuración de Backup Actualizada", { enabled, interval_value, interval_unit });
    res.json({ message: "Configuración actualizada exitosamente." });
  });
});

// Users
app.get("/api/users", requireAuth, requirePermission("users:read"), (req, res) => {
  const sql = `SELECT u.id, u.nombre_completo, u.nombre_usuario, u.cedula, u.telefono, r.nombre as role
               FROM usuarios u JOIN roles r ON u.rol_id = r.id ORDER BY u.id DESC`;
  db.all(sql, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener los usuarios." });
      return;
    }
    res.json(rows);
  });
});

app.post("/api/users", requireAuth, requirePermission("users:create"), async (req, res) => {
  const { nombre_usuario, nombre_completo, cedula, telefono, password, role, answers } = req.body;

  if (!nombre_usuario || !nombre_completo || !cedula || !telefono || !password || !role) {
    return res.status(400).json({
      error: "Los campos nombre de usuario, nombre completo, cédula, teléfono, contraseña y rol son obligatorios.",
    });
  }

  if (!answers || !Array.isArray(answers) || answers.some(a => !a.answer.trim() || !a.question_id)) {
    return res.status(400).json({ error: "Todas las respuestas de seguridad y sus preguntas asociadas son obligatorias." });
  }

  try {
    const hashedPassword = await bcrypt.hash(password, saltRounds);

    // Get role_id
    const roleRow = await new Promise((resolve, reject) => {
      db.get(`SELECT id FROM roles WHERE nombre = ?`, [role], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });

    if (!roleRow) {
      return res.status(400).json({ error: "Rol especificado no encontrado." });
    }

    const rol_id = roleRow.id;

    const userInsertSql = `INSERT INTO usuarios (nombre_usuario, nombre_completo, cedula, telefono, contrasena, rol_id) VALUES (?, ?, ?, ?, ?, ?)`;

    const userId = await new Promise((resolve, reject) => {
      db.run(userInsertSql, [nombre_usuario, nombre_completo, cedula, telefono, hashedPassword, rol_id], function (err) {
        if (err) reject(err);
        else resolve(this.lastID);
      });
    });

    for (const answer of answers) {
      const hashedSecurityAnswer = await bcrypt.hash(answer.answer, saltRounds);
      await new Promise((resolve, reject) => {
        db.run(
          `INSERT INTO respuestas_seguridad_usuario (usuario_id, pregunta_id, respuesta) VALUES (?, ?, ?)`,
          [userId, answer.question_id, hashedSecurityAnswer],
          (err) => {
            if (err) reject(err);
            else resolve();
          }
        );
      });
    }

    res.status(201).json({ message: "Usuario creado exitosamente.", userId: userId });
    createAuditLog(req.user.id, "Usuario Creado", { newUserId: userId, username: nombre_usuario });

  } catch (error) {
    console.error("Error creating user:", error.message);
    // Check for unique constraint errors
    if (error.message.includes("UNIQUE constraint failed: usuarios.cedula")) {
      return res.status(400).json({ error: "La cédula ya está registrada." });
    }
    if (error.message.includes("UNIQUE constraint failed: usuarios.telefono")) {
      return res.status(400).json({ error: "El teléfono ya está registrado." });
    }
    if (error.message.includes("UNIQUE constraint failed: usuarios.nombre_usuario")) {
      return res.status(400).json({ error: "El nombre de usuario ya está en uso." });
    }
    res.status(500).json({ error: "Error al crear el usuario." });
  }
});

app.put("/api/users/:id", requireAuth, requirePermission("users:update"), async (req, res) => {
  const { id } = req.params;
  const { nombre_completo, cedula, telefono, password, role } = req.body;

  if (!nombre_completo || !cedula || !telefono || !role) {
    return res.status(400).json({
      error: "Los campos nombre completo, cédula, teléfono y rol son obligatorios.",
    });
  }

  try {
    let hashedPassword = null;
    if (password) {
      hashedPassword = await bcrypt.hash(password, saltRounds);
    }

    // Get role_id
    const roleRow = await new Promise((resolve, reject) => {
      db.get(`SELECT id FROM roles WHERE nombre = ?`, [role], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });

    if (!roleRow) {
      return res.status(400).json({ error: "Rol especificado no encontrado." });
    }

    const rol_id = roleRow.id;

    let userUpdateSql = `UPDATE usuarios SET nombre_completo = ?, cedula = ?, telefono = ?, rol_id = ?`;
    let params = [nombre_completo, cedula, telefono, rol_id];

    if (hashedPassword) {
      userUpdateSql += `, contrasena = ?`;
      params.push(hashedPassword);
    }
    userUpdateSql += ` WHERE id = ?`;
    params.push(id);

    const changes = await new Promise((resolve, reject) => {
      db.run(userUpdateSql, params, function (err) {
        if (err) reject(err);
        else resolve(this.changes);
      });
    });

    if (changes === 0) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    res.json({ message: "Usuario actualizado exitosamente." });
    createAuditLog(req.user.id, "Usuario Actualizado", { updatedUserId: id, nombre_completo: nombre_completo });

  } catch (error) {
    console.error("Error updating user:", error.message);
    if (error.message.includes("UNIQUE constraint failed: usuarios.cedula")) {
      return res.status(400).json({ error: "La cédula ya está registrada para otro usuario." });
    }
    if (error.message.includes("UNIQUE constraint failed: usuarios.telefono")) {
      return res.status(400).json({ error: "El teléfono ya está registrado para otro usuario." });
    }
    res.status(500).json({ error: "Error al actualizar el usuario." });
  }
});

app.delete("/api/users/:id", requireAuth, requirePermission("users:delete"), (req, res) => {
  const { id } = req.params;

  db.get(`SELECT id, nombre_usuario, rol_id FROM usuarios WHERE id = ?`, [id], (err, usuario) => {
    if (err) {
      return res.status(500).json({ error: "Error al verificar el usuario." });
    }
    if (!usuario) {
      // Antes se respondía "eliminado exitosamente" aunque el usuario no existiera.
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    // Un usuario con ventas registradas no puede borrarse: la factura quedaría
    // sin responsable y se perdería la trazabilidad contable.
    db.get(`SELECT COUNT(*) as count FROM facturas WHERE usuario_id = ?`, [id], (ventasErr, ventas) => {
      if (ventasErr) {
        return res.status(500).json({ error: "Error al verificar las ventas del usuario." });
      }

      if (ventas.count > 0) {
        return res.status(400).json({
          error: "USER_HAS_SALES",
          count: ventas.count,
          message: `No se puede eliminar a "${usuario.nombre_usuario}" porque tiene ${ventas.count} venta(s) registrada(s).`
        });
      }

      // Tampoco puede quedar el sistema sin nadie capaz de administrar usuarios.
      const contarAdminsSql = `
        SELECT COUNT(DISTINCT u.id) as count
        FROM usuarios u
        JOIN rol_permisos rp ON rp.rol_id = u.rol_id
        JOIN permissions p ON p.id = rp.permission_id
        WHERE p.name = 'users:create' AND u.id != ?
      `;

      db.get(contarAdminsSql, [id], (adminErr, admins) => {
        if (adminErr) {
          return res.status(500).json({ error: "Error al verificar los administradores." });
        }

        if (admins.count === 0) {
          return res.status(400).json({
            error: "LAST_ADMIN",
            message: "No se puede eliminar al único usuario que puede administrar usuarios."
          });
        }

        db.run(`DELETE FROM usuarios WHERE id = ?`, [id], function (deleteErr) {
          if (deleteErr) {
            console.error("Error al eliminar el usuario:", deleteErr.message);
            return res.status(500).json({ error: "Error al eliminar el usuario." });
          }
          // La bitácora del usuario se conserva: bitacora_acciones.usuario_id es
          // ON DELETE SET NULL, no CASCADE.
          res.json({ message: "Usuario eliminado exitosamente." });
          createAuditLog(req.user.id, "Usuario Eliminado", {
            deletedUserId: id,
            username: usuario.nombre_usuario
          });
        });
      });
    });
  });
});

// Roles
app.get("/api/roles", requireAuth, requirePermission("roles:read", "users:read", "users:create", "users:update"), (req, res) => {
  const sql = `SELECT id, nombre FROM roles ORDER BY nombre ASC`;
  db.all(sql, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener los roles." });
      return;
    }
    res.json(rows);
  });
});

app.post("/api/roles", requireAuth, requirePermission("roles:create"), (req, res) => {
  const { nombre } = req.body;
  const sql = `INSERT INTO roles (nombre) VALUES (?)`;
  db.run(sql, [nombre], function (err) {
    if (err) {
      return res.status(500).json({ error: "Error al crear el rol." });
    }
    res.status(201).json({ message: "Rol creado exitosamente.", roleId: this.lastID });
    createAuditLog(req.user.id, "Rol Creado", { newRoleId: this.lastID, name: nombre });
  });
});

app.put("/api/roles/:id", requireAuth, requirePermission("roles:update"), (req, res) => {
  const { id } = req.params;
  const { nombre } = req.body;
  const sql = `UPDATE roles SET nombre = ? WHERE id = ?`;
  db.run(sql, [nombre, id], function (err) {
    if (err) {
      return res.status(500).json({ error: "Error al actualizar el rol." });
    }
    res.json({ message: "Rol actualizado exitosamente." });
    createAuditLog(req.user.id, "Rol Actualizado", { updatedRoleId: id, name: nombre });
  });
});

app.delete("/api/roles/:id", requireAuth, requirePermission("roles:delete"), (req, res) => {
  const { id } = req.params;

  db.get(`SELECT id, nombre FROM roles WHERE id = ?`, [id], (err, rol) => {
    if (err) {
      return res.status(500).json({ error: "Error al verificar el rol." });
    }
    if (!rol) {
      return res.status(404).json({ error: "Rol no encontrado." });
    }

    // Borrar un rol en uso dejaba a esos usuarios con un rol_id colgante y,
    // como /api/users hace un JOIN interno con roles, desaparecían de la lista.
    db.get(`SELECT COUNT(*) as count FROM usuarios WHERE rol_id = ?`, [id], (usuariosErr, usuarios) => {
      if (usuariosErr) {
        return res.status(500).json({ error: "Error al verificar los usuarios del rol." });
      }

      if (usuarios.count > 0) {
        return res.status(400).json({
          error: "ROLE_IN_USE",
          count: usuarios.count,
          roleName: rol.nombre,
          message: `No se puede eliminar el rol "${rol.nombre}" porque ${usuarios.count} usuario(s) lo tienen asignado.`
        });
      }

      db.run(`DELETE FROM roles WHERE id = ?`, [id], function (deleteErr) {
        if (deleteErr) {
          console.error("Error al eliminar el rol:", deleteErr.message);
          return res.status(500).json({ error: "Error al eliminar el rol." });
        }
        res.json({ message: "Rol eliminado exitosamente." });
        createAuditLog(req.user.id, "Rol Eliminado", { deletedRoleId: id, name: rol.nombre });
      });
    });
  });
});

// Permissions
app.get("/api/permissions", requireAuth, requirePermission("roles:read"), (req, res) => {
  const sql = `SELECT id, name, description FROM permissions ORDER BY id`;
  db.all(sql, [], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener los permisos." });
      return;
    }
    res.json(rows);
  });
});

app.get("/api/roles/:id/permissions", requireAuth, requirePermission("roles:read"), (req, res) => {
  const { id } = req.params;
  const sql = `
    SELECT p.id, p.name, p.description 
    FROM permissions p 
    JOIN rol_permisos rp ON p.id = rp.permission_id 
    WHERE rp.rol_id = ?
  `;
  db.all(sql, [id], (err, rows) => {
    if (err) {
      res.status(500).json({ error: "Error al obtener los permisos del rol." });
      return;
    }
    res.json(rows);
  });
});

app.put("/api/roles/:id/permissions", requireAuth, requirePermission("roles:update"), (req, res) => {
  const { id } = req.params;
  const { permissionIds } = req.body;

  if (!Array.isArray(permissionIds)) {
    return res.status(400).json({ error: "Formato de permisos inválido." });
  }

  const deleteSql = `DELETE FROM rol_permisos WHERE rol_id = ?`;
  const insertSql = `INSERT INTO rol_permisos (rol_id, permission_id) VALUES (?, ?)`;

  db.serialize(() => {
    db.run("BEGIN TRANSACTION");
    db.run(deleteSql, [id], (err) => {
      if (err) {
        db.run("ROLLBACK");
        return res.status(500).json({ error: "Error al eliminar permisos anteriores." });
      }

      const stmt = db.prepare(insertSql);
      permissionIds.forEach((permId) => {
        stmt.run(id, permId);
      });
      stmt.finalize((err) => {
        if (err) {
          db.run("ROLLBACK");
          return res.status(500).json({ error: "Error al asignar nuevos permisos." });
        }
        db.run("COMMIT");
        res.json({ message: "Permisos actualizados exitosamente." });
      });
    });
  });
});

// Get user permissions
app.get("/api/users/:userId/permissions", requireAuth, requireSelfOrPermission("userId", "users:read"), (req, res) => {
  const { userId } = req.params;

  // La tabla es `permissions` con columna `name`. Esta consulta apuntaba a una
  // tabla `permisos` y una columna `nombre` que no existen, así que el endpoint
  // devolvía siempre 500 y los permisos nunca se refrescaban.
  const sql = `
    SELECT p.name
    FROM permissions p
    JOIN rol_permisos rp ON p.id = rp.permission_id
    JOIN usuarios u ON rp.rol_id = u.rol_id
    WHERE u.id = ?
  `;

  db.all(sql, [userId], (err, rows) => {
    if (err) {
      console.error("Error fetching user permissions:", err);
      return res.status(500).json({ error: "Error al obtener permisos." });
    }
    const permissions = rows.map(row => row.name);
    res.json(permissions);
  });
});

// Audit Log
app.get("/api/audit-log", requireAuth, requirePermission("dashboard:view_bitacora"), (req, res) => {
  const { username, date } = req.query;
  // LEFT JOIN: las entradas cuyo usuario fue eliminado, y las que el sistema
  // registra sin usuario asociado, deben seguir apareciendo. Con un JOIN interno
  // desaparecían del historial.
  let sql = `
    SELECT b.id, b.accion, b.detalles, b.fecha,
           COALESCE(u.nombre_usuario, 'Sistema') as user
    FROM bitacora_acciones b
    LEFT JOIN usuarios u ON b.usuario_id = u.id
    WHERE b.fecha IS NOT NULL AND b.fecha != ''
  `;
  const params = [];

  if (username) {
    sql += ` AND u.nombre_usuario LIKE ?`;
    params.push(`%${username}%`);
  }

  if (date) {
    // SQLite date function to extract YYYY-MM-DD in local time
    sql += ` AND date(b.fecha, 'localtime') = ?`;
    params.push(date);
  }

  sql += ` ORDER BY b.fecha DESC LIMIT 1000`;

  db.all(sql, params, (err, rows) => {
    if (err) {
      console.error("Error fetching audit log:", err);
      return res.status(500).json({ error: "Error al obtener la bitácora de acciones." });
    }
    res.json(rows);
  });
});

// Dollar History - Using existing tasas_de_cambio table
// GET dollar history from database
app.get("/api/dollar-history", requireAuth, (req, res) => {
  const sql = `SELECT id, tasa as rate, fecha as date, fecha_hora as timestamp FROM tasas_de_cambio ORDER BY fecha_hora DESC LIMIT 30`;

  db.all(sql, [], (err, rows) => {
    if (err) {
      console.error("Error reading dollar history:", err);
      return res.status(500).json({ error: "Error al leer el historial de precios del dólar." });
    }

    // Transform to match expected format
    const history = rows.map(row => ({
      date: row.date,
      rate: Number(row.rate).toFixed(2),
      timestamp: row.timestamp
    }));

    res.json(history); // Return in DESC order (newest first)
  });
});

// POST new dollar rate to database
// Only creates a new entry if the rate is different from the last entry of the day
app.post("/api/dollar-history", requireAuth, (req, res) => {
  // `origen` distingue la tasa que llega de la API externa de la que teclea un
  // usuario. Sin carga manual, un local sin internet no podría facturar, porque
  // la venta exige una tasa vigente.
  const { rate, origen } = req.body;
  const esManual = origen === 'manual';

  // `!rate || isNaN(rate)` dejaba pasar tasas negativas: -250 no es falsy y no
  // es NaN. Se exige un número finito y estrictamente positivo, con un techo
  // razonable para atajar errores de tecleo o respuestas corruptas de la API.
  const tasa = Number(rate);
  if (!Number.isFinite(tasa) || tasa <= 0 || tasa > 1000000) {
    return res.status(400).json({ error: "Tasa de cambio inválida." });
  }

  const today = new Date().toISOString().split('T')[0];
  const now = new Date().toISOString(); // Full timestamp for fecha_hora

  // Check the most recent entry for today
  const checkSql = `SELECT id, tasa, fecha_hora FROM tasas_de_cambio WHERE fecha = ? ORDER BY fecha_hora DESC LIMIT 1`;

  db.get(checkSql, [today], (err, existing) => {
    if (err) {
      console.error("Error checking existing rate:", err);
      return res.status(500).json({ error: "Error al verificar la tasa existente." });
    }

    // Una tasa tecleada a mano siempre se registra: es una decisión explícita
    // del negocio y debe quedar en el historial aunque coincida con la vigente.
    if (!esManual && existing && Math.abs(existing.tasa - tasa) < 0.01) {
      return res.json({
        message: "Tasa ya registrada para hoy con el mismo valor.",
        entry: { date: today, rate: Number(existing.tasa).toFixed(2), timestamp: existing.fecha_hora }
      });
    }

    // Insert new entry (either first of the day or different rate)
    const insertSql = `INSERT INTO tasas_de_cambio (tasa, fecha, fecha_hora) VALUES (?, ?, ?)`;

    db.run(insertSql, [tasa, today, now], function (insertErr) {
      if (insertErr) {
        console.error("Error inserting rate:", insertErr);
        return res.status(500).json({ error: "Error al guardar la tasa." });
      }

      res.status(201).json({
        message: esManual ? "Tasa registrada manualmente." : "Tasa guardada exitosamente.",
        entry: { date: today, rate: tasa.toFixed(2), timestamp: now }
      });

      if (esManual) {
        createAuditLog(req.user.id, "Tasa de Cambio Manual", { tasa });
      }
    });
  });
});



// --- Security Settings Endpoints ---

// Verify current password
app.post("/api/users/verify-password", requireAuth, requireSelfOrPermission("userId"), async (req, res) => {
  const { userId, currentPassword } = req.body;

  if (!userId || !currentPassword) {
    return res.status(400).json({ error: "Usuario y contraseña son obligatorios." });
  }

  const sql = `SELECT contrasena FROM usuarios WHERE id = ?`;

  db.get(sql, [userId], async (err, user) => {
    if (err || !user) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    const passwordMatch = await bcrypt.compare(currentPassword, user.contrasena);
    res.json({ valid: passwordMatch });
  });
});

// Change password
app.post("/api/users/change-password", requireAuth, requireSelfOrPermission("userId"), async (req, res) => {
  const { userId, currentPassword, newPassword } = req.body;

  if (!userId || !currentPassword || !newPassword) {
    return res.status(400).json({ error: "Todos los campos son obligatorios." });
  }

  if (newPassword.length < 6) {
    return res.status(400).json({ error: "La nueva contraseña debe tener al menos 6 caracteres." });
  }

  try {
    // First verify current password
    const getUserSql = `SELECT contrasena, nombre_usuario FROM usuarios WHERE id = ?`;

    const user = await new Promise((resolve, reject) => {
      db.get(getUserSql, [userId], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });

    if (!user) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    const passwordMatch = await bcrypt.compare(currentPassword, user.contrasena);

    if (!passwordMatch) {
      return res.status(401).json({ error: "Contraseña actual incorrecta." });
    }

    // Hash new password and update
    const hashedPassword = await bcrypt.hash(newPassword, saltRounds);
    const updateSql = `UPDATE usuarios SET contrasena = ? WHERE id = ?`;

    await new Promise((resolve, reject) => {
      db.run(updateSql, [hashedPassword, userId], (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    // Cambiar la contraseña cierra las demás sesiones del usuario: si alguien
    // se había quedado dentro con la contraseña vieja, queda fuera.
    db.run(`DELETE FROM sesiones WHERE usuario_id = ? AND token_hash != ?`,
      [userId, req.sessionTokenHash || ''], (sesErr) => {
        if (sesErr) console.error("Error cerrando sesiones anteriores:", sesErr.message);
      });

    res.json({ message: "Contraseña actualizada exitosamente." });
    createAuditLog(userId, "Cambio de Contraseña", { username: user.nombre_usuario });

  } catch (error) {
    console.error("Error changing password:", error);
    res.status(500).json({ error: "Error al cambiar la contraseña." });
  }
});

// Get user's current security questions (only the questions, not answers)
app.get("/api/users/:userId/security-questions", requireAuth, requireSelfOrPermission("userId", "users:update"), (req, res) => {
  const { userId } = req.params;

  const sql = `
    SELECT ps.id, ps.pregunta 
    FROM preguntas_seguridad ps
    JOIN respuestas_seguridad_usuario rsu ON ps.id = rsu.pregunta_id
    WHERE rsu.usuario_id = ?
    ORDER BY rsu.pregunta_id
  `;

  db.all(sql, [userId], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: "Error al obtener las preguntas de seguridad." });
    }
    res.json(rows);
  });
});

// Update user's security questions
app.put("/api/users/:userId/security-questions", requireAuth, requireSelfOrPermission("userId"), async (req, res) => {
  const { userId } = req.params;
  const { currentPassword, questions } = req.body;

  if (!currentPassword || !questions || !Array.isArray(questions)) {
    return res.status(400).json({ error: "Datos inválidos." });
  }

  if (questions.length < 3) {
    return res.status(400).json({ error: "Debes seleccionar al menos 3 preguntas de seguridad." });
  }

  if (questions.some(q => !q.answer || !q.answer.trim() || !q.question_id)) {
    return res.status(400).json({ error: "Todas las respuestas son obligatorias." });
  }

  try {
    // First verify current password
    const getUserSql = `SELECT contrasena, nombre_usuario FROM usuarios WHERE id = ?`;

    const user = await new Promise((resolve, reject) => {
      db.get(getUserSql, [userId], (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });

    if (!user) {
      return res.status(404).json({ error: "Usuario no encontrado." });
    }

    const passwordMatch = await bcrypt.compare(currentPassword, user.contrasena);

    if (!passwordMatch) {
      return res.status(401).json({ error: "Contraseña incorrecta." });
    }

    // Delete existing security answers and insert new ones
    const deleteSql = `DELETE FROM respuestas_seguridad_usuario WHERE usuario_id = ?`;

    await new Promise((resolve, reject) => {
      db.run(deleteSql, [userId], (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    // Insert new answers
    for (const question of questions) {
      const hashedAnswer = await bcrypt.hash(question.answer, saltRounds);
      await new Promise((resolve, reject) => {
        db.run(
          `INSERT INTO respuestas_seguridad_usuario (usuario_id, pregunta_id, respuesta) VALUES (?, ?, ?)`,
          [userId, question.question_id, hashedAnswer],
          (err) => {
            if (err) reject(err);
            else resolve();
          }
        );
      });
    }

    res.json({ message: "Preguntas de seguridad actualizadas exitosamente." });
    createAuditLog(userId, "Actualización de Preguntas de Seguridad", { username: user.nombre_usuario });

  } catch (error) {
    console.error("Error updating security questions:", error);
    res.status(500).json({ error: "Error al actualizar las preguntas de seguridad." });
  }
});

// =============================================
// ERROR REPORTS ENDPOINTS
// =============================================

// Create manual error report (user-submitted)
app.post("/api/error-reports", requireAuth, (req, res) => {
  const { userId, modulo, accion, descripcion } = req.body;

  if (!userId || !modulo || !accion || !descripcion) {
    return res.status(400).json({ error: "Todos los campos son obligatorios." });
  }

  const sql = `INSERT INTO error_reports (usuario_id, modulo, accion, descripcion, tipo) VALUES (?, ?, ?, ?, 'manual')`;

  db.run(sql, [userId, modulo, accion, descripcion], function (err) {
    if (err) {
      console.error("Error creating error report:", err.message);
      return res.status(500).json({ error: "Error al crear el reporte de error." });
    }

    const reportId = this.lastID;

    // Get username for notification
    db.get(`SELECT nombre_usuario FROM usuarios WHERE id = ?`, [userId], (err, user) => {
      const username = user ? user.nombre_usuario : 'Desconocido';

      // Send Telegram notification using external module
      notifyManualErrorReport({
        reportId,
        modulo,
        username,
        accion,
        descripcion
      });
    });

    createAuditLog(userId, "Reporte de Error Creado", { reportId, modulo, tipo: 'manual' });
    res.status(201).json({ message: "Reporte de error enviado exitosamente.", reportId });
  });
});

// Create automatic error report (system-detected)
app.post("/api/error-reports/automatic", (req, res) => {
  const { userId, source, errorMessage, stackTrace, url } = req.body;

  if (!source || !errorMessage) {
    return res.status(400).json({ error: "Source y errorMessage son obligatorios." });
  }

  // Build accion and descripcion from automatic error data
  const accion = `Error automático detectado en: ${source}`;
  const descripcion = `${errorMessage}\n\nStack Trace:\n${stackTrace || 'No disponible'}\n\nURL: ${url || 'No disponible'}`;

  const sql = `INSERT INTO error_reports (usuario_id, modulo, accion, descripcion, tipo) VALUES (?, ?, ?, ?, 'automatico')`;

  db.run(sql, [userId || null, source, accion, descripcion], function (err) {
    if (err) {
      console.error("Error creating automatic error report:", err.message);
      return res.status(500).json({ error: "Error al crear el reporte automático." });
    }

    const reportId = this.lastID;

    // Get username if userId provided
    if (userId) {
      db.get(`SELECT nombre_usuario FROM usuarios WHERE id = ?`, [userId], (err, user) => {
        const username = user ? user.nombre_usuario : 'No identificado';
        notifyAutomaticError({ reportId, source, errorMessage, stackTrace, url, username });
      });
    } else {
      notifyAutomaticError({ reportId, source, errorMessage, stackTrace, url, username: 'No identificado' });
    }

    console.log(`[ErrorReport] Automatic error logged: #${reportId}`);
    res.status(201).json({ message: "Error automático registrado.", reportId });
  });
});

// Get all error reports (requires errors:view permission)
app.get("/api/error-reports", requireAuth, requirePermission("errors:view"), (req, res) => {
  const { estado, modulo, tipo } = req.query;

  let sql = `
    SELECT er.*, u.nombre_usuario, u.nombre_completo
    FROM error_reports er
    LEFT JOIN usuarios u ON er.usuario_id = u.id
    WHERE 1=1
  `;
  const params = [];

  if (estado) {
    sql += ` AND er.estado = ?`;
    params.push(estado);
  }

  if (modulo) {
    sql += ` AND er.modulo = ?`;
    params.push(modulo);
  }

  if (tipo) {
    sql += ` AND er.tipo = ?`;
    params.push(tipo);
  }

  sql += ` ORDER BY er.fecha_reporte DESC`;

  db.all(sql, params, (err, rows) => {
    if (err) {
      console.error("Error fetching error reports:", err.message);
      return res.status(500).json({ error: "Error al obtener reportes de errores." });
    }
    res.json(rows);
  });
});

// Update error report status
app.put("/api/error-reports/:id/status", requireAuth, requirePermission("errors:view"), (req, res) => {
  const { id } = req.params;
  const { estado, notas_resolucion } = req.body;

  if (!estado) {
    return res.status(400).json({ error: "El estado es obligatorio." });
  }

  const validStates = ['pendiente', 'en_revision', 'resuelto'];
  if (!validStates.includes(estado)) {
    return res.status(400).json({ error: "Estado inválido." });
  }

  let sql = `UPDATE error_reports SET estado = ?`;
  const params = [estado];

  if (estado === 'resuelto') {
    sql += `, fecha_resuelto = CURRENT_TIMESTAMP`;
  }

  if (notas_resolucion) {
    sql += `, notas_resolucion = ?`;
    params.push(notas_resolucion);
  }

  sql += ` WHERE id = ?`;
  params.push(id);

  db.run(sql, params, function (err) {
    if (err) {
      console.error("Error updating error report:", err.message);
      return res.status(500).json({ error: "Error al actualizar el reporte." });
    }

    if (this.changes === 0) {
      return res.status(404).json({ error: "Reporte no encontrado." });
    }

    res.json({ message: "Estado actualizado exitosamente." });
  });
});

// Get single error report
app.get("/api/error-reports/:id", requireAuth, requirePermission("errors:view"), (req, res) => {
  const { id } = req.params;

  const sql = `
    SELECT er.*, u.nombre_usuario, u.nombre_completo
    FROM error_reports er
    LEFT JOIN usuarios u ON er.usuario_id = u.id
    WHERE er.id = ?
  `;

  db.get(sql, [id], (err, row) => {
    if (err) {
      console.error("Error fetching error report:", err.message);
      return res.status(500).json({ error: "Error al obtener el reporte." });
    }
    if (!row) {
      return res.status(404).json({ error: "Reporte no encontrado." });
    }
    res.json(row);
  });
});

// --- Offers (Ofertas) Endpoints ---

// Get all offers with product info
app.get("/api/offers", requireAuth, requirePermission("offers:read"), (req, res) => {
  const sql = `
    SELECT o.*, p.nombre as producto_nombre, p.precio_venta as precio_original
    FROM ofertas o
    JOIN productos p ON o.producto_id = p.id
    ORDER BY o.fecha_fin DESC
  `;
  db.all(sql, [], (err, rows) => {
    if (err) {
      console.error("Error fetching offers:", err.message);
      return res.status(500).json({ error: "Error al obtener las ofertas." });
    }
    res.json(rows);
  });
});

// Get active offers (current date within range)
app.get("/api/offers/active", requireAuth, requirePermission("offers:read", "products:read"), (req, res) => {
  const sql = `
    SELECT o.*, p.nombre as producto_nombre, p.precio_venta as precio_original
    FROM ofertas o
    JOIN productos p ON o.producto_id = p.id
    WHERE o.activo = 1 
      AND date('now') >= date(o.fecha_inicio) 
      AND date('now') <= date(o.fecha_fin)
    ORDER BY o.fecha_fin DESC
  `;
  db.all(sql, [], (err, rows) => {
    if (err) {
      console.error("Error fetching active offers:", err.message);
      return res.status(500).json({ error: "Error al obtener las ofertas activas." });
    }
    res.json(rows);
  });
});

// Create new offer
app.post("/api/offers", requireAuth, requirePermission("offers:create"), (req, res) => {
  const { producto_id, precio_oferta, fecha_inicio, fecha_fin } = req.body;

  if (!producto_id || !precio_oferta || !fecha_inicio || !fecha_fin) {
    return res.status(400).json({ error: "Todos los campos son obligatorios." });
  }

  // First, get the product price to validate offer price
  db.get(`SELECT precio_venta FROM productos WHERE id = ?`, [producto_id], (prodErr, product) => {
    if (prodErr) {
      console.error("Error fetching product:", prodErr.message);
      return res.status(500).json({ error: "Error al verificar el producto." });
    }

    if (!product) {
      return res.status(404).json({ error: "Producto no encontrado." });
    }

    // Validate offer price is less than original price
    if (parseFloat(precio_oferta) >= product.precio_venta) {
      return res.status(400).json({
        error: `El precio de oferta ($${precio_oferta}) debe ser menor al precio original ($${product.precio_venta.toFixed(2)}).`
      });
    }

    // Check if product already has active offer in overlapping date range
    const checkSql = `
      SELECT id FROM ofertas 
      WHERE producto_id = ? 
        AND activo = 1
        AND (
          (date(?) BETWEEN date(fecha_inicio) AND date(fecha_fin))
          OR (date(?) BETWEEN date(fecha_inicio) AND date(fecha_fin))
          OR (date(fecha_inicio) BETWEEN date(?) AND date(?))
        )
    `;

    db.get(checkSql, [producto_id, fecha_inicio, fecha_fin, fecha_inicio, fecha_fin], (checkErr, existing) => {
      if (checkErr) {
        console.error("Error checking offers:", checkErr.message);
        return res.status(500).json({ error: "Error al verificar ofertas existentes." });
      }

      if (existing) {
        return res.status(400).json({ error: "Este producto ya tiene una oferta activa en ese rango de fechas." });
      }

      const sql = `INSERT INTO ofertas (producto_id, precio_oferta, fecha_inicio, fecha_fin, activo) VALUES (?, ?, ?, ?, 1)`;
      db.run(sql, [producto_id, precio_oferta, fecha_inicio, fecha_fin], function (err) {
        if (err) {
          console.error("Error creating offer:", err.message);
          return res.status(500).json({ error: "Error al crear la oferta." });
        }
        res.status(201).json({ message: "Oferta creada exitosamente.", offerId: this.lastID });
        createAuditLog(req.user.id, "Oferta Creada", { offerId: this.lastID, producto_id, precio_oferta });
      });
    });
  });
});

// Update offer
app.put("/api/offers/:id", requireAuth, requirePermission("offers:update"), (req, res) => {
  const { id } = req.params;
  const { precio_oferta, fecha_inicio, fecha_fin, activo } = req.body;

  // Get offer with product price to validate
  const getOfferSql = `
    SELECT o.producto_id, p.precio_venta 
    FROM ofertas o 
    JOIN productos p ON o.producto_id = p.id 
    WHERE o.id = ?
  `;

  db.get(getOfferSql, [id], (getErr, offerData) => {
    if (getErr) {
      console.error("Error fetching offer:", getErr.message);
      return res.status(500).json({ error: "Error al verificar la oferta." });
    }

    if (!offerData) {
      return res.status(404).json({ error: "Oferta no encontrada." });
    }

    // Validate offer price is less than original price
    if (parseFloat(precio_oferta) >= offerData.precio_venta) {
      return res.status(400).json({
        error: `El precio de oferta ($${precio_oferta}) debe ser menor al precio original ($${offerData.precio_venta.toFixed(2)}).`
      });
    }

    const sql = `UPDATE ofertas SET precio_oferta = ?, fecha_inicio = ?, fecha_fin = ?, activo = ? WHERE id = ?`;
    db.run(sql, [precio_oferta, fecha_inicio, fecha_fin, activo ? 1 : 0, id], function (err) {
      if (err) {
        console.error("Error updating offer:", err.message);
        return res.status(500).json({ error: "Error al actualizar la oferta." });
      }
      res.json({ message: "Oferta actualizada exitosamente." });
      createAuditLog(req.user.id, "Oferta Actualizada", { offerId: id });
    });
  });
});

// Delete offer
app.delete("/api/offers/:id", requireAuth, requirePermission("offers:delete"), (req, res) => {
  const { id } = req.params;

  db.run(`DELETE FROM ofertas WHERE id = ?`, [id], function (err) {
    if (err) {
      console.error("Error deleting offer:", err.message);
      return res.status(500).json({ error: "Error al eliminar la oferta." });
    }
    if (this.changes === 0) {
      return res.status(404).json({ error: "Oferta no encontrada." });
    }
    res.json({ message: "Oferta eliminada exitosamente." });
    createAuditLog(req.user.id, "Oferta Eliminada", { offerId: id });
  });
});

// Get products with their active offers (for sales module and tickets)
app.get("/api/products/with-offers", requireAuth, requirePermission("products:read"), (req, res) => {
  const sql = `
    SELECT 
      p.id, 
      p.nombre as name, 
      p.descripcion as description, 
      p.precio_costo, 
      p.precio_venta, 
      p.barcode, 
      p.categoria, 
      p.image_url,
      p.stock,
      o.precio_oferta,
      o.fecha_inicio,
      o.fecha_fin,
      CASE WHEN o.id IS NOT NULL AND o.activo = 1 
           AND date('now') >= date(o.fecha_inicio) 
           AND date('now') <= date(o.fecha_fin) 
      THEN 1 ELSE 0 END as tiene_oferta
    FROM productos p
    LEFT JOIN ofertas o ON p.id = o.producto_id 
      AND o.activo = 1 
      AND date('now') >= date(o.fecha_inicio) 
      AND date('now') <= date(o.fecha_fin)
    ORDER BY p.id DESC
  `;
  db.all(sql, [], (err, rows) => {
    if (err) {
      console.error("Error fetching products with offers:", err.message);
      return res.status(500).json({ error: "Error al obtener los productos." });
    }
    res.json(rows);
  });
});

// --- Manejo de errores no capturados ---
// Sin estos manejadores, cualquier excepción dentro de un callback mataba el
// proceso del servidor. Electron seguía mostrando la ventana y toda acción
// fallaba con "No se pudo conectar con el servidor", sin explicación.

process.on('uncaughtException', (err) => {
  console.error('[Servidor] Excepción no capturada:', err && err.stack ? err.stack : err);
  // No se sale del proceso: el punto de venta debe seguir atendiendo aunque una
  // petición aislada haya fallado. Los errores fatales de arranque se tratan
  // aparte, en el manejador de `listen`.
});

process.on('unhandledRejection', (motivo) => {
  console.error('[Servidor] Promesa rechazada sin manejar:', motivo && motivo.stack ? motivo.stack : motivo);
});

// Cierra la base de datos ordenadamente cuando Electron termina el proceso.
process.on('SIGTERM', cerrarOrdenadamente);
process.on('SIGINT', cerrarOrdenadamente);

let cerrando = false;
function cerrarOrdenadamente() {
  if (cerrando) return;
  cerrando = true;
  stopAutomaticBackups();
  if (db) {
    db.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  } else {
    process.exit(0);
  }
}

// --- Arranque ---
const servidor = app.listen(port, '127.0.0.1', () => {
  console.log(`Server is running on http://localhost:${port}`);
  // Avisa al proceso principal de Electron de que el backend está listo.
  if (process.send) process.send({ tipo: 'listo', port });
});

servidor.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    // Suele significar que la aplicación ya está abierta. Antes esto mataba el
    // proceso sin mensaje y la ventana quedaba inservible.
    console.error(`[Servidor] El puerto ${port} ya está en uso. ¿La aplicación ya está abierta?`);
    if (process.send) process.send({ tipo: 'puerto-ocupado', port });
  } else {
    console.error('[Servidor] No se pudo iniciar:', err.message);
    if (process.send) process.send({ tipo: 'error-arranque', mensaje: err.message });
  }
  process.exit(1);
});

