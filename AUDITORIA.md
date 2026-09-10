# Auditoría técnica — Catire VRS (facturationsys)

**Fecha:** 2026-09-10
**Alcance:** `server.js` (2428 líneas, 70 endpoints), `main.js`, `preload.js`, `src/` (React, 12k líneas), `utils/` (Telegram, Dropbox), esquema y datos de `database/facturacion.db`.
**Método:** lectura completa del backend y del esquema, revisión dirigida del frontend, y verificación empírica de hipótesis contra una copia de la base de datos real.

Este documento es la línea base para la refactorización. Cada hallazgo indica archivo, línea, evidencia e impacto.

---

## Resumen ejecutivo

El sistema funciona para el flujo feliz, pero descansa sobre tres supuestos que no se cumplen:

1. **El backend confía completamente en el cliente.** No existe autenticación ni autorización en el servidor. Los 70 endpoints son públicos para cualquier proceso de la máquina. El RBAC (39 permisos, 3 roles) vive solo en React y únicamente oculta botones.
2. **Los importes de dinero no cuadran entre sí.** El IVA se calcula en el navegador y se guarda solo en el total de la factura, no en las líneas. Los tickets convierten a bolívares con la tasa del momento de impresión, no con la tasa de la venta.
3. **El esquema no valida nada.** Las claves foráneas están desactivadas, faltan restricciones `UNIQUE` clave y hay valores por defecto inválidos que llevan meses guardando basura.

Además hay **cinco bugs confirmados en producción** que hacen fallar operaciones normales con error 500.

**Conteo:** 7 hallazgos críticos de seguridad · 10 críticos de integridad de datos · 17 altos · 14 medios.

---

## Estado de la remediación

**Fases 0, 1 y 2 completadas el 2026-09-10.** Los hallazgos marcados con ✅ ya están corregidos y verificados. Los marcados con ⏳ siguen abiertos y corresponden a fases posteriores.

### Fase 2 — Integridad del dinero (completada)

El servidor ya no acepta importes del cliente. La pantalla de ventas envía únicamente `{producto_id, cantidad}`; el precio, la oferta vigente, la base imponible, el IVA, el total y la tasa los resuelve el backend contra la base de datos.

- **Precios desde la base (§2.1).** El endpoint de venta busca cada producto, aplica la oferta vigente si la hay, y calcula los importes. Un producto inexistente ahora rechaza la venta con un mensaje claro; antes el `INSERT ... SELECT` insertaba cero filas sin error y la línea desaparecía de la factura mientras su importe seguía contando en el total.
- **Desglose fiscal (§2.2).** `facturas` guarda `base_imponible`, `monto_iva`, `alicuota_iva` y `tasa_aplicada`. La alícuota vive en una tabla `configuracion`, no en una constante `0.16` dentro de un componente de React. El desglose vuelve a mostrarse en la pantalla de ventas y en el ticket: estaba comentado («cliente no requiere IVA») mientras el 16% se cobraba igual, así que el cliente pagaba un impuesto que no veía en ninguna parte.
- **Tasa congelada (§2.3).** El ticket imprime con la tasa registrada en la factura. Se eliminó la consulta a la API del dólar en el momento de imprimir y el respaldo codificado de `35.0`, que con la tasa real en varios cientos sacaba tickets con importes siete veces menores.
- **Ventas atribuidas al cajero real (§2.4).** `userId` sale de la sesión. Se eliminó el `userId: 1` codificado en el módulo de ventas.
- **Sin tasa no se factura (§2.6).** La venta responde 409 en lugar de caer en silencio a una tasa de 1.0. Como contrapartida obligada, se añadió carga manual de tasa (`origen: 'manual'`), sin la cual un local sin internet no podría vender.
- **Transacción real (§2.8).** `BEGIN IMMEDIATE`, inserciones secuenciales con promesas y `ROLLBACK` en cualquier fallo, en lugar de un `forEach` de callbacks con un contador de pendientes.
- **Costo congelado (§2.10).** `factura_detalles.precio_costo_producto` guarda el costo del momento de la venta. La ganancia del día se calcula contra ese costo y sobre la base imponible, no sobre el total con IVA.

**Migración v3 sobre los datos reales.** El desglose de las 6 facturas existentes se reconstruyó, no se estimó: en todas ellas `total_usd / SUM(subtotal_usd)` daba exactamente 1.16 y `total_ves / total_usd` coincidía con la tasa registrada, así que la base, el IVA y la tasa se derivan sin ambigüedad. El costo histórico de las 11 líneas se rellenó con el costo actual del producto, que es una aproximación y queda dicho como tal: solo las ventas nuevas lo llevan congelado de verdad.

El descuadre que abría esta auditoría queda cerrado y explicado:

| | Antes | Ahora |
|---|---|---|
| `SUM(facturas.total_usd)` | 426.88 | 426.88 (total con IVA) |
| `SUM(facturas.base_imponible)` | no existía | 368.00 |
| `SUM(factura_detalles.subtotal_usd)` | 368.00 | 368.00 |
| Diferencia sin explicar | 58.88 (16%) | 0 — es el IVA, y está registrado |

**Verificación ejecutada:** una venta enviando precio y total falsos al modo antiguo se rechaza. Una venta legítima de 2 unidades de un producto de $15 devuelve base 30.00, IVA 4.80, total 34.80 y `total_ves` 28 805.25 con la tasa vigente de 827.7371. Con una oferta activa de $9 sobre ese mismo producto de $15, el servidor cobra $18 de base sin que el cliente haya enviado precio alguno. Producto inexistente y cantidades negativas se rechazan con mensaje propio. Borrando todas las tasas, la venta responde `SIN_TASA_DE_CAMBIO`; tras cargar una tasa manual de 300.5, factura correctamente a esa tasa. Las facturas de prueba quedaron atribuidas al usuario de prueba, no al administrador, con `base + IVA − total = 0` y el costo congelado en cada línea. Todos los datos de prueba se eliminaron y las 16 tasas se restauraron: la base quedó con sus 6 facturas, 11 líneas, 2 usuarios, 16 tasas y 0 violaciones de integridad.

