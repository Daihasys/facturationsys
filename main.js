const { app, BrowserWindow, dialog, session } = require("electron/main");
const path = require("node:path");
const { fork } = require("child_process");

// En desarrollo se arranca con `npm run dev` / `electron .`; el paquete
// instalado corre empaquetado. Solo en desarrollo se abren las DevTools.
const esDesarrollo = !app.isPackaged;

let serverProcess = null;
let ventanaPrincipal = null;
let cerrandoApp = false;
let reiniciosServidor = 0;
const MAX_REINICIOS_SERVIDOR = 3;

// Una sola instancia: el backend escucha en un puerto fijo, así que una segunda
// instancia dejaba su servidor muerto por EADDRINUSE y la ventana inservible.
const tieneBloqueoDeInstancia = app.requestSingleInstanceLock();

if (!tieneBloqueoDeInstancia) {
  app.quit();
} else {
  app.on("second-instance", () => {
    // El usuario intentó abrir la aplicación otra vez: se trae al frente la que
    // ya está corriendo en lugar de arrancar una nueva.
    if (ventanaPrincipal) {
      if (ventanaPrincipal.isMinimized()) ventanaPrincipal.restore();
      ventanaPrincipal.focus();
    }
  });

  app.whenReady().then(iniciarAplicacion);
}

function createWindow() {
  ventanaPrincipal = new BrowserWindow({
    width: 1400,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  ventanaPrincipal.loadFile("index.html");

  if (esDesarrollo) {
    ventanaPrincipal.webContents.openDevTools();
  }

  ventanaPrincipal.on("closed", () => {
    ventanaPrincipal = null;
  });
}

function iniciarServidor() {
  serverProcess = fork(path.join(__dirname, "server.js"));

  serverProcess.on("message", (mensaje) => {
    if (!mensaje || typeof mensaje !== "object") return;

    if (mensaje.tipo === "listo") {
      console.log(`[Main] Backend listo en el puerto ${mensaje.port}.`);
      reiniciosServidor = 0; // arrancó bien: se reinicia el contador
    }

    if (mensaje.tipo === "puerto-ocupado") {
      dialog.showErrorBox(
        "La aplicación ya está abierta",
        `El puerto ${mensaje.port} está ocupado. Cierra la otra ventana de Catire VRS e inténtalo de nuevo.`
      );
      cerrandoApp = true;
      app.quit();
    }

    if (mensaje.tipo === "error-arranque") {
      dialog.showErrorBox(
        "No se pudo iniciar el sistema",
        `El servidor interno no arrancó:\n\n${mensaje.mensaje}`
      );
      cerrandoApp = true;
      app.quit();
    }
  });

  serverProcess.on("exit", (code) => {
    console.log(`[Main] El proceso del servidor terminó con código ${code}`);
    serverProcess = null;

    if (cerrandoApp || code === 0) return;

    // El backend murió inesperadamente. Antes solo se registraba en consola y la
    // ventana quedaba abierta con todas las acciones fallando.
    if (reiniciosServidor < MAX_REINICIOS_SERVIDOR) {
      reiniciosServidor++;
      console.warn(`[Main] Reiniciando el servidor (intento ${reiniciosServidor}/${MAX_REINICIOS_SERVIDOR})...`);
      setTimeout(iniciarServidor, 1000);
    } else {
      dialog.showErrorBox(
        "El sistema dejó de responder",
        "El servidor interno se detuvo varias veces seguidas. Cierra la aplicación y vuelve a abrirla. " +
        "Si el problema continúa, contacta al soporte técnico."
      );
      cerrandoApp = true;
      app.quit();
    }
  });
}

async function iniciarAplicacion() {
  // Limpiar localStorage al iniciar: cada arranque exige iniciar sesión de nuevo.
  console.log("Limpiando localStorage al iniciar...");
  try {
    await session.defaultSession.clearStorageData();
    console.log("localStorage limpiado al iniciar.");
  } catch (error) {
    console.error("Error al limpiar localStorage al iniciar:", error);
  }

  console.log("Iniciando servidor backend...");
  iniciarServidor();

  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
}

app.on("will-quit", () => {
  cerrandoApp = true;
  console.log("Terminando servidor backend...");
  if (serverProcess) {
    // SIGTERM para que el servidor cierre la base de datos ordenadamente.
    serverProcess.kill("SIGTERM");
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
