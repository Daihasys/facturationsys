/**
 * Sistema de migraciones de esquema.
 *
 * Cada migración tiene un número de versión y se aplica una sola vez por base de
 * datos. La versión aplicada se guarda en `PRAGMA user_version`, de modo que las
 * bases ya instaladas en las máquinas de los clientes se actualizan solas al
 * arrancar el servidor.
 *
 * Reglas para agregar una migración nueva:
 *   - Nunca modificar una migración ya publicada; agregar una nueva al final.
 *   - `version` debe ser consecutiva.
 *   - `up(run, get, all)` recibe helpers que devuelven promesas.
 *   - Todo corre dentro de una transacción con las claves foráneas desactivadas,
 *     y al final se valida con `PRAGMA foreign_key_check`.
 */

const fs = require('fs');
const path = require('path');

// --- Definición de tablas que se recrean en la migración 1 ---
// SQLite no permite cambiar tipos, defaults ni restricciones de una columna
// existente, así que hay que recrear la tabla y copiar los datos.

const TABLA_USUARIOS = `
  CREATE TABLE usuarios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    rol_id INTEGER NOT NULL,
    nombre_completo VARCHAR(100) NOT NULL,
    cedula VARCHAR(11) NOT NULL UNIQUE,
    contrasena TEXT NOT NULL,
    fecha_creacion DATETIME DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion DATETIME DEFAULT CURRENT_TIMESTAMP,
    telefono VARCHAR(11) NOT NULL UNIQUE,
    nombre_usuario VARCHAR(50) NOT NULL UNIQUE,
    FOREIGN KEY (rol_id) REFERENCES roles(id)
  )
`;

const TABLA_PRODUCTOS = `
  CREATE TABLE productos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    nombre VARCHAR(150) NOT NULL,
    descripcion TEXT,
    precio_costo REAL NOT NULL,
    precio_venta REAL NOT NULL,
    categoria VARCHAR(100),
    image_url TEXT,
    fecha_creacion DATETIME DEFAULT CURRENT_TIMESTAMP,
    fecha_actualizacion DATETIME DEFAULT CURRENT_TIMESTAMP,
    barcode VARCHAR(255) UNIQUE
  )
`;

const TABLA_FACTURA_DETALLES = `
  CREATE TABLE factura_detalles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    factura_id INTEGER NOT NULL,
    producto_id INTEGER,
    cantidad INTEGER NOT NULL,
    precio_unitario_usd REAL NOT NULL,
    subtotal_usd REAL NOT NULL,
    nombre_producto TEXT,
    descripcion_producto TEXT,
    categoria_producto TEXT,
    barcode_producto TEXT,
    FOREIGN KEY (factura_id) REFERENCES facturas(id),
    FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE SET NULL
  )
`;

const TABLA_ERROR_REPORTS = `
  CREATE TABLE error_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER,
    modulo VARCHAR(100) NOT NULL,
    accion TEXT NOT NULL,
    descripcion TEXT NOT NULL,
    estado VARCHAR(20) DEFAULT 'pendiente',
    fecha_reporte DATETIME DEFAULT CURRENT_TIMESTAMP,
    fecha_resuelto DATETIME,
    notas_resolucion TEXT,
    tipo VARCHAR(20) DEFAULT 'manual',
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL
  )
`;

const TABLA_BITACORA = `
  CREATE TABLE bitacora_acciones (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER,
    accion VARCHAR(255) NOT NULL,
    detalles TEXT,
    fecha DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL
  )
`;