### Fase 1 — Autenticación y autorización (completada)

El backend ya sabe quién llama. **60 de los 65 endpoints exigen sesión**; los 5 públicos restantes son el camino de entrada (login, recuperación de contraseña, lista de preguntas de seguridad y el registro de errores automáticos, que debe funcionar también en la pantalla de login).

- **Modelo de sesión:** tokens opacos de 256 bits guardados en la tabla `sesiones`, de la que se almacena el SHA-256 y nunca el token en claro. Se descartó JWT a propósito: necesitaría un secreto de firma, y el único sitio donde podría vivir es el `.env` que se empaqueta junto al ejecutable del cliente (§1.4) — cualquiera podría firmarse un token de administrador. Un token aleatorio en base no necesita secreto y además se puede revocar.
- **Permisos por endpoint:** cada ruta declara el permiso que exige, tomado de los 39 ya definidos en la base. Los permisos se releen en cada petición, así que un cambio de rol surte efecto de inmediato sin obligar a cerrar sesión.
- **Cuenta propia:** las rutas `/api/users/:userId/...` usan `requireSelfOrPermission`, de modo que cada quien gestiona lo suyo sin ser administrador, pero no puede tocar cuentas ajenas.
- **Fuerza bruta:** 5 intentos fallidos por usuario en 15 minutos bloquean el acceso, tanto en el login como en la recuperación por preguntas de seguridad. El bloqueo es por usuario, no global: un vendedor bloqueado no deja fuera al resto.
- **Revocación real:** cerrar sesión invalida el token en el servidor. Cambiar o recuperar la contraseña cierra las demás sesiones del usuario. Borrar un usuario elimina sus sesiones por cascada.
- **Frontend:** el token se guarda aparte del perfil y viaja en `x-auth-token`. Para no tocar las ~75 llamadas a `fetch` una por una, `src/utils/api.js` envuelve `window.fetch` una sola vez e inyecta el token solo en las peticiones al backend; las llamadas a las APIs externas del dólar quedan intactas. Una respuesta 401 devuelve la aplicación al login con un aviso, en vez de dejar pantallas rotas. Es una medida puente declarada: la limpieza definitiva sigue siendo el cliente HTTP centralizado (§6.1).
- **Rutas de la interfaz:** además de exigir sesión, ahora comprueban el permiso de la pantalla. Antes un vendedor podía escribir `#/users` a mano y entrar.

**Verificación ejecutada** (no leída): sin token, `/api/products`, `/api/users`, `/api/audit-log` y `DELETE /api/users/1` responden 401 — incluida la cabecera literal `x-auth-token: undefined` que enviaba el frontend viejo. Con un vendedor real: pasa en productos, categorías, ventas y tasa del dólar; recibe 403 en usuarios, bitácora, reportes, restauración de backups y borrado de productos. Seis intentos fallidos devuelven 429 y la contraseña correcta sigue bloqueada durante la ventana, mientras otro usuario entra sin problema. Tras cerrar sesión, el token reutilizado da `SESION_INVALIDA`. Un vendedor accede a `/api/users/7/permissions` y a `/api/sales/daily/7` (lo suyo) pero recibe 403 en los mismos con el id 1. Los usuarios de prueba se eliminaron después; la base quedó con sus 2 usuarios originales, 0 sesiones y 0 violaciones de integridad.

**La bitácora ya dice la verdad:** los 18 `createAuditLog` pasaron de `null` a `req.user.id`. Verificado creando una categoría con un usuario de prueba y comprobando que el historial la atribuye a ese usuario, no al administrador.

### Fase 0 (completada)

Lo que se hizo:

- Se creó un sistema de migraciones versionado (`database/migrations.js`, control por `PRAGMA user_version`) que se aplica solo al arrancar el servidor, también sobre las bases ya instaladas en las máquinas de los clientes. Antes de migrar hace un respaldo automático, corre dentro de una transacción y valida el resultado con `PRAGMA foreign_key_check`; si algo falla, revierte.
- La migración v1 se aplicó a `database/facturacion.db` sin pérdida de datos: 2 usuarios, 5 productos, 6 facturas, 11 líneas de detalle, 175 entradas de bitácora y 4 reportes de error intactos. Las dos tasas de cambio perdidas se recuperaron a partir de `total_ves / total_usd` (251.89, 2025-12-03) y las facturas conservan su tasa histórica. Cero violaciones de integridad referencial.
- Verificación posterior: se comprobó que ahora se rechaza un usuario duplicado, se rechaza una factura con claves foráneas inexistentes, se acepta un reporte de error sin usuario, se puede borrar un producto con ventas conservando el historial vía snapshot, y las fechas nuevas se guardan como fecha real.

Nota sobre la bitácora: en esta fase los 18 `createAuditLog(1, ...)` pasaron a `null` («Sistema» en la vista), como paso intermedio para dejar de atribuir falsamente al administrador acciones ajenas. La Fase 1 los cambió a `req.user.id`, que es la solución definitiva.

---

### Lo que sigue abierto tras las Fases 0, 1 y 2

**37 de 48 hallazgos cerrados. Quedan 11**, ninguno de ellos crítico:

| Hallazgo | Fase |
|---|---|
| §1.4 Secretos en texto plano junto al ejecutable | 4 |
| §1.7 Reportes automáticos sin límite de frecuencia | 4 |
| §2.9 Sin control de inventario | 3 |
| §3.6 `productos.categoria` es texto libre, no clave foránea | 3 |
| §4.5 Agrupación mensual sin año en los reportes | 3 |
| §4.7 Asignación de permisos con errores silenciados | 3 |
| §5.6 Dropbox: token sin renovación y funciones muertas | 4 |
| §6.1 URL del backend repetida 75 veces | 4 |
| §6.3 `alert()` como mecanismo de error | 4 |
| §6.5 La tasa se escribe en cada montaje del componente | 4 |
| §7.2 El README describe funcionalidad que no existe | 4 |

