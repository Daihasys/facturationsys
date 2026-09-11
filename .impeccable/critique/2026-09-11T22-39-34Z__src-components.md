---
target: src/components
total_score: 13
max_score: 40
na_heuristics: 
p0_count: 0
p1_count: 5
timestamp: 2026-09-11T22-39-34Z
slug: src-components
---
# Critica de diseno - Catire VRS (src/components)

Metodo: dual-agent (A: revision de diseno · B: detector determinista), ambos en subagentes aislados.
Modo de superficie: Operate. Plataforma: Electron + React + Tailwind.

## Salud de diseno: 13/40 - Deficiente

| # | Heuristica | Nota | Hallazgo |
|---|---|---|---|
| 1 | Visibilidad del estado | 1 | Sin estado de carga en Ventas/Productos/Usuarios. DollarDisplay usa la API externa mientras el carrito usa /api/settings/tax: dos tasas distintas simultaneas |
| 2 | Correspondencia mundo real | 2 | Lexico correcto; accion principal "Procesar Venta" en vez de cobrar. Sin turno, forma de pago ni vuelto |
| 3 | Control y libertad | 1 | Ningun modal cierra con Escape (0 coincidencias en src/). ErrorModal se autocierra a 3s. Sin deshacer |
| 4 | Consistencia | 1 | 69 usos de havelock-blue-600/700/800/900 inexistentes + 7 de havelock-400. Tres azules primarios. 5 modales de borrado y window.confirm para anular. 22 alert() |
| 5 | Prevencion de errores | 1 | "Procesar Venta" nunca deshabilitado. handleQuantityChange se salta el tope de stock que incrementQuantity respeta. Anular venta = window.confirm sin datos |
| 6 | Reconocimiento vs recuerdo | 2 | El total en Bs. desaparece al abrir el modal de exito |
| 7 | Flexibilidad | 1 | Unico acelerador: foco del lector de codigos. Sin atajos, sin editar cantidad en carrito, sin paginacion |
| 8 | Estetica y minimalismo | 2 | Tarjetas coherentes; halo gris hover:shadow en 11 archivos, h1 de 48px por pantalla |
| 9 | Recuperacion de errores | 1 | "Actualiza la tasa antes de facturar" sin pantalla donde hacerlo. Users.jsx traga fallos y muestra "No se encontraron usuarios" |
| 10 | Ayuda | 1 | Sin onboarding, sin estados vacios con accion |

Total: 13/40 (maximo aplicable 40, ninguna heuristica n/a).

## Especificidad: NO FUNDADO

CRUD generico con vocabulario venezolano encima. Bloque p-6 + h1 48px + tarjeta rounded-xl shadow-xl identico en 7 pantallas. Sin concepto de caja: cero coincidencias de turno, arqueo, vuelto, metodo de pago, pago movil.

## Fortalezas

1. Input fantasma del lector de codigos (Sales.jsx:19,49-61,213): reenfoque al montar, tras cada cambio del carrito y en cada clic.
2. Calculo servidor-cliente honesto: Ventas manda solo {producto_id, cantidad}; el ticket usa tasa congelada.
3. RolePermissionsModal: 39 permisos -> 7 decisiones de grupo.

## Problemas prioritarios

- [P1] SaleSuccessModal no muestra bolivares. Verificado: 0 menciones de Bs./tasa_aplicada/total_ves. saleData trae tasa_aplicada sin usar. Ademas toFixed(2) da formato ingles. Comando: /impeccable clarify + /impeccable layout
- [P2] Sistema de color no compila en 76 sitios. Verificado: escala define 50..500; codigo usa 600/700/800/900 (69) y havelock-400 (7). Login sin hover. Escala invertida respecto a convencion Tailwind. Comando: /impeccable colorize
- [P3] "Actualiza la tasa" sin pantalla destino. Backend acepta origen:'manual'; frontend nunca lo envia. Comando: /impeccable harden
- [P4] Ningun modal cierra con Escape. Modal.jsx sin listener, sin trampa de foco, sin role=dialog. ErrorModal autodestruye mensajes utiles. Comando: /impeccable harden
- [P5] La pantalla no comunica stock 0 global. Encabezado "Productos Disponibles" con todo agotado; boton habilitado; sin banner. Comando: /impeccable onboard

## Detector determinista

17 hallazgos, todos warning. 14 de border-accent-on-rounded son falsos positivos del mismo tipo (cabeceras de tabla con border-b-2; borde y radio en ejes distintos). Reales: gray-on-color en RestoreBackupModal:16 y ErrorReports:292; side-tab border-l-4 en ConfirmDeleteModal:48.
El detector no detecto ninguno de P1-P5: son problemas de producto, no de patron.

## Accesibilidad (contrastes calculados)

- Widget tasa, blanco sobre havelock-blue-200 (#5287c9): 3.71 (min 4.5)
- "Agotado" text-red-500: 3.76 (min 4.5)
- "Sin tasa registrada" text-amber-600: 3.19 (min 4.5)
- Anillo de foco #a0bcec sobre blanco: 1.93 (min 3.0)
- aria-label: 0 apariciones en todo src/. 29 botones de solo icono, 20 sin texto alternativo alguno.
- Sin tema oscuro (0 dark:, 0 prefers-color-scheme, sin darkMode en config).
- text-xs: 84 apariciones en 23 archivos.

## Personas

- Alex: cobra en 60s y se detiene al final (modal en USD, carrito vaciado). Sin Esc, sin Enter para cobrar, sin editar cantidad en carrito.
- Sam: primer foco = input invisible sin etiqueta, robado en cada cambio del carrito. Modales sin foco ni trampa. StockIndicator es un punto de color sin texto. 0 aria-live.
- Riley: carrito solo en useState, se evapora con F5. Reports.jsx sin rama else ante 401 -> informe vacio indistinguible de "sin ventas". Sin paginacion. Backup.jsx recarga a 1500ms sobre un modal de 2000ms.

## Observaciones menores

- tailwind.config safelist con restos de un ClickCounter de prueba.
- Products.jsx expone la columna ID (clave primaria) como primera columna.
- RolePermissionsModal no traduce las categorias dashboard ni errors: ingles crudo.
- DollarDisplay escribe en la base al montar, sin accion del usuario.
- Sales.jsx:277 usa precio_venta.toFixed(2) sin proteccion; Products.jsx si protege.
- Tres scrollers anidados en Ventas sobre un main que ya es overflow-y-auto.

## Preguntas

1. Por que cobrar no es una pantalla? Sin monto en Bs., forma de pago ni vuelto.
2. Nadie ha visto la app con los permisos apagados: 3 roles x 39 permisos, solo la vista de administrador parece revisada.
3. Con 4 productos y 7 facturas, los estados vacios son el estado normal y ninguno ofrece accion siguiente.