const INDICES = [
  `CREATE INDEX IF NOT EXISTS idx_detalles_factura ON factura_detalles(factura_id)`,
  `CREATE INDEX IF NOT EXISTS idx_detalles_producto ON factura_detalles(producto_id)`,
  `CREATE INDEX IF NOT EXISTS idx_facturas_usuario ON facturas(usuario_id)`,
  `CREATE INDEX IF NOT EXISTS idx_facturas_fecha ON facturas(fecha_factura)`,
  `CREATE INDEX IF NOT EXISTS idx_facturas_estado ON facturas(estado)`,
  `CREATE INDEX IF NOT EXISTS idx_bitacora_fecha ON bitacora_acciones(fecha)`,
  `CREATE INDEX IF NOT EXISTS idx_bitacora_usuario ON bitacora_acciones(usuario_id)`,
  `CREATE INDEX IF NOT EXISTS idx_productos_categoria ON productos(categoria)`,
  `CREATE INDEX IF NOT EXISTS idx_productos_barcode ON productos(barcode)`,
  `CREATE INDEX IF NOT EXISTS idx_ofertas_producto ON ofertas(producto_id)`,
  `CREATE INDEX IF NOT EXISTS idx_error_reports_fecha ON error_reports(fecha_reporte)`,
  `CREATE INDEX IF NOT EXISTS idx_respuestas_usuario ON respuestas_seguridad_usuario(usuario_id)`,
];

const TABLA_SESIONES = `
  CREATE TABLE IF NOT EXISTS sesiones (
    token_hash TEXT PRIMARY KEY,
    usuario_id INTEGER NOT NULL,
    creada_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expira_en DATETIME NOT NULL,
    ultima_actividad DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE
  )
`;

const TABLA_INTENTOS_LOGIN = `
  CREATE TABLE IF NOT EXISTS intentos_login (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    identificador TEXT NOT NULL,
    accion TEXT NOT NULL DEFAULT 'login',
    exitoso INTEGER NOT NULL DEFAULT 0,
    fecha DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`;