El más importante de los que quedan es **§1.4**: mientras el `.env` se empaquete junto al ejecutable, cada cliente recibe el token de la cuenta Dropbox donde se guardan los respaldos de todos los clientes. Es el único hallazgo restante que no se puede resolver solo con código local: requiere decidir dónde vive ese secreto.

---

## 1. Seguridad — Crítico

### 1.1 No existe autenticación ni autorización en el backend ✅

`server.js:28-29` — el único middleware registrado es `cors()` y `express.json()`. Ningún endpoint verifica quién llama.

```js
app.use(cors());
app.use(express.json({ limit: '10mb' }));
```

Consecuencia práctica: cualquier proceso que corra en la máquina del cliente puede ejecutar, sin credenciales:

```
curl -X DELETE http://localhost:4000/api/users/1
curl -X POST  http://localhost:4000/api/sales -d '{"userId":1,"cart":[...],"total":0.01}'
curl http://localhost:4000/api/audit-log
```

El control de acceso está exclusivamente en el cliente (`hasPermission()` en `src/context/AuthContext.js:82`), y en `src/App.js:24-32` las rutas solo comprueban `isAuthenticated`, no permisos. Un vendedor puede navegar manualmente a `#/users`, `#/roles` o `#/backups` y operar allí.

**Impacto:** el RBAC completo es decorativo. La bitácora de acciones no puede considerarse evidencia.

### 1.2 CORS completamente abierto ✅

`server.js:28` — `app.use(cors())` sin opciones permite cualquier origen. Combinado con 1.1, cualquier página web abierta en el navegador del usuario puede leer y escribir en la base de datos del negocio mientras la aplicación esté corriendo.

**Corrección:** restringir a `origin: false` (la app usa `file://`, no necesita CORS) o eliminar el middleware.

### 1.3 Path traversal en la restauración de backups ✅

`server.js:1397-1418`:

```js
app.post("/api/backups/restore", (req, res) => {
  const { filename } = req.body;
  const backupFilePath = path.join(backupDir, filename);   // línea 1399 — sin sanitizar
  ...
  fs.copyFile(backupFilePath, dbPath, ...)
```

`filename` llega del cliente sin validación. Un valor como `../../../../Users/x/algo.db` copia un archivo arbitrario del disco **encima de la base de datos de producción**. No hay verificación de que el archivo sea una base SQLite válida, ni copia de seguridad previa de la base actual.

**Corrección:** validar con lista blanca (`^backup-[\w.\-]+\.db$`), resolver la ruta y comprobar que quede dentro de `backupDir`, verificar la cabecera SQLite del archivo, y crear un backup automático antes de sobrescribir.

### 1.4 Secretos en texto plano junto al ejecutable ⏳

`package.json` → `build.extraResources` copia `.env` a la carpeta `resources` del instalador. Ese archivo contiene `DROPBOX_ACCESS_TOKEN` y `TELEGRAM_BOT_TOKEN`.

**Impacto:** cada cliente que instale el sistema recibe el token de la cuenta Dropbox donde se guardan los backups de **todos** los clientes, y el token del bot de Telegram del desarrollador. Cualquiera puede leer, borrar o sustituir los respaldos ajenos y suplantar el bot.

**Corrección:** el token de Dropbox no puede vivir en el cliente. Los respaldos en la nube deben pasar por un servicio propio que autentique al cliente, o usar por instalación una cuenta/carpeta aislada con token de alcance mínimo. El bot de Telegram debe moverse al servidor del desarrollador.

*Nota:* actualmente no existe `.env` en el repositorio ni en el historial de git (verificado). El riesgo aparece al empaquetar. Como efecto secundario, `npm run dist` **falla hoy** porque `extraResources` apunta a un archivo inexistente.

### 1.5 Login sin limitación de intentos ✅

`server.js:419-470` — no hay rate limiting, ni bloqueo por intentos fallidos, ni retardo progresivo. Tampoco lo hay en `/api/auth/recover-password` (`server.js:509`), que permite adivinar respuestas de seguridad de forma ilimitada y **cambiar la contraseña sin conocer la anterior**.

El único freno es el coste de bcrypt (`saltRounds = 10`).

### 1.6 Inyección de HTML en las notificaciones de Telegram ✅

`utils/telegram.js:23-31` envía con `parse_mode: 'HTML'`. Los campos `descripcion`, `accion` y `errorMessage` provienen del usuario y se interpolan sin escapar (`utils/telegram.js:52-68` y `74-99`).

Un usuario que escriba `<b>` o `<script>` en un reporte de error rompe el mensaje (Telegram devuelve 400 y la notificación se pierde silenciosamente) o inyecta formato arbitrario.

**Corrección:** escapar `& < >` antes de interpolar, o usar `parse_mode: 'MarkdownV2'` con escape, o texto plano.

### 1.7 Endpoint de reportes automáticos abierto y sin límite ⏳ (parcial)

`server.js:2090` — `POST /api/error-reports/automatic` no requiere autenticación y dispara un mensaje de Telegram por cada llamada. Cualquier proceso local puede inundar el Telegram del desarrollador y llenar la tabla `error_reports`.

---

## 2. Integridad de datos y dinero — Crítico

### 2.1 Los precios y el total los decide el cliente ✅

`server.js:821-830` — el endpoint de venta acepta `cart` y `total` del cliente y los guarda tal cual. Nunca consulta `productos.precio_venta` ni la oferta vigente para validar.

```js
const { userId, cart, total } = req.body;
...
const subtotal = item.price * item.quantity;   // item.price viene del navegador
```