const migraciones = [
  {
    version: 1,
    nombre: 'integridad referencial, tipos y restricciones',
    async up(run, get, all) {
      // ---------------------------------------------------------------
      // 1. Reparar referencias rotas que existen por haber tenido las
      //    claves foráneas desactivadas. Sin esto, activarlas falla.
      // ---------------------------------------------------------------

      // Facturas que apuntan a una tasa de cambio que ya no existe.
      // La tasa real es recuperable: total_ves / total_usd. Se vuelve a crear
      // la fila con su id original, así la factura conserva su tasa histórica.
      const facturasSinTasa = await all(`
        SELECT f.id, f.tasa_id, f.total_usd, f.total_ves, f.fecha_factura
        FROM facturas f
        LEFT JOIN tasas_de_cambio t ON f.tasa_id = t.id
        WHERE t.id IS NULL
      `);

      for (const factura of facturasSinTasa) {
        if (factura.total_usd > 0) {
          const tasa = factura.total_ves / factura.total_usd;
          await run(
            `INSERT INTO tasas_de_cambio (id, tasa, fecha, fecha_hora) VALUES (?, ?, date(?), ?)`,
            [factura.tasa_id, tasa, factura.fecha_factura, factura.fecha_factura]
          );
        } else {
          // Sin importe no hay tasa que derivar: se apunta a la tasa vigente
          // más cercana a la fecha de la factura.
          const cercana = await get(
            `SELECT id FROM tasas_de_cambio
             ORDER BY ABS(julianday(fecha_hora) - julianday(?)) ASC LIMIT 1`,
            [factura.fecha_factura]
          );
          if (cercana) {
            await run(`UPDATE facturas SET tasa_id = ? WHERE id = ?`, [cercana.id, factura.id]);
          }
        }
      }

      // Respuestas de seguridad de usuarios que ya no existen.
      await run(`
        DELETE FROM respuestas_seguridad_usuario
        WHERE usuario_id NOT IN (SELECT id FROM usuarios)
           OR pregunta_id NOT IN (SELECT id FROM preguntas_seguridad)
      `);

      // Permisos asignados a roles o permisos inexistentes.
      await run(`
        DELETE FROM rol_permisos
        WHERE rol_id NOT IN (SELECT id FROM roles)
           OR permission_id NOT IN (SELECT id FROM permissions)
      `);

      // Ofertas de productos borrados.
      await run(`DELETE FROM ofertas WHERE producto_id NOT IN (SELECT id FROM productos)`);

      // Detalles de facturas inexistentes.
      await run(`DELETE FROM factura_detalles WHERE factura_id NOT IN (SELECT id FROM facturas)`);

      // ---------------------------------------------------------------
      // 2. Recrear tablas con los tipos y restricciones correctos.
      // ---------------------------------------------------------------

      // usuarios: UNIQUE en nombre_usuario (faltaba: permitía usuarios duplicados
      // y el login resolvía a uno arbitrario), DEFAULT CURRENT_TIMESTAMP en vez
      // del inválido CURRENT_DATETIME, y contrasena TEXT (el hash bcrypt es de
      // 60 caracteres, estaba declarado VARCHAR(50)).
      await recrearTabla(run, 'usuarios', TABLA_USUARIOS,
        'id, rol_id, nombre_completo, cedula, contrasena, fecha_creacion, fecha_actualizacion, telefono, nombre_usuario');

      // productos: DEFAULT CURRENT_TIMESTAMP.
      await recrearTabla(run, 'productos', TABLA_PRODUCTOS,
        'id, nombre, descripcion, precio_costo, precio_venta, categoria, image_url, fecha_creacion, fecha_actualizacion, barcode');

      // factura_detalles: producto_id pasa a admitir NULL con ON DELETE SET NULL.
      // Antes era NOT NULL, lo que hacía fallar siempre el borrado de un producto
      // que tuviera ventas. Los datos del producto ya viven en las columnas
      // snapshot (nombre_producto, descripcion_producto, ...).
      await recrearTabla(run, 'factura_detalles', TABLA_FACTURA_DETALLES,
        'id, factura_id, producto_id, cantidad, precio_unitario_usd, subtotal_usd, nombre_producto, descripcion_producto, categoria_producto, barcode_producto');

      // error_reports: usuario_id pasa a admitir NULL. Antes era NOT NULL y los
      // errores capturados antes del login (pantalla de login, recuperación de
      // contraseña) fallaban al guardarse.
      await recrearTabla(run, 'error_reports', TABLA_ERROR_REPORTS,
        'id, usuario_id, modulo, accion, descripcion, estado, fecha_reporte, fecha_resuelto, notas_resolucion, tipo');

      // bitacora_acciones: usuario_id admite NULL con ON DELETE SET NULL, para
      // que borrar un usuario conserve su historial en vez de borrarlo.
      await recrearTabla(run, 'bitacora_acciones', TABLA_BITACORA,
        'id, usuario_id, accion, detalles, fecha');

      // ---------------------------------------------------------------
      // 3. Limpiar los valores corruptos que dejó DEFAULT CURRENT_DATETIME.
      //    No es una función de SQLite, así que se guardó la cadena literal
      //    "CURRENT_DATETIME" en todas las filas. La fecha real no es
      //    recuperable; se deja NULL, que al menos es honesto.
      // ---------------------------------------------------------------
      await run(`UPDATE usuarios SET fecha_creacion = NULL WHERE fecha_creacion = 'CURRENT_DATETIME'`);
      await run(`UPDATE usuarios SET fecha_actualizacion = NULL WHERE fecha_actualizacion = 'CURRENT_DATETIME'`);
      await run(`UPDATE productos SET fecha_creacion = NULL WHERE fecha_creacion = 'CURRENT_DATETIME'`);
      await run(`UPDATE productos SET fecha_actualizacion = NULL WHERE fecha_actualizacion = 'CURRENT_DATETIME'`);
      await run(`UPDATE bitacora_acciones SET fecha = CURRENT_TIMESTAMP WHERE fecha = 'CURRENT_DATETIME'`);

      // ---------------------------------------------------------------
      // 4. Índices para las columnas que se usan en joins y filtros.
      //    La base solo tenía uno (idx_tasas_fecha_hora).
      // ---------------------------------------------------------------
      for (const indice of INDICES) {
        await run(indice);
      }
    },
  },

  {
    version: 2,
    nombre: 'sesiones de servidor y control de intentos de acceso',
    async up(run) {
      // Hasta ahora el backend no sabía quién llamaba: los 70 endpoints eran
      // públicos para cualquier proceso de la máquina y el control de permisos
      // vivía solo en React. Estas dos tablas son la base de la autenticación.

      // Sesiones: se guarda el SHA-256 del token, nunca el token en claro, para
      // que una copia de la base no permita suplantar sesiones abiertas.
      await run(TABLA_SESIONES);
      await run(`CREATE INDEX IF NOT EXISTS idx_sesiones_usuario ON sesiones(usuario_id)`);
      await run(`CREATE INDEX IF NOT EXISTS idx_sesiones_expira ON sesiones(expira_en)`);

      // Intentos de acceso: permiten frenar la fuerza bruta contra el login y
      // contra la recuperación por preguntas de seguridad.
      await run(TABLA_INTENTOS_LOGIN);
      await run(`CREATE INDEX IF NOT EXISTS idx_intentos_identificador ON intentos_login(identificador, accion, fecha)`);
    },
  },

  {
    version: 3,
    nombre: 'desglose fiscal, tasa congelada y costo histórico',
    async up(run, get, all) {
      // Hasta ahora el IVA se calculaba en el navegador y solo se guardaba
      // sumado dentro de facturas.total_usd. Las líneas se guardaban sin IVA,
      // así que SUM(factura_detalles.subtotal_usd) y SUM(facturas.total_usd)
      // nunca cuadraban: los paneles de ganancia y de facturación informaban
      // bases distintas. Tampoco existía registro de la base imponible ni del
      // monto de IVA, de modo que la información fiscal no era reconstruible.

      await run(`ALTER TABLE facturas ADD COLUMN base_imponible REAL`);
      await run(`ALTER TABLE facturas ADD COLUMN monto_iva REAL`);
      await run(`ALTER TABLE facturas ADD COLUMN alicuota_iva REAL`);

      // La tasa se congela en la propia factura. Antes solo se guardaba tasa_id
      // y los tickets ni siquiera lo miraban: convertían con la tasa que la API
      // externa devolviera en el momento de imprimir.
      await run(`ALTER TABLE facturas ADD COLUMN tasa_aplicada REAL`);

      // Costo del producto en el momento de la venta. Sin él, editar el costo
      // de un producto recalculaba la ganancia de todas las ventas pasadas.
      await run(`ALTER TABLE factura_detalles ADD COLUMN precio_costo_producto REAL`);

      // Configuración del negocio. La alícuota de IVA era la constante 0.16
      // incrustada en un componente de React.
      await run(`
        CREATE TABLE IF NOT EXISTS configuracion (
          clave TEXT PRIMARY KEY,
          valor TEXT NOT NULL,
          descripcion TEXT,
          actualizado_en DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `);
      await run(
        `INSERT OR IGNORE INTO configuracion (clave, valor, descripcion) VALUES (?, ?, ?)`,
        ['alicuota_iva', '0.16', 'Alícuota de IVA aplicada a las ventas nuevas (0.16 = 16%)']
      );

      // --- Relleno de las facturas ya existentes ---------------------------
      // En los datos actuales la relación es exacta: total_usd es la suma de
      // las líneas multiplicada por 1.16, y total_ves / total_usd coincide con
      // la tasa registrada. Por eso el desglose se reconstruye, no se estima.
      const facturas = await all(`
        SELECT f.id, f.total_usd, f.total_ves, f.tasa_id,
               (SELECT SUM(fd.subtotal_usd) FROM factura_detalles fd WHERE fd.factura_id = f.id) AS base
        FROM facturas f
      `);

      for (const factura of facturas) {
        const base = factura.base;
        const total = factura.total_usd;

        // Tasa: la de la factura si existe; si no, la que se deduce del importe.
        const filaTasa = await get(`SELECT tasa FROM tasas_de_cambio WHERE id = ?`, [factura.tasa_id]);
        let tasaAplicada = filaTasa ? filaTasa.tasa : null;
        if (!tasaAplicada && total > 0) tasaAplicada = factura.total_ves / total;

        if (base === null || base === undefined || total === null) {
          // Factura sin líneas: no hay desglose que reconstruir. Se deja el IVA
          // en cero antes que inventar una cifra.
          await run(
            `UPDATE facturas SET base_imponible = ?, monto_iva = 0, alicuota_iva = 0, tasa_aplicada = ? WHERE id = ?`,
            [total, tasaAplicada, factura.id]
          );
          continue;
        }

        const iva = total - base;
        const alicuota = base > 0 ? iva / base : 0;

        await run(
          `UPDATE facturas SET base_imponible = ?, monto_iva = ?, alicuota_iva = ?, tasa_aplicada = ? WHERE id = ?`,
          [base, iva, alicuota, tasaAplicada, factura.id]
        );
      }

      // Costo histórico: para las ventas ya registradas no existe el dato, así
      // que se usa el costo actual del producto como mejor aproximación. Es
      // aproximado y queda dicho: de aquí en adelante se congela en la venta.
      await run(`
        UPDATE factura_detalles
        SET precio_costo_producto = (
          SELECT p.precio_costo FROM productos p WHERE p.id = factura_detalles.producto_id
        )
        WHERE precio_costo_producto IS NULL AND producto_id IS NOT NULL
      `);
    },
  },

  {
    version: 4,
    nombre: 'control de inventario',
    async up(run, get, all) {
      // El sistema no llevaba existencias: se podia vender indefinidamente un
      // producto agotado y nada lo descontaba.

      // `stock` puede existir ya segun de donde venga la base: las
      // instalaciones que vienen de la rama `inv` la traen.
      const columnas = await all(`PRAGMA table_info(productos)`);
      if (!columnas.some((c) => c.name === 'stock')) {
        await run(`ALTER TABLE productos ADD COLUMN stock INTEGER NOT NULL DEFAULT 0`);
      }

      // Libro de movimientos: cada entrada, salida, venta, anulacion o ajuste
      // deja rastro con el stock antes y despues, para poder auditar un
      // descuadre de inventario en lugar de adivinarlo.
      await run(`
        CREATE TABLE IF NOT EXISTS movimientos_stock (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          producto_id INTEGER NOT NULL,
          tipo TEXT NOT NULL CHECK(tipo IN ('entrada', 'salida', 'ajuste', 'venta', 'anulacion')),
          cantidad INTEGER NOT NULL,
          stock_anterior INTEGER NOT NULL,
          stock_nuevo INTEGER NOT NULL,
          usuario_id INTEGER,
          referencia_tipo TEXT,
          referencia_id INTEGER,
          observacion TEXT,
          fecha DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (producto_id) REFERENCES productos(id) ON DELETE CASCADE,
          FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE SET NULL
        )
      `);

      await run(`CREATE INDEX IF NOT EXISTS idx_movimientos_producto ON movimientos_stock(producto_id)`);
      await run(`CREATE INDEX IF NOT EXISTS idx_movimientos_fecha ON movimientos_stock(fecha)`);
      await run(`CREATE INDEX IF NOT EXISTS idx_movimientos_referencia ON movimientos_stock(referencia_tipo, referencia_id)`);
    },
  },
];

/**
 * Recrea una tabla con una definición nueva, preservando los datos.
 * Sigue el procedimiento documentado por SQLite para cambios de esquema que
 * ALTER TABLE no soporta.
 */
async function recrearTabla(run, nombre, definicionNueva, columnas) {
  const definicionTemporal = definicionNueva.replace(
    new RegExp(`CREATE TABLE ${nombre}\\b`),
    `CREATE TABLE ${nombre}_migracion_tmp`
  );

  await run(definicionTemporal);
  await run(`INSERT INTO ${nombre}_migracion_tmp (${columnas}) SELECT ${columnas} FROM ${nombre}`);
  await run(`DROP TABLE ${nombre}`);
  await run(`ALTER TABLE ${nombre}_migracion_tmp RENAME TO ${nombre}`);
}

/** Envuelve los métodos de sqlite3 en promesas. */
function crearHelpers(db) {
  const run = (sql, params = []) =>
    new Promise((resolve, reject) => {
      db.run(sql, params, function (err) {
        if (err) reject(new Error(`${err.message} :: ${sql.trim().split('\n')[0]}`));
        else resolve(this);
      });
    });

  const get = (sql, params = []) =>
    new Promise((resolve, reject) => {
      db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
    });

  const all = (sql, params = []) =>
    new Promise((resolve, reject) => {
      db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });

  return { run, get, all };
}