**Impacto:** cualquiera puede registrar una venta de un televisor a $0.01. Y como la venta se registra igual, el reporte de ganancias también miente.

**Corrección:** el servidor debe recibir solo `[{producto_id, cantidad}]`, resolver el precio efectivo (oferta activa o `precio_venta`) desde la base de datos, y calcular el total él mismo.

### 2.2 El IVA se calcula en el cliente y no se desglosa — los totales no cuadran ✅

`src/components/pages/Sales.jsx:191-193`:

```js
const subtotal = cart.reduce((acc, item) => acc + item.price * item.quantity, 0);
const tax = subtotal * 0.16;
const total = subtotal + tax;      // esto es lo que se envía como "total"
```

El servidor guarda ese `total` (con IVA) en `facturas.total_usd`, pero guarda las líneas **sin IVA** en `factura_detalles.subtotal_usd`.

**Evidencia sobre los datos reales:**

| Origen | Suma |
|---|---|
| `SUM(facturas.total_usd)` | 426.88 |
| `SUM(factura_detalles.subtotal_usd)` | 368.00 |

368.00 × 1.16 = 426.88 exacto. Los dos números no coinciden por construcción, y los reportes usan fuentes distintas:

- `/api/dashboard/monthly-total` (`server.js:1218`) y `/api/reports/sales` (`server.js:1239`) usan `facturas.total_usd` → **con** IVA.
- `/api/dashboard/daily-profit` (`server.js:1193`) usa `SUM(fd.subtotal_usd)` → **sin** IVA.

El panel de ganancias y el de facturación reportan bases distintas. No hay columna que registre la base imponible ni el monto de IVA, por lo que la información fiscal no es reconstruible.

**Corrección:** almacenar en `facturas` las columnas `base_imponible`, `monto_iva`, `alicuota_iva` y `total_usd`, calculadas en el servidor. La alícuota debe ser configurable, no una constante `0.16` en un componente React.

### 2.3 El ticket imprime con la tasa del momento de impresión, no la de la venta ✅

`src/utils/printThermalTicket.js:11-36` — al imprimir, el ticket consulta la API externa del dólar en vivo y convierte con esa tasa. La factura tiene su propia tasa guardada (`facturas.tasa_id`, `facturas.total_ves`) y **se ignora por completo**.

```js
let bolivarConversionRate = 35.0;   // línea 11 — respaldo codificado
```

Dos consecuencias:

- **Reimprimir un ticket de hace un mes imprime bolívares de hoy.** Con la volatilidad del tipo de cambio, el duplicado nunca coincide con el original.
- **Si no hay internet, se usa 35.0.** La tasa real en los datos actuales ronda 250. Un ticket impreso sin conexión sale con importes ~7 veces menores.

Además, el ticket es internamente inconsistente: las líneas imprimen `subtotal_usd × tasa` (línea 70, sin IVA) y el total imprime `total_usd × tasa` (línea 315, con IVA). **Las líneas del ticket no suman el total del ticket**, y la diferencia del 16% no aparece etiquetada en ninguna parte.

**Corrección:** guardar la tasa en la factura y usarla siempre al imprimir. La API externa solo debe alimentar ventas nuevas.

### 2.4 Toda venta se atribuye al usuario 1 ✅

`src/components/pages/Sales.jsx:136`:

```js
userId: 1, // Hardcoded user ID for now
```

**Impacto:** `/api/sales/daily/:userId`, `/api/sales/weekly/:userId` y `/api/dashboard/sales-by-user` son inútiles: todas las ventas pertenecen al administrador. Cualquier esquema de comisiones o control por cajero es imposible con los datos actuales.

### 2.5 La bitácora registra al usuario 1 en 18 operaciones

`server.js` líneas 587, 600, 642, 665, 691, 704, 752, 933, 1475, 1547, 1617, 1639, 1663, 1676, 1688, 2324, 2367, 2385 — todas llaman `createAuditLog(1, ...)` con el ID fijo.

Se registra correctamente el usuario solo en: login, cambio de contraseña, actualización de preguntas de seguridad y reporte manual de error.

Agravante: `AuthContext.logout()` (`src/context/AuthContext.js:64`) comprueba `user.id`, pero el login devuelve el campo `userId` (`server.js:445`). La condición nunca se cumple, así que **los cierres de sesión tampoco se registran**.

**Impacto:** la bitácora, que es la función de control interno del sistema, atribuye casi todo al administrador. No sirve como evidencia.

### 2.6 Sin tasa de cambio en la base, el servidor factura a 1:1 en silencio ✅

`server.js:838-848`:

```js
let tasa_id = 1;
let tasa = 1.0;
if (tasaRow) { tasa_id = tasaRow.id; tasa = tasaRow.tasa; }
```

Si la tabla `tasas_de_cambio` está vacía —base recién instalada, o restaurada desde un backup sin tasas— la venta se registra con `total_ves = total_usd`. No hay error, ni advertencia, ni bloqueo. El `tasa_id = 1` apuntará además a una fila inexistente.

**Corrección:** rechazar la venta con 409 si no hay tasa vigente, y ofrecer carga manual de tasa.

### 2.7 Se aceptan tasas de cambio negativas ✅

`server.js:1838` — `if (!rate || isNaN(rate))`. Con `rate = -250`, `!rate` es `false` e `isNaN(-250)` es `false`: pasa la validación. No hay cota superior tampoco.

### 2.8 La transacción de venta no es atómica en la práctica ✅

`server.js:855-918` — se abre `BEGIN TRANSACTION` y luego se lanza un `forEach` de inserciones asíncronas contando con un `processedItems` manual. Problemas:

- `db.serialize()` no cubre callbacks anidados; la serialización real no está garantizada.
- La sentencia es `INSERT ... SELECT ... FROM productos WHERE id = ?`. Si `item.id` no existe, **inserta 0 filas y no devuelve error**. La línea desaparece de la factura en silencio, pero el total ya incluye su importe.
- `BEGIN TRANSACTION` es global a la conexión y la conexión es única y compartida. Dos ventas concurrentes se pisan; un `ROLLBACK` puede deshacer trabajo de otra petición.

### 2.9 No existe control de inventario ⏳

La tabla `productos` no tiene columna de stock. Ninguna venta descuenta nada. El comentario en `src/components/pages/Sales.jsx:161` lo reconoce:

```js
// Optionally, refresh products to update stock, once that's implemented
```

El README anuncia «Gestión centralizada de inventario con alertas de stock» y «múltiples métodos de pago». Ninguna de las dos existe.

### 2.10 El costo histórico no se congela: la ganancia pasada cambia sola ✅

`server.js:1193-1216` — el cálculo de ganancia hace `JOIN productos p` y usa `p.precio_costo`, el costo **actual**.

`factura_detalles` guarda snapshots de nombre, descripción, categoría y barcode, pero **no de `precio_costo`**. Al actualizar el costo de un producto, la ganancia reportada de todas las ventas anteriores se recalcula con el costo nuevo.

**Corrección:** añadir `precio_costo_producto` al snapshot de `factura_detalles`.

---

## 3. Esquema y base de datos — Alto

Todos los puntos de esta sección fueron **verificados empíricamente** sobre una copia de `database/facturacion.db`.

### 3.1 Claves foráneas desactivadas ✅

```
PRAGMA foreign_keys → 0
```

SQLite no las aplica salvo que se activen por conexión, y `connectToDatabase()` (`server.js:86-97`) no lo hace. Consecuencias:

- Todos los `ON DELETE CASCADE` del esquema (`ofertas`, `respuestas_seguridad_usuario`, `rol_permisos`) son inertes.
- Se pueden insertar referencias a filas inexistentes. Comprobado: `INSERT INTO facturas (usuario_id, tasa_id, ...) VALUES (999, 999, ...)` se acepta.
- **Ya hay corrupción real:** 2 de 7 facturas tienen `tasa_id` que no existe en `tasas_de_cambio`.

**Corrección:** `db.run("PRAGMA foreign_keys = ON")` en cada conexión, más una migración que limpie las referencias rotas existentes.

### 3.2 Borrar un producto con ventas siempre falla con error 500 ✅

`factura_detalles.producto_id` está declarado `INT NOT NULL`, pero `server.js:618` ejecuta:

```js
db.run(`UPDATE factura_detalles SET producto_id = NULL WHERE producto_id = ?`, [id], ...)
```

Verificado:

```
SQLITE_CONSTRAINT: NOT NULL constraint failed: factura_detalles.producto_id
```

El usuario recibe «Error al actualizar historial de ventas.» El camino alterno (producto sin ventas) sí funciona, por lo que el bug solo aparece con productos que ya se vendieron — justo los que importan.

**Corrección:** permitir `NULL` en `producto_id` (requiere recrear la tabla en SQLite) y confiar en los snapshots ya existentes.

### 3.3 Los reportes de error automáticos sin usuario siempre fallan ✅

`error_reports.usuario_id` es `INT NOT NULL`, pero `server.js:2103` inserta `userId || null` para errores de usuarios no identificados. Verificado:

```
SQLITE_CONSTRAINT: NOT NULL constraint failed: error_reports.usuario_id
```

**Impacto:** todo error capturado por el `ErrorBoundary` antes del login —es decir, los errores de la pantalla de login y de recuperación de contraseña— se pierde sin registro ni notificación.

### 3.4 `nombre_usuario` no tiene restricción UNIQUE ✅

El esquema de `usuarios` declara `UNIQUE` en `cedula` y `telefono`, pero **no** en `nombre_usuario`. Verificado: insertar un segundo usuario `admin` se acepta.

Agravante: `server.js:1554` maneja el error `"UNIQUE constraint failed: usuarios.nombre_usuario"`, que nunca puede producirse. La validación aparenta existir.

**Impacto:** con dos usuarios del mismo nombre, `db.get` en el login (`server.js:430`) devuelve uno arbitrario. El usuario puede entrar con la contraseña equivocada… o quedar fuera de su propia cuenta.

### 3.5 `CURRENT_DATETIME` no existe en SQLite — se guarda la cadena literal ✅

`productos.fecha_creacion`, `productos.fecha_actualizacion`, `usuarios.fecha_creacion`, `usuarios.fecha_actualizacion` y `bitacora_acciones.fecha` usan `DEFAULT CURRENT_DATETIME`. La función correcta es `CURRENT_TIMESTAMP`.

SQLite no rechaza la definición; simplemente guarda el texto. Verificado sobre los datos reales:

```json
{"id":1,"nombre_usuario":"admin","fecha_creacion":"CURRENT_DATETIME"}
{"id":11,"nombre":"ZZTEST","fecha_creacion":"CURRENT_DATETIME"}
```

**Impacto:** no existe fecha de alta de ningún producto ni de ningún usuario, y el dato está corrupto en el 100% de las filas históricas. `bitacora_acciones` se salva porque el servidor siempre envía la fecha explícitamente (`server.js:100-108`).

### 3.6 `productos.categoria` es texto libre, no una clave foránea ⏳

Es `VARCHAR(100)` con el nombre de la categoría copiado. Por eso `DELETE /api/categories/:id` (`server.js:708`) tiene que buscar productos comparando por nombre.

**Impacto:** renombrar una categoría deja huérfanos todos sus productos, sin aviso. Debe ser `id_categoria INTEGER REFERENCES categorias(id_categoria)`.

### 3.7 Falta de índices ✅

El único índice de la base es `idx_tasas_fecha_hora`. No hay índices en:

- `factura_detalles.factura_id`, `factura_detalles.producto_id` — usados en cada ticket y cada reporte.
- `facturas.usuario_id`, `facturas.fecha_factura` — usados en todos los paneles y reportes por fecha.
- `bitacora_acciones.fecha`, `bitacora_acciones.usuario_id`.
- `productos.categoria`, `ofertas.producto_id`.

Con 174 filas de bitácora no se nota; con un año de operación real sí.

### 3.8 Tipo declarado incorrecto en la contraseña ✅

`usuarios.contrasena VARCHAR(50)`. Los hashes bcrypt son de 60 caracteres (verificado en la base). SQLite ignora la longitud, así que funciona por accidente, pero cualquier migración a otro motor truncaría todas las contraseñas.

---

## 4. Endpoints rotos o inalcanzables — Alto

### 4.1 `/api/users/:userId/permissions` siempre devuelve 500 ✅

`server.js:1757-1777` consulta una tabla `permisos` y una columna `p.nombre` que **no existen**. La tabla real es `permissions` y la columna `name`.

Agravante doble: `AuthContext.refreshPermissions()` (`src/context/AuthContext.js:25`) comprueba `user.id`, pero el login devuelve `userId`. La función retorna en la primera línea y nunca llega a llamar al endpoint roto.

**Impacto:** los permisos solo se cargan al iniciar sesión. Cambiar los permisos de un rol no surte efecto hasta que el usuario cierra sesión y vuelve a entrar — y el mecanismo previsto para refrescarlos está roto por partida doble.

### 4.2 Ruta `/api/sales/:id/ticket` declarada dos veces ✅

Definida en `server.js:775` y de nuevo en `server.js:938`. Express usa la primera.

La **primera** hace `JOIN productos p ON fd.producto_id = p.id` (INNER JOIN).
La **segunda** —la buena, con `COALESCE(fd.nombre_producto, p.nombre)` y `LEFT JOIN`, escrita precisamente para soportar productos borrados— es código muerto.

**Impacto:** si un producto se elimina, el ticket de las ventas que lo incluían sale sin esas líneas, pese a que los datos del snapshot están guardados en la base.

### 4.3 Ruta de preguntas de seguridad ensombrecida ✅

`GET /api/users/:username/security-questions` (`server.js:492`) y `GET /api/users/:userId/security-questions` (`server.js:1957`) tienen el mismo patrón de ruta. Express solo puede llegar a la primera; la segunda es inalcanzable.

Funcionan por casualidad porque ambas devuelven `{id, pregunta}`, pero la primera busca por nombre de usuario y la segunda por ID. Cualquier llamada con un ID numérico devuelve una lista vacía.

### 4.4 Consultas que excluyen productos eliminados ✅

- `/api/dashboard/best-sellers` (`server.js:1124`) — `JOIN productos` interno: los productos borrados desaparecen del ranking histórico.
- `/api/dashboard/daily-profit` (`server.js:1193`) — igual: las ventas de productos borrados no cuentan para la ganancia del día.
- `/api/sales/:id` (`server.js:807`) — igual: el detalle de venta pierde líneas.

Todas deberían usar `LEFT JOIN` + `COALESCE` sobre los snapshots, como ya hace el endpoint muerto de 4.2.

### 4.5 Agrupación mensual sin año ⏳

`server.js:1095-1120` — `/api/dashboard/monthly-sales` agrupa por `strftime('%m', ...)` sin incluir el año. Las ventas de marzo de 2025 y marzo de 2026 se suman en la misma barra. Lo mismo en `/api/reports/sales/chart/mensual` (`server.js:1300`).

`/api/reports/sales/chart/semanal` (`server.js:1288`) agrupa por semana del año y ordena por `fecha_factura`, una columna que no está en el `GROUP BY`: el orden es indefinido.

### 4.6 Eliminaciones sin validación ✅

- `DELETE /api/users/:id` (`server.js:1631`) — no comprueba `this.changes`, así que devuelve «eliminado exitosamente» aunque el usuario no exista. No impide borrar el último administrador. Deja huérfanas las filas de `bitacora_acciones` y, como `/api/audit-log` (`server.js:1779`) hace `JOIN usuarios` interno, **borrar un usuario borra su historial de la bitácora de la vista**.
- `DELETE /api/roles/:id` (`server.js:1680`) — no comprueba si hay usuarios con ese rol. Los deja con un `rol_id` colgante y, como `/api/users` hace `JOIN roles` interno, **esos usuarios desaparecen de la lista de usuarios**.

### 4.7 Asignación de permisos con errores silenciados ⏳

`server.js:1721-1755` — dentro de la transacción, `stmt.run(id, permId)` se llama sin callback de error para cada permiso. Si una inserción falla, se ignora y la transacción hace `COMMIT` igual. `db.run("COMMIT")` tampoco tiene callback. El rol puede quedar con permisos parciales y la respuesta dice «actualizados exitosamente».

---

## 5. Robustez del proceso y empaquetado — Alto

### 5.1 El backend puede morir y la aplicación no se entera ✅

`server.js` no registra manejadores de `uncaughtException` ni `unhandledRejection`. Cualquier excepción no capturada en un callback mata el proceso.

`main.js:35-37` solo escribe el código de salida en la consola:

```js
serverProcess.on("exit", (code) => {
  console.log(`Server process exited with code ${code}`);
});
```

No hay reinicio ni aviso al usuario. La ventana queda abierta y toda acción falla con «No se pudo conectar con el servidor».

### 5.2 Segunda instancia = aplicación inservible ✅

El puerto 4000 está fijo (`server.js:25`) y no se usa `app.requestSingleInstanceLock()`. Al abrir la app dos veces, el segundo `app.listen` lanza `EADDRINUSE`, que no está capturado, el servidor muere al instante y la segunda ventana queda muerta sin explicación.

**Corrección:** bloqueo de instancia única en `main.js`, y captura del error de `listen` con mensaje claro.

### 5.3 DevTools abiertas en producción ✅