/**
 * Crea una copia de seguridad de la base antes de migrar.
 * Si falla, la migración no continúa: es preferible arrancar con el esquema
 * viejo que arriesgar los datos sin respaldo.
 */
async function respaldarAntesDeMigrar(run, backupDir, versionActual) {
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }
  const marca = new Date().toISOString().replace(/[:.]/g, '-').replace('Z', '');
  const destino = path.join(backupDir, `pre-migracion-v${versionActual}-${marca}.db`);
  await run(`VACUUM INTO ?`, [destino]);
  return destino;
}

/**
 * Aplica todas las migraciones pendientes.
 *
 * @param {sqlite3.Database} db      Conexión abierta.
 * @param {string}           backupDir Carpeta donde dejar el respaldo previo.
 * @param {function}         callback (err) => void
 */
function runMigrations(db, backupDir, callback) {
  const { run, get, all } = crearHelpers(db);

  (async () => {
    const fila = await get(`PRAGMA user_version`);
    const versionActual = fila ? fila.user_version : 0;
    const pendientes = migraciones.filter((m) => m.version > versionActual);

    if (pendientes.length === 0) {
      console.log(`[Migraciones] Esquema al día (versión ${versionActual}).`);
      return;
    }

    console.log(`[Migraciones] Versión actual ${versionActual}. Pendientes: ${pendientes.length}.`);

    const respaldo = await respaldarAntesDeMigrar(run, backupDir, versionActual);
    console.log(`[Migraciones] Respaldo previo creado: ${respaldo}`);

    // Las claves foráneas deben estar desactivadas para recrear tablas, y este
    // PRAGMA no puede cambiarse dentro de una transacción.
    await run(`PRAGMA foreign_keys = OFF`);
    // Evita que ALTER TABLE ... RENAME reescriba las referencias de otras tablas.
    await run(`PRAGMA legacy_alter_table = ON`);

    try {
      for (const migracion of pendientes) {
        console.log(`[Migraciones] Aplicando v${migracion.version}: ${migracion.nombre}`);
        await run(`BEGIN`);
        try {
          await migracion.up(run, get, all);

          const violaciones = await all(`PRAGMA foreign_key_check`);
          if (violaciones.length > 0) {
            throw new Error(
              `quedaron ${violaciones.length} referencias rotas: ${JSON.stringify(violaciones.slice(0, 5))}`
            );
          }

          // user_version no acepta parámetros enlazados.
          await run(`PRAGMA user_version = ${migracion.version}`);
          await run(`COMMIT`);
          console.log(`[Migraciones] v${migracion.version} aplicada.`);
        } catch (err) {
          await run(`ROLLBACK`).catch(() => {});
          throw new Error(`migración v${migracion.version} falló: ${err.message}`);
        }
      }
    } finally {
      await run(`PRAGMA legacy_alter_table = OFF`).catch(() => {});
    }
  })()
    .then(() => callback(null))
    .catch((err) => callback(err));
}

module.exports = { runMigrations, versionObjetivo: migraciones[migraciones.length - 1].version };