`main.js:18` — `win.webContents.openDevTools()` sin condicionar al entorno. El cliente final ve el panel de depuración al abrir el programa.

### 5.4 El build de producción es un build de desarrollo ✅

`webpack.config.js:5` — `mode: 'development'`, y `npm run dist` ejecuta `npm run build` (que es solo `webpack`) antes de `electron-builder`. Se distribuye el bundle sin minificar, con las advertencias de desarrollo de React y sin `NODE_ENV=production`.

### 5.5 Restauración de backup sin recuperación del estado ✅

`server.js:1397-1418` — tras restaurar, el frontend (`src/components/pages/Backup.jsx:70`) solo muestra un modal de éxito. No recarga la aplicación, así que la interfaz sigue mostrando datos de la base anterior. Los intervalos de backup automático tampoco se reinician.

### 5.6 Dropbox: token sin renovación y funciones muertas ⏳

`utils/dropbox.js:10` lee `DROPBOX_ACCESS_TOKEN` una sola vez, al cargar el módulo. Los tokens de acceso modernos de Dropbox caducan a las 4 horas; no hay flujo de *refresh token*. Cuando caduque, los respaldos en la nube dejarán de subir y el único rastro será un `console.warn` (`server.js:236`).

`getDropboxStatus` y `listDropboxBackups` se importan en `server.js:21` pero nunca se usan: no existe ningún endpoint que informe del estado de la nube.

---

## 6. Frontend — Medio

### 6.1 URL del backend repetida 75 veces ⏳

`http://localhost:4000` aparece literal en 75 puntos de `src/`. Cambiar el puerto obliga a 75 ediciones. Debe centralizarse en un cliente HTTP único (que además sería el lugar natural para inyectar el token de sesión cuando exista autenticación).

### 6.2 Restos de un diseño con token JWT que nunca se implementó ✅

Varias páginas hacen `const { token, hasPermission } = useAuth()` (`Products.jsx:21`, `Categories.jsx:20`, `Offers.jsx:20`, `Sales.jsx:10`), pero `AuthContext` no expone `token`. Se envía el encabezado `x-auth-token: undefined` en cada petición. El servidor lo ignora.

Es una buena señal de la intención original: conviene retomarla al implementar la sección 1.1.

### 6.3 `alert()` como mecanismo de error ⏳

22 usos de `alert()` conviven con un sistema de modales propio (`ErrorModal`, `SuccessModal`, `ConfirmDeleteModal`). Inconsistente visualmente y bloqueante.

### 6.4 `ErrorBoundary` rompe la navegación al recuperarse ✅

`src/components/ErrorBoundary.jsx:56` — `window.location.href = '/'`. La app se carga con `loadFile('index.html')` bajo el protocolo `file://` y usa `HashRouter`. Navegar a `/` apunta a la raíz del sistema de archivos, no a la aplicación. El botón «Ir al Inicio» deja la ventana en blanco.

**Corrección:** `window.location.hash = '#/'` y `this.setState({hasError:false})`.

### 6.5 La tasa del dólar se escribe en cada montaje del componente ⏳

`src/components/dashboard/cards/DollarDisplay.jsx:52` — el `useEffect` consulta la API externa y hace `POST /api/dollar-history` cada vez que el componente se monta. Está presente tanto en el Dashboard como en la página de Ventas, así que cada navegación entre ambas genera una consulta externa y un intento de escritura.

Se ve el efecto en los datos: la tabla tiene 12 filas pero los IDs llegan a 143 (1 → 43 → 139 en las tres primeras). El filtro anti-duplicados solo actúa por día y valor idéntico.

### 6.6 Sin modo offline para la tasa ✅

Los cinco puntos que consultan la API del dólar (`DollarDisplay.jsx`, `Reports.jsx:458`, `ProductTicketReport.jsx:63`, `ThermalSaleTicket.jsx:9`, `printThermalTicket.js:12`) duplican el mismo bloque de código con su propio manejo de fallo. No hay forma de introducir una tasa manualmente. Para un punto de venta —que debe funcionar sin internet— es una dependencia externa en el camino crítico.

### 6.7 Otros

- `src/components/pages/Sales.jsx:29` pide `/api/products/with-offers` en cada carga, sin paginación. Con miles de productos, el módulo de ventas carga el catálogo completo en memoria.
- 141 `console.log` / `console.error` repartidos entre backend y frontend, sin niveles ni destino de log persistente.
- No hay ni un solo test. No hay script `test` en `package.json`.
- `server.js` tiene 2428 líneas en un único archivo: rutas, lógica de negocio, acceso a datos, backups y programación de tareas mezclados.

---

## 7. Repositorio

### 7.1 La base de datos de producción está versionada en git ✅

`database/facturacion.db` aparece en `git ls-files` pese a que `.gitignore:15` la excluye — `.gitignore` no afecta a archivos ya rastreados.

El repositorio contiene datos reales: 2 usuarios con sus hashes bcrypt, 6 facturas, 174 entradas de bitácora, respuestas de seguridad.

```bash
git rm --cached database/facturacion.db
```

Esto lo saca de los commits futuros. El historial anterior lo seguirá conteniendo; para eliminarlo por completo hace falta reescribir el historial (`git filter-repo`).

### 7.2 El README describe funcionalidad que no existe ⏳

Anuncia «gestión de inventario con alertas de stock» y «múltiples métodos de pago». Ninguna de las dos está implementada.

---

## 8. Plan de remediación sugerido

Ordenado por dependencia técnica, no solo por severidad: cada fase habilita la siguiente.

### Fase 0 — Correcciones aisladas, sin riesgo ✅ COMPLETADA (2026-09-10)

Cambios pequeños y verificables que no tocan la arquitectura:

- [x] `PRAGMA foreign_keys = ON` al conectar (§3.1) — hacerlo **después** de limpiar las referencias rotas ya existentes.
- [x] `CURRENT_DATETIME` → `CURRENT_TIMESTAMP` (§3.5).
- [x] `UNIQUE` en `usuarios.nombre_usuario` (§3.4) — verificar antes que no haya duplicados.
- [x] Permitir `NULL` en `factura_detalles.producto_id` y en `error_reports.usuario_id` (§3.2, §3.3).
- [x] Eliminar la ruta duplicada de tickets y conservar la versión con `COALESCE` (§4.2).
- [x] Corregir la consulta de `/api/users/:userId/permissions` (§4.1) y el `user.id` → `userId` de `AuthContext`.
- [x] Validar `filename` en la restauración de backups (§1.3).
- [x] Restringir CORS y quitar `openDevTools()` (§1.2, §5.3).
- [x] `mode: 'production'` en el build de distribución (§5.4).
- [x] Índices de la §3.7.
- [x] `git rm --cached` de la base de datos (§7.1).

Se sumaron durante la ejecución, por ser del mismo tamaño y riesgo:

- [x] Ruta de preguntas de seguridad ensombrecida: la de recuperación pasó a `/api/password-recovery/:username/security-questions` (§4.3).
- [x] Escapado de HTML en las notificaciones de Telegram (§1.6).
- [x] Tasas de cambio negativas o no finitas rechazadas (§2.7).
- [x] Validación en el borrado de usuarios y roles, obligatoria al activar las claves foráneas (§4.6).
- [x] `uncaughtException` / `unhandledRejection` y reinicio supervisado del backend, con aviso al usuario (§5.1).
- [x] Bloqueo de instancia única y mensaje claro si el puerto está ocupado (§5.2).
- [x] El servidor escucha solo en `127.0.0.1`; antes aceptaba conexiones de toda la red local.
- [x] La bitácora conserva las entradas sin usuario (`LEFT JOIN` + etiqueta «Sistema») y el historial sobrevive al borrado de un usuario (`ON DELETE SET NULL`).
- [x] `/api/sales/:id` usa los snapshots, de modo que el detalle de venta no pierde líneas de productos borrados (parte de §4.4).
- [x] La restauración de backup respalda la base actual, valida la cabecera SQLite y recarga la interfaz (§5.5).
- [x] `extraResources` acepta que `.env` no exista, con lo que `npm run dist` deja de fallar (§1.4, efecto secundario).

### Fase 1 — Autenticación y autorización en el servidor ✅ COMPLETADA (2026-09-10)

Sin esto, ninguna otra corrección de integridad es defendible.

1. [x] Emitir un token de sesión en el login (JWT firmado o token opaco en tabla; el frontend ya tiene el hueco preparado, §6.2).
2. [x] Middleware `requireAuth` que resuelva `req.user` en todas las rutas salvo login y recuperación.
3. [x] Middleware `requirePermission('x:y')` aplicado endpoint por endpoint, usando los 39 permisos ya definidos en la base.
4. [x] Sustituir los 18 `createAuditLog(1, ...)` por `req.user.id` (§2.5).
5. [x] Limitación de intentos en login y recuperación (§1.5).

### Fase 2 — Integridad del dinero ✅ COMPLETADA (2026-09-10)

Requiere migración de esquema y toca datos históricos: planificar el tratamiento de las facturas existentes.

1. [x] El servidor calcula precios y totales; el cliente solo envía `{producto_id, cantidad}` (§2.1).
2. [x] Columnas `base_imponible`, `monto_iva`, `alicuota_iva` en `facturas`; alícuota configurable (§2.2).
3. [x] `precio_costo_producto` en el snapshot de `factura_detalles` (§2.10).
4. [x] El ticket usa la tasa guardada en la factura; eliminar el respaldo codificado de 35.0 (§2.3).
5. [x] Bloquear la venta si no hay tasa vigente; permitir carga manual de tasa (§2.6, §6.6).
6. [x] Reescribir la transacción de venta de forma realmente atómica (§2.8).
7. [x] Enviar el `userId` real desde el módulo de ventas (§2.4).

### Fase 3 — Modelo de datos y funcionalidad faltante

1. `productos.categoria` pasa a ser clave foránea (§3.6).
2. Inventario: columna de stock, descuento en la venta, alertas de mínimo (§2.9).
3. Validaciones de borrado: último administrador, rol en uso (§4.6).
4. Corregir las agrupaciones por mes y semana en los reportes (§4.5).

### Fase 4 — Operación y despliegue

1. Sacar los secretos del cliente: Telegram y Dropbox detrás de un servicio propio (§1.4).
2. Bloqueo de instancia única y reinicio supervisado del backend (§5.1, §5.2).
3. `uncaughtException` / `unhandledRejection` con registro persistente en archivo.
4. Dividir `server.js` en módulos por dominio (§6.7).
5. Cliente HTTP único en el frontend (§6.1).
6. Suite de tests, empezando por el cálculo de la venta y el de los reportes.

---

## Anexo — Comandos de verificación usados

```bash
# Esquema completo
node -e "const s=require('sqlite3');new s.Database('database/facturacion.db')
  .all(\"SELECT type,name,sql FROM sqlite_master WHERE sql IS NOT NULL\",
    (e,r)=>r.forEach(x=>console.log(x.sql)))"

# Descuadre de totales
SELECT (SELECT SUM(total_usd) FROM facturas) AS con_iva,
       (SELECT SUM(subtotal_usd) FROM factura_detalles) AS sin_iva;
-- 426.88 vs 368.00

# Claves foráneas
PRAGMA foreign_keys;   -- 0

# Referencias rotas
SELECT COUNT(*) FROM facturas f
  LEFT JOIN tasas_de_cambio t ON f.tasa_id = t.id
  WHERE t.id IS NULL;  -- 2

# Fechas corruptas
SELECT id, nombre_usuario, fecha_creacion FROM usuarios;
-- fecha_creacion = "CURRENT_DATETIME" en todas las filas
```
