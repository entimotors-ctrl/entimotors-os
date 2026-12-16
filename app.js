// ENTIMOTORS OS — taller. Nube (Supabase) + caché local en IndexedDB para trabajar sin internet; modo local solo en desarrollo.
// El "sincronizado / sin conexión" de la barra superior es una simulación para
// mostrar cómo se sentiría el modo híbrido; la versión real empujaría esta
// misma cola de cambios hacia Supabase cuando vuelva la señal.
//
// Los botones de WhatsApp abren la conversación con el mensaje ya escrito —
// igual que cualquier link wa.me, todavía hace falta que una persona presione
// "enviar" dentro de WhatsApp. Un envío 100% desatendido (sin que nadie toque
// nada) requiere WhatsApp Business API con un backend real, no solo el navegador.

const STAGES = [
  { key: "recibido", label: "Recibido" },
  { key: "diagnostico", label: "Diagnóstico" },
  { key: "presupuesto", label: "Presupuesto" },
  { key: "reparacion", label: "Reparación" },
  { key: "calidad", label: "Calidad" },
  { key: "entregado", label: "Entregado" },
];

// Distingue cada orden entre TALLER (reparación propia del taller — lo que ha
// sido el 100% de las órdenes hasta ahora) y NEGOCIO (una operación comercial
// que se registra como orden pero no es trabajo de mecánica). Un registro sin
// este campo (todo lo anterior a esta versión) se trata como "taller": es lo
// que siempre significó una orden en este sistema.
const ORIGENES_TRABAJO = [
  { key: "taller", label: "Taller" },
  { key: "negocio", label: "Negocio" },
];
function origenTrabajoDe(o) { return o?.origenTrabajo === "negocio" ? "negocio" : "taller"; }

/* ================= QUÉ PRODUCTO ES ESTA COPIA =================
   ENTIMOTORS se publica dos veces, en dos ORIGINS distintos: el taller de
   siempre y «Mi Trabajo» para mecánicos. build-target.js lo declara; si falta,
   se asume el taller, que es la operación histórica.

   Esto NO protege nada: quien abra la consola puede reescribirlo. Lo que de
   verdad separa a las dos apps es que viven en hostnames distintos —y la
   política de mismo origen sí la impone el navegador— más las RLS del
   servidor. Aquí solo se decide qué producto se arma. */
const PRODUCTO = window.ENTIMOTORS_BUILD?.producto === "mecanico" ? "mecanico" : "admin";
const ES_APP_MECANICOS = PRODUCTO === "mecanico";
// El login de la lista TEAM solo existe en el taller. En «Mi Trabajo» no se
// esconde el formulario: se rechaza en el handler, aunque alguien inyecte
// window.ENTIMOTORS_LOCAL a mano.
const PERMITE_LOGIN_LOCAL = !ES_APP_MECANICOS;

// Los únicos roles que abren el taller (ver sesionAdmitida). «mecanico» solo con sesión LOCAL de la lista TEAM.
const ROLES_DEL_TALLER = ["admin", "cajero", "mecanico"];

/* El portero. Se ejecuta ANTES de abrir ninguna base: una sesión que no
   corresponde a este producto no debe llegar a tocar IndexedDB, ni siquiera
   para leerla un instante. Devuelve el motivo en el idioma del taller, porque
   se le enseña tal cual a quien intenta entrar. */
function sesionAdmitida(session) {
  if (!session || !session.rol) return { ok: false, motivo: "No se pudo leer tu sesión. Vuelve a entrar." };

  if (ES_APP_MECANICOS) {
    // Aquí solo entra un mecánico con cuenta real, activa y con identidad.
    if (session.origen !== "supabase")
      return { ok: false, motivo: "Aquí se entra solo con tu correo y contraseña de ENTIMOTORS." };
    if (session.rol !== "mecanico")
      return { ok: false, motivo: "Esta cuenta se usa desde ENTIMOTORS Taller, no desde Mi Trabajo." };
    if (session.activo === false)
      return { ok: false, motivo: "Esta cuenta está dada de baja. Habla con el administrador." };
    if (typeof session.perfilId !== "string" || !session.perfilId)
      return { ok: false, motivo: "No se pudo validar tu identidad de trabajador. Habla con el administrador." };
    return { ok: true };
  }

  // Taller: el mecánico con cuenta de Supabase tiene su propia app. Las cuentas
  // locales de la lista TEAM siguen entrando como siempre — ver TEAM más abajo.
  if (session.rol === "mecanico" && session.origen === "supabase")
    return { ok: false, motivo: "Esta cuenta debe ingresar desde ENTIMOTORS Mi Trabajo." };
  /* Lista BLANCA. Antes se admitía cualquier rol que no estuviera en una lista
     de vistas restringidas, y un rol inventado (p. ej. una sesión guardada
     manipulada) entraba con el nivel operativo de un mecánico local. El
     desarrollador tiene su propio panel y ya se rechaza al iniciar sesión: aquí
     se repite, porque este portero también corre con sesiones ya guardadas. */
  if (session.rol === "desarrollador")
    return { ok: false, motivo: "Cuenta técnica: no abre el taller. Usa el panel técnico." };
  if (typeof session.rol !== "string" || !ROLES_DEL_TALLER.includes(session.rol))
    return { ok: false, motivo: "Tu rol no tiene acceso a ENTIMOTORS Taller." };
  return { ok: true };
}

// Deja la app cerrada y devuelve a quien sea al login, sin haber abierto base
// alguna. No borra nada del dispositivo: solo se va la sesión.
async function denegarSesion(motivo) {
  try { detenerRealtime(); } catch (e) { /* aún no definido en el primer arranque */ }
  currentUser = null;
  document.getElementById("shell").classList.remove("active");
  /* Sin esto el login se enseña muerto: arrancarConSesion() solo cablea el
     formulario cuando NO hay sesión guardada, así que a quien rechazamos aquí
     no le respondería el botón de entrar. */
  wireLoginGate();
  document.getElementById("gateLogin").classList.add("active");
  document.getElementById("loginError").textContent = motivo;
  localStorage.removeItem("enti_session");
  if (window.Auth) { try { await Auth.cerrarSesion(); } catch { /* la sesión local ya quedó fuera */ } }
}

// Equipo del taller para el login local (sin red). Solo datos no secretos:
// las contraseñas NO viven aquí porque este archivo se descarga completo con
// cualquier PWA publicada. Viven en taller-demo/config-local.js (ignorado por
// Git) — ver claveLocal() más abajo. Sin ese archivo, el login local de estos
// usuarios queda deshabilitado y solo sirve el login por correo (Supabase) o
// una sesión ya guardada en este dispositivo.
const TEAM = [
  { user: "wilkin", nombre: "Wilkin", telefono: "97049635", rol: "admin" },
  { user: "mecanico1", nombre: "Mecánico 1", telefono: "", rol: "mecanico" },
  { user: "mecanico2", nombre: "Mecánico 2", telefono: "", rol: "mecanico" },
  // cuenta aparte solo para pruebas — mismo dispositivo y misma base de datos que
  // "wilkin" (esto no es multi-taller: todos los usuarios ven la misma información
  // guardada en este dispositivo), rol admin para poder probar todas las secciones.
  { user: "prueba", nombre: "Usuario de Prueba", telefono: "", rol: "admin" },
];
// Lee la contraseña local de un usuario del equipo desde config-local.js (solo
// desarrollo, nunca se publica). Si el archivo no existe, devuelve undefined
// y el login local de TEAM queda simplemente no disponible — no es un error.
function claveLocal(user) {
  return window.ENTIMOTORS_LOCAL?.teamPasswords?.[user];
}
// Secciones que solo el rol "admin" (dueño) puede ver — un mecánico no necesita
// entrar a la caja, la web o los respaldos para hacer su trabajo diario.
const VISTAS_SOLO_ADMIN = ["finanzas", "web-cms", "ajustes", "usuarios"];
// Qué secciones NO ve cada rol. El admin lo ve todo. El cajero necesita la caja
// (finanzas) pero no el gestor de la web ni los respaldos.
// OJO: esto solo esconde botones. Lo que de verdad protege los datos son las
// políticas RLS del servidor — y todavía no aplican a IndexedDB, que es local.
// Todo lo que NO es Mi Trabajo. Un mecánico con cuenta no entra a ninguna:
// ni al POS ni a créditos, que hasta 4E-1 tenía abiertos de par en par.
const VISTAS_FUERA_DEL_MECANICO = [
  "dashboard", "citas", "ordenes", "clientes", "cotizaciones",
  "inventario", "pos", "creditos", "finanzas", "web-cms", "ajustes", "usuarios", "mensajes",
];
const VISTAS_OCULTAS_POR_ROL = {
  admin: ["mi-trabajo"],
  // 3.15 (Bloque 3): «mensajes» (al equipo) es del administrador: el cajero no escribe como administrador
  cajero: ["web-cms", "ajustes", "usuarios", "mi-trabajo", "mensajes"],
  // Las cuentas locales de la lista TEAM siguen con lo de siempre; a quien
  // entra con cuenta real se le aplica VISTAS_FUERA_DEL_MECANICO (ver
  // vistasOcultasParaSesion). Este valor es el del modo local histórico.
  mecanico: VISTAS_SOLO_ADMIN.concat("mi-trabajo", "mensajes"),
  desarrollador: null,   // null = no entra al taller; ver panel-tecnico.html
};

function vistasOcultasParaSesion() {
  if (esMecanicoCuenta()) return VISTAS_FUERA_DEL_MECANICO;
  return VISTAS_OCULTAS_POR_ROL[currentUser?.rol] ?? VISTAS_SOLO_ADMIN.concat("mi-trabajo", "mensajes");
}
function vistaInicial() { return esMecanicoCuenta() ? "mi-trabajo" : "dashboard"; }
/* ── Quién es quién, y qué es suyo ─────────────────────────────────────────
   Un solo sitio donde se decide, para que no haya quince criterios distintos
   repartidos por el archivo.

   OJO con esMecanicoCuenta(): es "mecánico CON cuenta de verdad", no "rol
   mecánico". La diferencia importa. Las cuentas de la lista TEAM local no
   tienen perfilId, nunca lo tuvieron y siguen funcionando como siempre: son el
   modo local de un solo dispositivo, anterior a todo esto. Las restricciones
   de Mi Trabajo se aplican a quien entra con cuenta real, que es de quien
   habla la frontera de seguridad del servidor. */
function esAdmin()    { return currentUser?.rol === "admin"; }
function esCajero()   { return currentUser?.rol === "cajero"; }
function tieneIdentidadMecanico() {
  return currentUser?.rol === "mecanico" && !!currentUser?.perfilId;
}
function esMecanicoCuenta() {
  return currentUser?.rol === "mecanico" && currentUser?.origen === "supabase" && !!currentUser?.perfilId;
}
function puedeGestionarTaller() { return esAdmin() || esCajero(); }
// Solo el administrador asigna y reasigna trabajo. Decisión de producto de 4E.
function puedeAsignarMecanico() { return esAdmin(); }

/* Propiedad SIEMPRE por uuid, jamás por nombre: dos personas pueden llamarse
   igual y un nombre se cambia. mecanicoId nulo = sin asignar = de nadie, que
   es exactamente lo que responde RLS en el servidor. */
/* Rechaza y avisa. Se usa en los handlers, no solo al pintar: esconder un
   botón no impide invocar su función desde la consola, y la mitad de estos
   handlers se alcanzan por delegación de eventos. */
function bloquear(motivo = "No tienes permiso para esa acción") {
  toast(motivo, "off");
  return false;
}
function exigeGestion(motivo) {
  if (puedeGestionarTaller()) return true;
  return bloquear(motivo || "Esa acción es del administrador");
}

function esTrabajoPropio(registro) {
  const mio = currentUser?.perfilId;
  return !!mio && !!registro?.mecanicoId && registro.mecanicoId === mio;
}
function puedeEditarTecnico(orden) {
  if (!esMecanicoCuenta()) return puedeGestionarTaller();
  return esTrabajoPropio(orden) && orden?.estado !== "entregado";
}

const NOMBRE_ROL = { admin: "administrador", cajero: "cajero", mecanico: "mecánico", desarrollador: "desarrollador" };

// Horario del taller para el selector de citas: ajusta estos 3 valores si el
// taller abre/cierra en otro horario o quieres citas cada X minutos.
const HORARIO_TALLER = { horaInicio: "08:00", horaFin: "17:00", intervaloMin: 30 };

// Código de administrador para acciones irreversibles (borrar una orden, una
// cotización, un movimiento de caja, un crédito; restaurar un respaldo;
// "Borrar todo"). Es una protección local contra accidentes, NO seguridad
// real — vive en el cliente y cualquiera con DevTools puede leerlo si
// config-local.js está presente. El valor real vive en config-local.js
// (ignorado por Git); sin ese archivo estas acciones no se pueden confirmar.
function codigoAdminLocal() {
  return window.ENTIMOTORS_LOCAL?.adminCode;
}

let db;
let currentUser = null;
let currentOrderId = null;
let currentOrderCache = null; // { o, moto, cliente } — la llena openOrder(); así el
// botón de imprimir factura no necesita leer IndexedDB (con await) antes de
// llamar a window.print(), lo cual en navegadores móviles hace que el
// navegador ya no reconozca el clic como el gesto que autoriza imprimir.

/* ---------------- utilidades ---------------- */
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function money(n) { return `L. ${(Number(n) || 0).toFixed(2)}`; }

/* Iconos del sprite SVG de index.html (UI-1C). Lista CERRADA: icono() solo
   devuelve marcado para estos nombres —los <symbol id="i-…"> del sprite— y
   para cualquier otra cosa devuelve "". El nombre nunca se interpola si no está
   en la lista, así que ningún dato (ni HTML ni SVG ajeno) puede colarse por aquí.
   Decorativo: aria-hidden y focusable=false; la etiqueta la pone el texto del botón. */
const ICONOS = Object.freeze([
  "tpv", "cotizacion", "orden", "cita", "moto", "cliente", "persona", "usuarios", "inventario", "finanzas",
  "credito", "mantenimiento", "web", "ajustes", "stock-bajo", "dashboard", "catalogo", "trabajos", "videos",
  "menu", "buscar", "notificaciones", "inicio", "sol", "luna", "alerta", "cerrar", "volver",
  "check", "espera", "lista", "mensaje", "carpeta", "calendario", "billete",
  "candado", "ojo", "ojo-tachado",
]);
const ICONOS_VALIDOS = new Set(ICONOS);
function icono(nombre) {
  if (typeof nombre !== "string" || !ICONOS_VALIDOS.has(nombre)) return "";
  return `<svg class="ic" aria-hidden="true" focusable="false"><use href="#i-${nombre}"></use></svg>`;
}

/* SECURITY-1E · constantes y estado de «Ajustes → Seguridad» (el código está junto a renderAjustes). Van aquí arriba porque
   showView() y aplicarPermisosPorRol() las usan y pueden ejecutarse durante el arranque, antes de llegar a esa parte del archivo. */
const CLAVE_MIN_CARACTERES = 12;
const CLAVE_MAX_BYTES = 72;
const CAMPOS_CLAVE = ["claveActual", "claveNueva", "claveConfirmar"];
const CLAVE_TIMEOUT_MS = 45000;      // el servidor hace hasta 3 llamadas de 8 s a Auth (+ reintentos) antes de responder
const MENSAJES_CLAVE = Object.freeze({
  OK: "Contraseña actualizada correctamente.",
  OK_OTRAS: "Contraseña actualizada correctamente. Las demás sesiones de administrador fueron cerradas.",
  CAMPOS_VACIOS: "Completa los tres campos.",
  CLAVE_INCORRECTA: "La contraseña actual no es correcta.",
  CLAVE_DEBIL: "La nueva contraseña no cumple los requisitos: al menos 12 caracteres, sin «entimotors», tu nombre ni tu usuario, y nada común ni repetitivo.",
  CLAVE_CORTA: "La nueva contraseña debe tener al menos 12 caracteres.",
  CLAVE_LARGA: "La nueva contraseña es demasiado larga (máximo 72 bytes, unos 72 caracteres sin acentos).",
  CLAVES_NO_COINCIDEN: "La confirmación no coincide con la nueva contraseña.",
  CLAVE_IGUAL_A_LA_ACTUAL: "La nueva contraseña debe ser distinta de la actual.",
  SESION_INVALIDA: "Tu sesión ya no es válida. Cierra sesión, vuelve a entrar e inténtalo de nuevo.",
  CAMBIO_EN_CURSO: "Ya hay un cambio de contraseña en curso. Espera un momento antes de volver a intentarlo.",
  DEMASIADOS_INTENTOS: "Demasiados intentos. Por seguridad, espera antes de volver a intentarlo.",
  AUTH_NO_DISPONIBLE: "El servicio de cuentas no está disponible en este momento. Inténtalo de nuevo dentro de unos minutos.",
  DESCONOCIDO: "No se pudo confirmar el cambio. Prueba a entrar más tarde con la contraseña nueva; si no funciona, sigue siendo la anterior.",
  SOLO_ADMIN: "Solo un administrador activo puede cambiar esta contraseña.",
  SIN_CONEXION: "Necesitas conexión a Internet para cambiar la contraseña. No se envió nada.",
  GENERICO: "No se pudo cambiar la contraseña. Inténtalo de nuevo más tarde.",
});

let enviandoClave = false;          // un solo envío a la vez (además del botón deshabilitado)
let claveEsperaHasta = 0;           // Retry-After del servidor: el botón no se reactiva antes
let claveEsperaTimer = null;

function fileToDataUrl(file) {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.readAsDataURL(file);
  });
}
/* 3.15 (Bloque 7) · FOTOS NUEVAS del Taller (orden, moto, repuesto). Antes se guardaba el archivo ORIGINAL de la cámara en base64 dentro
   del registro (3–7 MB por foto): cada lectura de órdenes copiaba todas las fotos y la lista decodificaba la imagen completa para una
   miniatura de 44 px. Ahora pasan por la MISMA compresión que ya usa Mi Trabajo para la evidencia que sube a la nube (lado mayor 1600 px,
   JPEG 0.82, orientación EXIF respetada). Solo si la versión comprimida es más pequeña; si no se puede comprimir (formato raro, error),
   se guarda la ORIGINAL: nunca se pierde una foto. Las fotos ya guardadas NO se tocan. */
async function fotoLocal(file) {
  if (window.SyncFotos && file && /^image\/(jpeg|jpg|png|webp|heic|heif)$/i.test(file.type || "")) {
    try {
      const { blob } = await SyncFotos.comprimir(file);
      if (blob && blob.size > 0 && blob.size < file.size) return await fileToDataUrl(blob);
    } catch (e) { /* se guarda la original */ }
  }
  return fileToDataUrl(file);
}
function toWaDigits(raw) {
  const digits = (raw || "").replace(/\D/g, "");
  if (digits.length < 8) return null;
  return digits.startsWith("504") ? digits : `504${digits}`;
}
// abrirVentanaWA() debe llamarse de inmediato, ANTES de cualquier await, en el
// mismo evento de clic — si primero se espera a leer datos de IndexedDB y
// hasta entonces se llama a window.open(), el gesto del usuario ya "expiró" en
// varios navegadores móviles (sobre todo iOS) y el navegador lo bloquea en
// silencio, sin ningún error: el botón "no hace nada". Por eso se abre la
// pestaña en blanco de una vez y se le pone la URL real después, cuando ya se
// tenga el texto armado.
function abrirVentanaWA() {
  return window.open("", "_blank");
}
function navegarWA(ventana, phoneRaw, text) {
  const digits = toWaDigits(phoneRaw);
  if (!digits) {
    ventana?.close();
    toast("Falta un teléfono válido para enviar por WhatsApp", "off");
    return false;
  }
  const url = `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
  if (ventana && !ventana.closed) ventana.location.href = url;
  else window.open(url, "_blank");
  return true;
}

/* ---------------- IndexedDB helper mínimo ---------------- */
// La base del taller de siempre. NO se renombra, NO se migra, NO se borra:
// puede contener trabajo real todavía sin sincronizar.
const BASE_TALLER = "entimotors_os_demo";

/* Qué base le toca a esta sesión.
   El taller (admin, cajero y cualquier sesión local de la lista TEAM) sigue
   usando la de siempre, byte por byte. Un mecánico con cuenta real usa una
   base propia, derivada de su perfilId.
   La razón es que IndexedDB no tiene RLS: lo que llegue al dispositivo se lee
   con las herramientas del navegador, filtre lo que filtre la pantalla. Si el
   dueño entra a revisar algo en el teléfono de un mecánico y luego entra el
   mecánico, sin esto le quedarían delante los datos del taller entero.
   Aislar por perfil no borra nada de nadie: son bases distintas que conviven. */
function nombreBaseParaSesion(session) {
  if (session?.rol === "mecanico" && session?.origen === "supabase" && session?.perfilId) {
    return `${BASE_TALLER}_mec_${session.perfilId}`;
  }
  /* En «Mi Trabajo» no hay base del taller. El portero ya rechazó todo lo que
     no sea un mecánico con identidad, así que llegar aquí es un error de
     programación: devolvemos null para que reviente a la vista en vez de
     abrir entimotors_os_demo en el dispositivo de un mecánico. */
  if (ES_APP_MECANICOS) return null;
  return BASE_TALLER;
}

function openDb(nombre = BASE_TALLER) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(nombre, 6);
    req.onupgradeneeded = (e) => {
      const d = req.result;
      const t = req.transaction;
      const oldV = e.oldVersion;

      if (!d.objectStoreNames.contains("clientes")) d.createObjectStore("clientes", { keyPath: "id", autoIncrement: true });
      if (!d.objectStoreNames.contains("motos")) d.createObjectStore("motos", { keyPath: "id", autoIncrement: true });
      if (!d.objectStoreNames.contains("citas")) d.createObjectStore("citas", { keyPath: "id", autoIncrement: true });

      const ordenesStore = d.objectStoreNames.contains("ordenes") ? t.objectStore("ordenes") : d.createObjectStore("ordenes", { keyPath: "id", autoIncrement: true });
      if (!ordenesStore.indexNames.contains("by_estado")) ordenesStore.createIndex("by_estado", "estado");

      const invStore = d.objectStoreNames.contains("inventario") ? t.objectStore("inventario") : d.createObjectStore("inventario", { keyPath: "id", autoIncrement: true });
      if (!invStore.indexNames.contains("by_codigo")) invStore.createIndex("by_codigo", "codigoBarras");

      if (!d.objectStoreNames.contains("ventas_rapidas")) {
        const s = d.createObjectStore("ventas_rapidas", { keyPath: "id", autoIncrement: true });
        s.createIndex("by_fecha", "fechaISO");
        s.createIndex("by_cliente", "clienteId");
        s.createIndex("by_metodo", "metodoPago");
      }
      if (!d.objectStoreNames.contains("caja_movimientos")) {
        const s = d.createObjectStore("caja_movimientos", { keyPath: "id", autoIncrement: true });
        s.createIndex("by_fecha", "fechaISO");
        s.createIndex("by_tipo", "tipo");
        s.createIndex("by_categoria", "categoria");
      }
      if (!d.objectStoreNames.contains("creditos")) {
        const s = d.createObjectStore("creditos", { keyPath: "id", autoIncrement: true });
        s.createIndex("by_fecha", "fechaISO");
        s.createIndex("by_cliente", "clienteId");
        s.createIndex("by_estado", "estado");
      }
      // Cotizaciones: el presupuesto que se le pasa al cliente ANTES de tocar la
      // moto. No mueve inventario ni caja — solo cuando se acepta y se convierte
      // en orden de servicio pasa a ser trabajo de verdad.
      if (!d.objectStoreNames.contains("cotizaciones")) {
        const s = d.createObjectStore("cotizaciones", { keyPath: "id", autoIncrement: true });
        s.createIndex("by_fecha", "fechaISO");
        s.createIndex("by_cliente", "clienteId");
        s.createIndex("by_estado", "estado");
      }
      /* Auditoría: quién hizo qué y cuándo. Se escribe desde registrarAuditoria()
         en las operaciones que mueven dinero o inventario. Nunca se edita: solo
         se agrega, para que sirva de rastro. */
      if (!d.objectStoreNames.contains("auditoria")) {
        const s = d.createObjectStore("auditoria", { keyPath: "id", autoIncrement: true });
        s.createIndex("by_fecha", "fechaISO");
        s.createIndex("by_usuario", "usuario");
        s.createIndex("by_entidad", "entidad");
      }
      /* Cola de sincronización (outbox): cada cambio local queda anotado aquí
         para poder subirlo a Supabase cuando exista conexión, en orden y sin
         perder nada. Todavía no hay servidor al que subirlo; la cola se llena
         igual para que el día que lo haya no falte el historial. */
      if (!d.objectStoreNames.contains("sync_cola")) {
        const s = d.createObjectStore("sync_cola", { keyPath: "id", autoIncrement: true });
        s.createIndex("by_estado", "estado");
        s.createIndex("by_entidad", "entidad");
      }
      if (!d.objectStoreNames.contains("web_cms")) d.createObjectStore("web_cms", { keyPath: "key" });
      if (!d.objectStoreNames.contains("categorias_inv")) {
        const s = d.createObjectStore("categorias_inv", { keyPath: "id", autoIncrement: true });
        s.createIndex("by_nombre", "nombre");
      }

      // Los repuestos/órdenes creados con el esquema viejo (v2) no traen los
      // campos nuevos — se rellenan aquí con valores por defecto dentro de la
      // misma transacción de actualización, así el resto del código nunca se
      // topa con "undefined" en un registro antiguo.
      if (oldV < 3) {
        invStore.openCursor().onsuccess = (ev) => {
          const cur = ev.target.result;
          if (!cur) return;
          const v = cur.value;
          if (v.costoCompra === undefined) v.costoCompra = 0;
          if (v.precioVenta === undefined) v.precioVenta = v.precio || 0;
          if (v.stockMinimo === undefined) v.stockMinimo = 3;
          if (v.codigoBarras === undefined) v.codigoBarras = "";
          if (v.publicarEnWeb === undefined) v.publicarEnWeb = false;
          if (v.categoriaId === undefined) v.categoriaId = null;
          cur.update(v);
          cur.continue();
        };
        ordenesStore.openCursor().onsuccess = (ev) => {
          const cur = ev.target.result;
          if (!cur) return;
          const v = cur.value;
          if (v.metodoPago === undefined) v.metodoPago = null;
          if (v.margen === undefined) v.margen = null;
          cur.update(v);
          cur.continue();
        };
      }
      /* v6 · COSTO HISTÓRICO.
         Hasta la v5 ni las ventas ni los créditos guardaban a cuánto había
         costado el repuesto: la utilidad se recalculaba con el costo de HOY, así
         que subir el precio de compra cambiaba hacia atrás la ganancia de ventas
         ya cerradas, y borrar el repuesto la inflaba a costo cero.
         Aquí se congela en cada renglón el costo actual como mejor estimación
         disponible, marcado con costoEstimado:true para no presentarlo como si
         fuera el costo real de aquel día. De aquí en adelante se guarda en el
         momento de la venta y ya es exacto. */
      if (oldV < 6 && oldV > 0) {
        const costos = {};
        invStore.openCursor().onsuccess = (ev) => {
          const cur = ev.target.result;
          if (cur) { costos[cur.value.id] = cur.value.costoCompra || 0; cur.continue(); return; }
          // ya se leyeron todos los costos: ahora se sellan las ventas y créditos
          const sellar = (store) => {
            if (!d.objectStoreNames.contains(store)) return;
            t.objectStore(store).openCursor().onsuccess = (e2) => {
              const c2 = e2.target.result;
              if (!c2) return;
              const reg = c2.value;
              let tocado = false;
              (reg.items || []).forEach((it) => {
                if (it.costoUnitario === undefined) {
                  it.costoUnitario = it.inventarioId ? (costos[it.inventarioId] || 0) : 0;
                  it.costoEstimado = true;
                  tocado = true;
                }
              });
              if (tocado) c2.update(reg);
              c2.continue();
            };
          };
          sellar("ventas_rapidas");
          sellar("creditos");
          ordenesStore.openCursor().onsuccess = (e3) => {
            const c3 = e3.target.result;
            if (!c3) return;
            const o = c3.value;
            let tocado = false;
            (o.items || []).forEach((it) => {
              if (it.costoUnitario === undefined) {
                it.costoUnitario = it.origenInventarioId ? (costos[it.origenInventarioId] || 0) : 0;
                it.costoEstimado = true;
                tocado = true;
              }
            });
            if (tocado) c3.update(o);
            c3.continue();
          };
        };
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function tx(store, mode = "readonly") { return db.transaction(store, mode).objectStore(store); }

/* ---------------- adaptador de datos ----------------
   Las 9 secciones del sistema piden y guardan todo a través de DB.*, nunca
   tocan IndexedDB directo. El día que se conecte una base de datos real
   (Supabase), solo hay que reescribir estos 5 métodos — el resto de la app
   no cambia ni una línea.
   Las transacciones atómicas de varias tablas a la vez (venta rápida, cierre
   de caja) siguen usando db.transaction([...]) directo donde ya estaban:
   pasarlas por aquí una fila a la vez les haría perder la atomicidad.

   SYNC-5 sumó 5 entidades (clientes, motos, citas, categorias_inv,
   cotizaciones); SYNC-6 sumó "ordenes" (mapper distinto por producto — ver la
   cabecera de sync-mappers.js); SYNC-7A suma "inventario" (SOLO el maestro:
   `cantidad` nunca viaja por get/save, ver sync-mappers.js y
   guardarSincronizado() más abajo). Con el motor de sincronización activo (ver
   prepararModoNube más abajo), get/getAll/save/delete de esas 7 se desvían a
   `syncBd`/`syncMotor` (entimotors_sync); el resto (ventas_rapidas, dinero,
   movimientos de caja) sigue exactamente igual, byte por byte, contra
   entimotors_os_demo — eso es SYNC-7B. */
const ENTIDADES_SYNC = ["clientes", "motos", "citas", "categorias_inv", "inventario", "cotizaciones", "ordenes",
  "ventas_rapidas", "creditos", "caja_movimientos"];
/* SYNC-7B: dinero en modo nube = SOLO LECTURA por DB.*. Se escribe únicamente por las RPC transaccionales
   (sync-finanzas.js). Nunca hard-delete ni edición directa: se corrige con reversos. */
const ENTIDADES_FINANCIERAS = ["ventas_rapidas", "creditos", "caja_movimientos"];
let syncFin = null;
let syncRest = null;   // SYNC-10: el mismo cliente REST del motor (token, refresco, clasificación) para el importador 3.13
let syncBd = null;
let syncMotor = null;
function modoNubeActivo(store) {
  return !!(syncMotor && syncBd) && ENTIDADES_SYNC.includes(store);
}
/* D-4 (SYNC-7A): "inventario" y "categorias_inv" son solo del administrador en modo nube (mapper.puedeEscribir,
   ver sync-mappers.js) — un único lugar de donde leer la regla, para no repetir el rol en cada botón. Sin
   sesión de nube (modoNubeActivo === false) no aplica: el Taller local sigue exactamente igual que antes. */
function puedeEscribirEntidadNube(store, op) {
  const m = window.ENTIMOTORS_SYNC_MAPPERS && window.ENTIMOTORS_SYNC_MAPPERS[store];
  if (!m || typeof m.puedeEscribir !== "function") return true;
  return m.puedeEscribir(currentUser && currentUser.rol, op || "editar");
}

function idbGetAll(store) {
  return new Promise((resolve, reject) => {
    const out = [];
    const req = tx(store).openCursor();
    req.onsuccess = (e) => {
      const cur = e.target.result;
      if (cur) { out.push(cur.value); cur.continue(); } else resolve(out);
    };
    req.onerror = () => reject(req.error);
  });
}
function idbGet(store, id) {
  return new Promise((resolve, reject) => {
    const req = tx(store).get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbSave(store, value) {
  return new Promise((resolve, reject) => {
    const req = tx(store, "readwrite").put(value);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbDelete(store, id) {
  return new Promise((resolve, reject) => {
    const req = tx(store, "readwrite").delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/* Regla de motos.km (SYNC-5, sección 5): no retroceder el kilometraje por
   accidente. Se resuelve ANTES de escribir, no en el motor (que no conoce
   reglas de negocio por campo): si el valor nuevo es menor al que ya se
   conocía para ese id local, se conserva el mayor. */
async function aplicarNoRetrocederKm(valor) {
  if (valor.id === undefined || valor.id === null || typeof valor.km !== "number") return valor;
  const previo = await syncBd.datos.get("motos", valor.id);
  if (previo && typeof previo.km === "number" && valor.km < previo.km) return { ...valor, km: previo.km };
  return valor;
}

/* cotizacion_items no es una entidad del motor (sin rev/updated_at propios:
   ver sync-mappers.js). Sus renglones se reemplazan enteros con la RPC
   idempotente sync_guardar_items_cotizacion, encolada en el MISMO outbox
   (offline-safe, con reintento) justo después de la cabecera: por orden de
   `seq` el outbox siempre manda la cabecera antes que sus renglones. */
async function guardarSincronizado(store, value) {
  // SYNC-7A: "esNuevo" se decide ANTES de escribir (igual que adentro de escribir()): un producto sin id local
  // todavía es un alta. Se captura aquí porque syncMotor.escribir() muta/asigna id sobre el objeto que devuelve,
  // no sobre `value` — y una EDICIÓN posterior del mismo repuesto ya trae `value.id` puesto, así que nunca
  // vuelve a disparar el stock de apertura (ver la cabecera de sync-mappers.js, sección INVENTARIO).
  const esAltaInventario = store === "inventario" && (value.id === undefined || value.id === null);
  const cantidadInicial = esAltaInventario ? (Number(value.cantidad) || 0) : null;
  const v = store === "motos" ? await aplicarNoRetrocederKm(value) : value;
  // 3.15 (Bloque 1A): los renglones se arman ANTES de escribir la cabecera. Un repuesto elegido del inventario viaja con el
  // uid de nube de ESE producto (nunca se deduce después por el nombre); uno manual, con inventario_id = null. Si un repuesto
  // no tuviera uid, se corta aquí y no queda una cabecera guardada sin sus renglones.
  const itemsCot = store === "cotizaciones" ? await renglonesCotizacionNube(v.items || []) : null;
  const r = await syncMotor.escribir(store, v);
  if (store === "cotizaciones" && r && r.uid) {
    await syncMotor.encolarRpc("sync_guardar_items_cotizacion", { p_cotizacion_id: r.uid, p_items: itemsCot }, { entidad: "cotizaciones", uid: r.uid });
  }
  /* SYNC-6: el mapper "ordenes" del mecánico manda columnas=[]/aCloud()={} a propósito (ver sync-mappers.js),
     así que syncMotor.escribir() de arriba ya escribió la copia LOCAL pero no empujó nada a la nube. El único
     camino de escritura del mecánico es avanzar_orden_tecnico (sync-6-mecanicos-ordenes.sql): misma RPC por
     outbox que sync_guardar_items_cotizacion arriba, offline-safe y con reintento. */
  if (store === "ordenes" && esMecanicoCuenta() && r && r.uid) {
    await encolarAvanceTecnico(r.uid, v);
  }
  /* SYNC-7A sección 6: el stock CON el que nace un repuesto entra como UN movimiento de ledger "apertura"
     (sync-7a-inventario.sql, registrar_stock_inicial) — nunca escribiendo `cantidad` por el CRUD del maestro
     (esa columna es derivada, ver sync-mappers.js). Se encola UNA sola vez (guarda esAltaInventario arriba),
     por el MISMO outbox que todo lo demás: offline-safe, y si la app se reinicia antes de que confirme, el
     reintento reutiliza el op_id que quedó guardado en la cola (idempotente por diseño, no por esta función). */
  if (esAltaInventario && r && r.uid) {
    await syncMotor.encolarRpc("registrar_stock_inicial", { p_inventario_id: r.uid, p_cantidad: cantidadInicial }, { entidad: "inventario", uid: r.uid });
  }
  return r.id;
}

/* Renglones de cotización → formato de sync_guardar_items_cotizacion. inventarioId (id local elegido en pantalla) manda;
   si el renglón bajó de la nube con un repuesto que aquí no está en caché, se conserva su inventarioUid tal cual. */
async function renglonesCotizacionNube(items) {
  // todas las búsquedas uid ← id local en UNA transacción de lectura (una por renglón costaba ~10 ms cada una)
  const uids = await syncBd.transaccion(["mapa"], "readonly", async (t) => {
    const m = [];
    for (const it of items) m.push(it.inventarioId != null ? ((await t.porIndice("mapa", "by_local", ["inventario", it.inventarioId])) || {}).uid || null : null);
    return m;
  });
  return items.map((it, i) => {
    let inv = null;
    if (it.inventarioId != null) {
      inv = uids[i];
      if (!inv) throw new Error(`El repuesto «${it.nombre}» todavía no tiene identidad en la nube: vuelve a intentarlo en unos segundos`);
    } else if (it.inventarioUid) inv = it.inventarioUid;
    // 3.15 (Bloque 2): el tipo viaja tal cual; un renglón viejo sin tipo sube sin tipo (el servidor lo deja «sin clasificar»
    // salvo que tenga producto, que es lo único que lo hace repuesto del negocio)
    return { nombre: it.nombre, cantidad: it.cantidad, precio: it.precio, inventario_id: inv, tipo: it.tipo || null };
  });
}

// Solo estos 7 campos: exactamente los que permite el trigger ordenes_mecanico_avance (fase4d) y que
// avanzar_orden_tecnico reutiliza — ver la cabecera de sync-6-mecanicos-ordenes.sql.
function esRutaFoto(v) { return typeof v === "string" && v.length > 0 && !/^data:/i.test(v); }
async function encolarAvanceTecnico(ordenUid, v) {
  /* SYNC-9: `fotos` YA NO viaja aquí. Mandar el arreglo completo de la copia local pisaba las fotos que otro
     dispositivo del mismo mecánico ya había ligado (pérdida demostrada contra la pila real). Cada foto se liga sola,
     solo-agregar, con agregar_foto_orden (flushFotosPendientes); avanzar_orden_tecnico conserva `fotos` si no viene. */
  const campos = {
    estado: v.estado,
    diagnostico: v.diagnostico ?? null,
    reparacion_notas: v.reparacionNotas ?? "",
    calidad_checklist: v.calidadChecklist ?? null,
    km_salida: v.kmSalida ?? null,
    falla: v.falla ?? "",
  };
  await syncMotor.encolarRpc("avanzar_orden_tecnico", { p_orden_id: ordenUid, p_campos: campos }, { entidad: "ordenes", uid: ordenUid });
}

/* 3.15 (Bloque 3): con sesión de NUBE, una entidad sincronizada sin su base de sync (no abrió, o el navegador la cerró) NO se lee ni
   se guarda en entimotors_os_demo: eso era guardar trabajo que nunca subiría. Se bloquea a la vista (mostrarFalloAlmacen). */
function sinAlmacenNube(store) {
  return currentUser?.origen === "supabase" && ENTIDADES_SYNC.includes(store) && (!!falloAlmacen || !modoNubeActivo(store) || !!syncBd?.cerradaPorNavegador);
}
function exigirAlmacen(store) {
  if (!sinAlmacenNube(store)) return;
  if (!falloAlmacen) mostrarFalloAlmacen({ tipo: syncBd?.cerradaPorNavegador ? "cerrada" : "no-disponible", error: null });
  throw new Error("ALMACEN_NO_DISPONIBLE: " + store);
}
/* 3.15 (Bloque 7) · LISTAS LARGAS POR TRAMOS. Con volumen (miles de órdenes, clientes, créditos o movimientos) pintar TODAS las filas de
   golpe costaba de 0,4 a 2 s por pantalla y dejaba >100 000 nodos en la página. Ahora se pintan las primeras 200 (las más recientes, en el
   mismo orden de siempre) y un botón «Mostrar más» con cuántas quedan. Totales, contadores, filtros y búsqueda siguen usando TODOS los datos:
   solo cambia cuántas filas se dibujan a la vez. Con el volumen actual del taller (decenas de filas) no cambia nada visible. */
const TRAMO_LISTA = 200;
const tramosLista = {};
function limiteLista(clave) { return tramosLista[clave] || TRAMO_LISTA; }
/** Botón «Mostrar más» (fila de tabla si `columnas`, bloque si no). Vacío si ya se ve todo. */
function verMasLista(clave, total, { columnas = 0 } = {}) {
  const quedan = total - limiteLista(clave);
  if (quedan <= 0) return "";
  const boton = `<button type="button" class="btn ghost small" data-ver-mas="${esc(clave)}">Mostrar ${Math.min(TRAMO_LISTA, quedan)} más · quedan ${quedan} de ${total}</button>`;
  return columnas ? `<tr class="fila-ver-mas"><td colspan="${columnas}" style="text-align:center; padding:0.8rem;">${boton}</td></tr>` : `<div class="fila-ver-mas" style="text-align:center; padding:0.8rem;">${boton}</div>`;
}
function conectarVerMas(contenedor, clave, repintar) {
  contenedor.querySelector(`[data-ver-mas="${CSS.escape(clave)}"]`)?.addEventListener("click", (e) => {
    e.stopPropagation();
    tramosLista[clave] = limiteLista(clave) + TRAMO_LISTA;
    repintar();
  });
}

/* 3.15 (Bloque 7) · índice en memoria para cruzar tablas dentro de UN render. Antes cada fila hacía un .find() sobre la otra tabla
   (O(filas × filas): con 2 500 órdenes y 2 500 motos, millones de comparaciones por pintada). Misma semántica que .find(x => x[campo] === v):
   si hay claves repetidas gana la PRIMERA en el orden del arreglo, y una clave vacía (null/undefined) no coincide con nada. */
function indicePor(filas, campo = "id") {
  const m = new Map();
  for (const f of filas || []) { const k = f?.[campo]; if (k != null && !m.has(k)) m.set(k, f); }
  return m;
}
const DB = {
  async getAll(store) {
    exigirAlmacen(store);
    if (modoNubeActivo(store)) return syncBd.datos.todos(store);
    return idbGetAll(store);
  },
  async get(store, id) {
    exigirAlmacen(store);
    if (modoNubeActivo(store)) return syncBd.datos.get(store, id);
    return idbGet(store, id);
  },
  /* 3.15 (Bloque 7): cuántos registros hay (lo mismo que getAll(store).length) sin copiarlos todos a memoria. */
  async count(store) {
    exigirAlmacen(store);
    if (modoNubeActivo(store)) return syncBd.datos.contar(store);
    return new Promise((resolve, reject) => { const req = tx(store).count(); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
  },
  async save(store, value) {
    exigirAlmacen(store);
    if (modoNubeActivo(store) && ENTIDADES_FINANCIERAS.includes(store)) throw new Error("FINANCIERO_SOLO_RPC: " + store + " solo se registra por su operación");
    if (modoNubeActivo(store)) {
      // D-4 (SYNC-7A) + 3.17.2 (sync-17e): quién crea/edita el maestro de inventario/categorías en modo nube.
      if (!puedeEscribirEntidadNube(store, value && value.id != null ? "editar" : "crear")) {
        bloquear(store === "inventario" ? "Solo el administrador edita el inventario" : "Solo el administrador edita las categorías");
        throw new Error("SIN_PERMISO_" + store);
      }
      return guardarSincronizado(store, value);
    }
    return idbSave(store, value);
  },
  async delete(store, id) {
    exigirAlmacen(store);
    if (modoNubeActivo(store) && ENTIDADES_FINANCIERAS.includes(store)) throw new Error("FINANCIERO_SOLO_RPC: el dinero no se borra, se revierte");
    if (modoNubeActivo(store)) {
      if (!puedeEscribirEntidadNube(store, "borrar")) {
        bloquear(store === "inventario" ? "Solo el administrador borra productos" : "Solo el administrador borra categorías");
        throw new Error("SIN_PERMISO_" + store);
      }
      /* SYNC-6 sección 15: borrar una orden con seguridad (revertir stock si algo salió, RPC transaccional
         en vez de DB.delete directo) es de SYNC-7B. Mientras tanto se mantiene exactamente el mismo alcance
         de ANTES de SYNC-6: un borrado local nada más — nunca toca la nube ni pasa por el outbox. Sin este
         caso especial, el borrado genérico intentaría un soft-delete contra `ordenes` con una columna
         (deleted_at) que authenticated no tiene concedida (SYNC-2) y sync-engine.js RESTAURARÍA el registro
         local en cuanto la nube lo rechazara — el botón de "Eliminar" del Taller parecería no funcionar. */
      if (store === "ordenes") { await syncBd.transaccion(["ordenes"], "readwrite", (t) => t.borrar("ordenes", id)); return; }
      await syncMotor.escribir(store, { id }, { borrar: true }); return;
    }
    return idbDelete(store, id);
  },
  clear(store) {
    return new Promise((resolve, reject) => {
      const req = tx(store, "readwrite").clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  },
};

/* Arma (o desarma) el motor de sincronización para la sesión que acaba de
   entrar. Se llama DESPUÉS de abrir la base local de siempre y ANTES de la
   primera lectura (DB.getAll("clientes")) para que el bootstrap de un
   dispositivo nuevo (SYNC-5 sección 10) ya tenga los datos de la nube
   cuando la app decide si mostrar el selector demo/blanco.
   Nunca lanza: sin Supabase configurado, sin ENTIMOTORS_SYNC.enabled o sin
   red, la app sigue funcionando 100% local como siempre (mismo espíritu que
   supabase-client.js). */
/* 3.15 (Bloque 7): puesta al día del arranque en segundo plano (ver prepararModoNube). null = no hay ninguna en curso. */
let descargaArranque = null;
/** Para quien necesite esperar a que el Taller esté al día con la nube después de abrir (p. ej. las pruebas). */
function esperarDescargaArranque() { return descargaArranque || Promise.resolve(); }
/* Acciones que DECIDEN con lo guardado en el dispositivo si algo ya se hizo (¿esta cotización ya es una orden?, ¿esta cita ya tiene
   su orden?) esperan a que termine la puesta al día del arranque — son segundos y solo justo después de abrir. Mirar la app no espera.
   Sin esto, reintentar enseguida una aceptación cuya respuesta se perdió diría «creada» en vez de «ya es la orden» (nunca duplica: la
   operación es idempotente; es para decir la verdad y abrir lo que ya existe). */
async function alDiaParaDecidir() {
  if (!descargaArranque) return;
  toast("Actualizando con la nube… un momento");
  await esperarDescargaArranque();
}
async function alTerminarDescargaArranque() {
  programarChipNube();
  if (!currentUser || esMecanicoCuenta()) return;
  /* Se repinta lo que está a la vista con lo recién bajado, salvo que la persona esté escribiendo en esa pantalla o haya un modal
     abierto (no se le mueve el formulario debajo de los dedos: lo verá al volver a entrar). */
  const vista = document.querySelector(".view.active")?.id?.replace(/^view-/, "");
  const escribiendo = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (!vista || escribiendo || document.querySelector(".modal-bg.active")) return;
  try { if (renderByView[vista]) await renderByView[vista](); } catch (e) { /* se verá al navegar */ }
}
let generacionSesion = 0;   // 3.15 (Bloque 8): cambia con cada sesión; lo que termina en segundo plano de una sesión anterior no toca la actual
async function prepararModoNube(session) {
  generacionSesion++;
  syncMotor = null; syncBd = null; syncFin = null; syncRest = null;
  /* 3.15 (Bloque 8 · R7 de b8-realtime-estres): un fallo del almacén es de la sesión ANTERIOR. Una puesta al día que terminaba durante el
     cambio de usuario (con syncBd momentáneamente nulo) lo marcaba y la sesión NUEVA arrancaba con «almacén no disponible» (falso). Si
     la base de la nueva sesión no abre, se vuelve a marcar abajo. */
  falloAlmacen = null;
  if (!session || session.origen !== "supabase" || session.activo === false) return;
  if (!window.SyncDB || !window.SyncEngine || !window.SyncRest || !window.ENTIMOTORS_SYNC_MAPPERS) return;
  if (!window.SupabaseCliente || !SupabaseCliente.estado().activo) return;

  window.ENTIMOTORS_SYNC = { enabled: true };
  /* 3.15 (Bloque 3) · FAIL CLOSED. Hasta 3.14.1, si la base local de sincronización no abría, la app seguía «en modo local»
     guardando en entimotors_os_demo: datos que nunca subirían a la nube, presentados como si estuvieran protegidos. Ahora:
     reintento seguro (ocupada/pasajero) y, si sigue sin abrir o sin poder escribir, se BLOQUEA con la explicación. Nunca se
     borra ni se recrea la base. Sin Internet esto no pasa: IndexedDB abre igual y se trabaja offline como siempre. */
  const apertura = await SyncDB.abrirSeguro({ nombre: SyncDB.nombreParaSesion(session) });
  if (!apertura.ok) { syncBd = null; window.ENTIMOTORS_SYNC = { enabled: false }; falloAlmacen = apertura; return "bloqueado"; }
  syncBd = apertura.bd;
  document.getElementById("gateAlmacen")?.classList.remove("active");   // la base de ESTA sesión abrió: ningún aviso de una sesión anterior queda a la vista
  syncBd.alCerrarse(() => mostrarFalloAlmacen({ tipo: "cerrada", error: { nombre: "CerradaPorElNavegador", mensaje: "" } }));

  const rest = SyncRest.crear({
    baseUrl: window.ENTIMOTORS_SUPABASE.url, anonKey: window.ENTIMOTORS_SUPABASE.anonKey,
    getToken: () => { const s = SupabaseCliente.sesion(); return s ? s.access_token : null; },
    refrescar: renovarSesionNube,
  });
  syncRest = rest;
  syncMotor = SyncEngine.crearMotor({
    bd: syncBd, rest, mappers: window.ENTIMOTORS_SYNC_MAPPERS, orden: window.ENTIMOTORS_SYNC_ORDEN,
    sesion: () => (currentUser && currentUser.uid ? { uid: currentUser.uid } : null),
    autoenvio: true,
    // SYNC-8: antes de enviar nada con esta sesión se revalida el perfil (rol/activo); inactivo → fail closed
    validarPerfil: true,
  });
  /* SYNC-8: sesión caducada → la cola se PAUSA (nada sale como anónimo; lo pendiente se conserva) hasta un nuevo inicio
     de sesión. Cuenta desactivada → fail closed: se detiene la sincronización y se cierra la sesión (la cola queda en
     este dispositivo, sin enviarse). Cualquier cambio de la cola refresca el indicador. */
  let avisoSesion = false;
  syncMotor.onCambio((ev) => {
    if (ev.tipo === "auth-requerida" && !avisoSesion) { avisoSesion = true; toast("Tu sesión caducó: vuelve a iniciar sesión para sincronizar. Lo pendiente se conserva en este dispositivo.", "off"); }
    if (ev.tipo === "cuenta-inactiva") { syncMotor?.detener(); denegarSesion("Tu cuenta está desactivada. Habla con el administrador."); return; }
    if (ev.tipo === "rechazada" && ev.datos && !["ventas_rapidas", "creditos", "caja_movimientos", "inventario", "ordenes"].includes(ev.datos.entidad)) {
      toast(`Un cambio de «${ENTIDAD_LEGIBLE[ev.datos.entidad] || ev.datos.entidad}» no se pudo sincronizar: toca aquí para verlo en ⚠ Por revisar`, "off", abrirPorRevisar);
    }
    if (ev.tipo === "rechazada" && ev.datos?.entidad === "ordenes" && !esMecanicoCuenta()) toast("Un cambio de una orden no se pudo sincronizar: toca aquí para verlo en ⚠ Por revisar", "off", abrirPorRevisar);
    programarChipNube();
  });
  /* 3.17.3 · PEDIDO 25: lo que una versión anterior dejó detenido por un dato mal armado (kilometraje con decimales) se reenvía
     corregido, con la orden y lo que dependía de ella. Lo que no se reconoce sigue en «Por revisar» como siempre. */
  syncMotor.repararRechazadas().then((r) => {
    if (r && r.reenviadas) { toast("Se reenviaron a la nube cambios que habían quedado detenidos (kilometraje con decimales)"); programarChipNube(); }
  }).catch((e) => console.warn("[3.17.3] no se pudo revisar la cola detenida", e));
  // SYNC-7: autorización con PIN (D-7) — solo se arma con sesión de nube activa; las acciones que
  // la necesitan (ver PinUI.ACCIONES_CON_PIN) están apagadas fuera de modo nube (mismo criterio que
  // el resto de esta función).
  if (window.PinUI) window.PinUI.prepararInstancia({ sesion: () => SupabaseCliente.sesion() });
  // SYNC-7B: dinero y stock por RPC (ver sync-finanzas.js). Se arma para TODA sesión de nube a propósito: si un
  // mecánico llegara a invocar una operación de dinero, va al servidor (que la niega con 42501) y nunca cae al camino
  // local histórico de entimotors_os_demo. Las acciones con PIN además se bloquean localmente (accionAutorizada).
  if (window.SyncFinanzas) {
    syncFin = SyncFinanzas.crear({ motor: syncMotor, bd: syncBd, enLinea: () => isOnline(), autorizar: (o) => PinUI.autorizarAccion(o) });
    syncMotor.onCambio((ev) => {
      if (ev.tipo !== "rechazada" || !["ventas_rapidas", "creditos", "caja_movimientos", "inventario"].includes(ev.datos?.entidad)) return;
      // una operación que quedó en la cola (sin red) y el servidor rechazó al volver: nunca en silencio
      toast("Una operación guardada sin conexión fue rechazada: " + (ev.datos.error?.mensaje || "revisa la cola de sincronización"), "off");
    });
  }
  syncMotor.onCambio((ev) => { if (ev.tipo === "rpc-ok" && ev.datos?.rpc === "enviar_mensaje" && ev.datos.resultado?.id) recibirAviso({ e: "mensajes", id: ev.datos.resultado.id }); });
  // 3.17.0: una decisión de trabajo rápido que esperaba la red ya llegó → bajar el trabajo, la venta y su ingreso (si no, la tarjeta volvería
  // a ofrecer «Recibí el dinero» con datos viejos y la caja no tendría el ingreso hasta la próxima descarga)
  syncMotor.onCambio((ev) => {
    if (ev.tipo === "rpc-ok" && RPC_DECIDIR_TRABAJO.includes(ev.datos?.rpc)) trasDecisionEnviada(ev.datos.op_id).catch((e) => console.warn("[3.17] trabajo rápido enviado: no se pudo poner al día la pantalla", e));
  });
  // 3.17: una entrada de mercancía que esperaba la señal ya llegó → bajar la existencia de la nube (el «+N pendiente» se va)
  syncMotor.onCambio((ev) => { if ((ev.tipo === "rpc-ok" && RPC_CITAS_MEC.includes(ev.datos?.rpc)) || (ev.tipo === "rechazada" && ev.datos?.entidad === "citas" && esMecanicoCuenta())) trasCitaMecEnviada().catch((e) => console.warn("[3.17.1] cita enviada: no se pudo poner al día la pantalla", e)); });
  syncMotor.onCambio((ev) => { if (ev.tipo === "rpc-ok" && ev.datos?.rpc === "agregar_foto_taller") alConfirmarFoto(ev.datos.resultado); });
  // el trabajo rápido ya existe en la nube → su foto, que lo esperaba, puede subir
  syncMotor.onCambio((ev) => { if (ev.tipo === "rpc-ok" && ev.datos?.rpc === "registrar_trabajo_rapido") flushFotosPendientes(); });
  syncMotor.onCambio((ev) => { if (ev.tipo === "rpc-ok" && ev.datos?.rpc === "registrar_entrada_stock") trasEntradaEnviada().catch((e) => console.warn("[3.17] entrada enviada: no se pudo poner al día la pantalla", e)); });
  /* Bootstrap (SYNC-5 sección 10): con cursor vacío, pull() pagina desde el principio. Si no hay red, sigue igual — arrancar() reintentará.
     3.15 (Bloque 7) · ARRANQUE EN CALIENTE DEL TALLER: si ESTE dispositivo ya completó la descarga inicial en una sesión anterior, la app se
     pinta con lo que ya tiene guardado y la puesta al día corre en segundo plano, en el MISMO orden de siempre (descarga → ciclo del motor
     → avisos en vivo). Antes la pantalla esperaba ~13 descargas seguidas (26 viajes con su preflight): con red lenta, segundos en blanco.
     Mientras dura, el indicador dice «Actualizando con la nube…» (nunca «sincronizado») y al terminar se repinta la pantalla abierta.
     Primer arranque del dispositivo (sin descarga completa) y Mi Trabajo (el barrido de lo reasignado va ANTES de mostrar): como antes. */
  const bootstrapPrevio = session.rol !== "mecanico" && !!(await syncBd.meta.get("bootstrap").catch(() => null))?.completo;
  const ponerseAlDia = async () => {
    try { await syncMotor.pullTodo(); } catch (e) { /* sin red: se reintenta al volver a estar online */ }
    // 3.15 (Bloque 3): al abrir, lo que ya no le corresponde al mecánico (reasignado mientras la app estaba cerrada) sale de su caché
    if (session.rol === "mecanico") { for (const e of ["ordenes", "citas"]) { try { await syncMotor.barrer(e); } catch (err) { /* sin red */ } } }
    if (!syncMotor) return;   // la sesión se cerró mientras tanto
    syncMotor.arrancar({ descargaReciente: true });   // 3.15 (Bloque 7): el primer ciclo no repite la descarga que acaba de terminar
    // 3.15 (Bloque 3): avisos en tiempo real (Mi Trabajo y mensajes al instante; la descarga periódica queda de red de seguridad)
    prepararRealtime();
  };
  if (bootstrapPrevio) {
    descargaArranque = ponerseAlDia().finally(() => { descargaArranque = null; alTerminarDescargaArranque(); });
  } else await ponerseAlDia();

  if (session.rol === "mecanico" && session.perfilId) {
    /* SYNC-6 sección 9: cuando el servidor rechaza un avance técnico (orden reasignada o cerrada mientras
       el mecánico estaba desconectado), se avisa con el mensaje exacto de avanzar_orden_tecnico y se refresca
       la vista con lo último que hay en caché local — no se reabre nada por su cuenta. */
    syncMotor.onCambio((ev) => {
      if (ev.tipo !== "rechazada" || ev.datos?.entidad !== "ordenes") return;
      toast(ev.datos.error?.mensaje || "Ese cambio ya no se pudo aplicar.", "off");
      if (currentOrderId != null) openOrder(currentOrderId);
      if (document.getElementById("view-mi-trabajo")?.classList.contains("active")) renderMiTrabajo();
    });
  }
  // SYNC-6 sección 11 (3.17.1: también en el Taller): fotos tomadas sin conexión, en bd.blobs — se reintentan al abrir y al volver la red.
  flushFotosPendientes();
}

/** Sube las fotos que quedaron pendientes en bd.blobs (sin señal): evidencia del mecánico, foto de su trabajo rápido y, desde 3.17.1, las de
    avance y presupuesto del Taller. Nunca lanza: mejor esfuerzo. Una pasada a la vez; quien llega a media pasada pide otra al terminar. */
let fotosEnCurso = null, fotosOtraVez = false, fotosReintento = null;
function flushFotosPendientes() {
  if (fotosEnCurso) { fotosOtraVez = true; return fotosEnCurso; }
  fotosEnCurso = (async () => {
    let r;
    do { fotosOtraVez = false; r = await subirFotosUnaVez(); } while (fotosOtraVez);
    clearTimeout(fotosReintento);
    if (r && r.pendientes && r.detenido !== "auth" && isOnline()) fotosReintento = setTimeout(flushFotosPendientes, 30000);   // su espera creciente la lleva la cola
    return r;
  })().finally(() => { fotosEnCurso = null; });
  return fotosEnCurso;
}
window.addEventListener("online", () => { flushFotosPendientes(); });
async function subirFotosUnaVez() {
  if (!syncBd || !window.SyncFotos || !window.ENTIMOTORS_SUPABASE) return null;
  try {
    const bdFotos = syncBd;
    if (!(await SyncFotos.pendientes(bdFotos)).length) return null;
    /* SYNC-9: mismas garantías de sesión que la cola (SYNC-8): antes de subir, el motor revalida el perfil (cuenta
       inactiva → se cierra la sesión, cero subidas) y con la sesión caducada no se sube nada. */
    const f = syncMotor ? await syncMotor.flush() : null;
    if (f && (["auth", "cuenta-inactiva"].includes(f.omitido) || ["auth", "cuenta-inactiva", "perfil"].includes(f.detenido))) return { detenido: "auth" };
    const r = await SyncFotos.procesarCola({
      bd: bdFotos, baseUrl: window.ENTIMOTORS_SUPABASE.url, anonKey: window.ENTIMOTORS_SUPABASE.anonKey,
      bucket: "entimotors-taller",
      obtenerToken: () => { const s = SupabaseCliente.sesion(); return s ? s.access_token : null; },
      refrescar: renovarSesionNube,
      // 3.17.1: la foto de un trabajo rápido espera a que el trabajo salga de la cola (antes no existe en la nube y sería un rechazo)
      opPendiente: async (opId) => (await bdFotos.outbox.todos()).some((o) => o.op_id === opId),
      /* Ligar la foto: UNA operación solo-agregar por el outbox (dependencias, reintentos, pausa por sesión y
         «⚠ Por revisar» de SYNC-8), con op_id = operation_id de la foto → un reintento o un cierre a mitad nunca la
         duplica. Se llama ANTES de borrar el blob (sync-fotos.js) y la caché local la muestra ya; la nube confirma. */
      alSubirUna: async (path, registro) => {
        const { destino, uid } = registro, p_device = await bdFotos.deviceId();
        const yaEnCola = (await bdFotos.outbox.todos()).some((o) => o.op_id === registro.operation_id);
        if (!yaEnCola) {
          const [rpc, params] = destino === "trabajo_rapido" ? ["agregar_foto_trabajo_rapido", { p_id: uid, p_path: path, p_device }]
            : destino === "orden" ? ["agregar_foto_orden", { p_orden_id: uid, p_path: path, p_device }]
            : ["agregar_foto_taller", { p_orden_id: uid, p_path: path, p_destino: destino, p_device }];
          await syncMotor.encolarRpc(rpc, params, { entidad: registro.entidad, uid, op_id: registro.operation_id });
        }
        if (registro.migrada) return;   // foto vieja: su copia sigue en la orden hasta que el servidor confirme (trasFotoLigada)
        const localId = await bdFotos.mapa.localDe(uid);
        if (localId == null) return;
        await bdFotos.transaccion([registro.entidad], "readwrite", async (t) => {
          const o = await t.get(registro.entidad, localId);
          if (!o) return;
          if (destino === "trabajo_rapido") o.fotoPath = path;
          else if (destino !== "orden") FotosMigrar.agregarNube(o, destino, path);
          else if (!(o.fotos || []).includes(path)) o.fotos = (o.fotos || []).concat([path]);
          await t.put(registro.entidad, o);
        });
        if (destino === "orden" && currentOrderId === localId && document.getElementById("view-detalle")?.classList.contains("active")) openOrder(localId);
      },
    });
    // sin sesión válida la foto espera (no se pierde ni se rechaza): mismo aviso que la cola de SYNC-8
    if (r && r.detenido === "auth") toast("Tu sesión caducó: vuelve a iniciar sesión para sincronizar. Lo pendiente se conserva en este dispositivo.", "off");
    if (r && (r.subidas || r.rechazadas)) { programarChipNube(); await repintarFotosOrden(); }
    return r;
  } catch (e) { return null; /* mejor esfuerzo: se reintenta en el próximo "online" o la próxima foto */ }
}

/* ================= 3.17.1 · FOTOS DEL TALLER EN LA NUBE =================
   Con cuenta de nube, una foto nueva de la orden o del presupuesto ya no se guarda en base64 en el teléfono: se comprime, entra a la cola
   y se ve al momento desde su Blob con la marca «Subiendo…»; al ligarse (agregar_foto_taller) llega a todos los dispositivos por
   fotosNube / fotosPresupuestoNube. Sin cuenta de nube (desarrollo) todo sigue en el dispositivo, como siempre. */
const fotosTallerNube = () => !!syncBd && !esMecanicoCuenta() && !!window.SyncFotos && !!window.FotosMigrar;
const fotosEnMemoria = new Map();   // ruta → Blob de una foto tomada aquí: se ve y se comparte sin esperar a la nube
let fotosSubiendo = [];             // [{ uid, destino, path }]: en camino desde ESTE dispositivo, todavía sin confirmar
let fotosQuitando = new Set();      // rutas cuya orden de quitar sigue en la cola: no se pintan aunque una descarga las traiga
async function leerFotosSubiendo() {
  if (!fotosTallerNube()) { fotosSubiendo = []; fotosQuitando = new Set(); return; }
  const cola = (await SyncFotos.pendientes(syncBd).catch(() => [])).filter((b) => b.entidad === "ordenes" && !b.migrada);
  fotosSubiendo = cola.map((b) => {
    const path = SyncFotos.rutaDe(b.destino, b.uid, b.operation_id);
    fotosEnMemoria.set(path, b.archivo);
    return { uid: b.uid, destino: b.destino, path };
  });
  // ya en Storage, pero el servidor aún no la liga: una descarga en ese momento no la trae, así que se sigue contando desde la cola
  // (las del teléfono, con uuid versión 8 de FotosMigrar.idEstable, no: su copia local sigue en la orden)
  const ops = (await syncBd.outbox.todos().catch(() => [])).filter((op) => op.estado !== "rejected");
  for (const op of ops) if (op.rpc === "agregar_foto_taller" && !/-8[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/.test(op.params.p_path)) fotosSubiendo.push({ uid: op.params.p_orden_id, destino: op.params.p_destino, path: op.params.p_path });
  fotosQuitando = new Set(ops.filter((op) => op.rpc === "quitar_foto_taller").map((op) => op.params.p_path));
  for (const k of fotosEnMemoria.keys()) { if (fotosEnMemoria.size <= 40) break; fotosEnMemoria.delete(k); }
}
const estaSubiendo = (path) => fotosSubiendo.some((f) => f.path === path);
/** Rutas de la orden en la nube para ese destino, más las que van en camino desde este dispositivo. */
function rutasDeFotos(o, destino) {
  const nube = ((destino === "presupuesto" ? o.fotosPresupuestoNube : o.fotosNube) || []).filter(esRutaFoto);
  return [...new Set([...nube, ...fotosSubiendo.filter((f) => o.uid && f.uid === o.uid && f.destino === destino).map((f) => f.path)])].filter((p) => !fotosQuitando.has(p));
}
const urlsFirmadas = new Map();   // ruta → { url, uid, vence }: la firma dura 1 h; repintar no vuelve a pedirla ni a descargar la imagen
async function urlDeFoto(path) {
  if (fotosEnMemoria.has(path)) return URL.createObjectURL(fotosEnMemoria.get(path));
  const c = urlsFirmadas.get(path);
  if (c && c.uid === currentUser?.uid && c.vence > Date.now()) return c.url;
  const url = await obtenerUrlFotoFirmada(path);
  if (url) urlsFirmadas.set(path, { url, uid: currentUser?.uid, vence: Date.now() + 50 * 60000 });
  return url;
}
/** Guarda en la cola las fotos elegidas en el Taller y las empieza a subir. Una que no se pueda comprimir se queda en el teléfono, como antes. */
async function agregarFotosTaller(ordenId, files, destino) {
  const campo = destino === "presupuesto" ? "fotosPresupuesto" : "fotos";
  const o = await DB.get("ordenes", ordenId);
  if (!fotosTallerNube() || !o?.uid) {
    const urls = await Promise.all(files.map(fotoLocal));
    await updateOrder(ordenId, (x) => { x[campo] = (x[campo] || []).concat(urls); });
    return;
  }
  for (const file of files) {
    let blob = null;
    try { blob = (await SyncFotos.comprimir(file)).blob; } catch (e) { /* formato raro: se queda en el teléfono */ }
    if (blob) await SyncFotos.encolar(syncBd, { ordenUid: o.uid, blob, destino });
    else { const url = await fileToDataUrl(file); await updateOrder(ordenId, (x) => { x[campo] = (x[campo] || []).concat([url]); }); }
  }
  flushFotosPendientes();
}
/** Repinta SOLO las fotos de la orden abierta (lo que se esté escribiendo en la pantalla no se toca). Si llega otro repintado, manda el último. */
let turnoFotos = 0;
async function repintarFotosOrden() {
  if (esMecanicoCuenta() || currentOrderId == null || !document.getElementById("view-detalle")?.classList.contains("active")) return;
  const turno = ++turnoFotos, o = await DB.get("ordenes", currentOrderId);
  if (turno !== turnoFotos || !o || !currentOrderCache || currentOrderCache.o.id !== o.id) return;
  for (const c of ["fotos", "fotosNube", "fotosPresupuesto", "fotosPresupuestoNube"]) currentOrderCache.o[c] = o[c];
  await renderDetalleFotos(o);
  const caja = document.getElementById("presupuestoFotos");
  if (caja && turno === turnoFotos && currentOrderId === o.id) { caja.outerHTML = htmlFotosPresupuesto(o); conectarFotosPresupuesto(o); }
}
async function quitarFotoNube(o, destino, path) {
  if (!esAdmin()) { bloquear("Solo el administrador quita fotos ya subidas"); return; }
  if (!(await showConfirm("La foto deja de verse en la orden en todos los dispositivos.", { titulo: "¿Quitar la foto?", textoOk: "Quitar" }))) return;
  await syncMotor.encolarRpc("quitar_foto_taller", { p_orden_id: o.uid, p_path: path, p_destino: destino, p_device: await syncBd.deviceId() }, { entidad: "ordenes", uid: o.uid });
  await cambiarFotosLocal(o.id, (x) => FotosMigrar.quitarNube(x, destino, path));
  await repintarFotosOrden();
}
/** Cambia en la copia local de la orden solo sus listas de fotos (nada de esto sube por el CRUD). */
function cambiarFotosLocal(ordenId, fn) {
  return syncBd.transaccion(["ordenes"], "readwrite", async (t) => { const x = await t.get("ordenes", ordenId); if (x) { fn(x); await t.put("ordenes", x); } });
}
/* El servidor confirmó una foto: si era una de las guardadas en el teléfono, se cambia su copia por la ruta (y conserva la marca «ya enviada»). */
async function trasFotoLigada(r) {
  if (!r?.orden_id || !r.path || !fotosTallerNube()) return;
  const id = await syncBd.mapa.localDe(r.orden_id), o = id == null ? null : await DB.get("ordenes", id);
  if (!o) return;
  let vieja = null;
  for (const f of FotosMigrar.fotosLocalesPendientes([o])) if (f.destino === r.destino && r.path.endsWith("/" + (await FotosMigrar.idEstable(f)) + ".jpg")) vieja = f.dataUrl;
  if (vieja) {
    const llave = r.destino === "presupuesto" ? llaveFotosPresupuesto(o) : llaveFotosAvance(o), enviadas = FotosAvance.enviadasDe(llave);
    if (enviadas.includes(FotosAvance.claveFoto(vieja))) FotosAvance.guardar(llave, FotosAvance.marcar(enviadas, [r.path]));
  }
  await cambiarFotosLocal(id, (x) => FotosMigrar.cambiarPorNube(x, r.destino, vieja, r.path));   // sin copia vieja, solo asegura la ruta
  await repintarFotosOrden();
  if (vieja && document.getElementById("view-ajustes")?.classList.contains("active") && !document.getElementById("btnSubirFotosLocales").disabled) await pintarFotosLocales();
}

/* ---- Ajustes · «Subir a la nube las fotos de este teléfono (N)» ----
   De a 5 para no llenar el teléfono con copias. Cada foto lleva un id que sale de su contenido (FotosMigrar.idEstable): repetir, tocar dos
   veces o cerrar a la mitad nunca la duplica. Lo que no llegue a confirmarse se queda en el teléfono y el contador lo sigue diciendo. */
async function pintarFotosLocales() {
  const card = document.getElementById("cardFotosLocales");
  const n = fotosTallerNube() ? FotosMigrar.fotosLocalesPendientes(await DB.getAll("ordenes")).length : 0;
  card.style.display = n ? "" : "none";
  document.getElementById("fotosLocalesTexto").textContent = `${n} foto${n === 1 ? "" : "s"} de órdenes ${n === 1 ? "está" : "están"} solo en este teléfono. Súbelas para verlas en los demás y no perderlas si se daña.`;
  document.getElementById("btnSubirFotosLocales").textContent = `Subir a la nube las fotos de este teléfono (${n})`;
  return n;
}
async function subirFotosLocales(alAvanzar) {
  const lista = FotosMigrar.fotosLocalesPendientes(await DB.getAll("ordenes"));
  for (let i = 0; i < lista.length; i++) {
    const f = lista[i], id = await FotosMigrar.idEstable(f), path = SyncFotos.rutaDe(f.destino, f.ordenUid, id);
    if (alAvanzar) alAvanzar(i + 1, lista.length);
    const o = await DB.get("ordenes", f.ordenId);
    if (rutasDeFotos(o, f.destino).includes(path)) { await trasFotoLigada({ orden_id: f.ordenUid, path, destino: f.destino }); continue; }   // ya estaba ligada
    const enCola = (await syncBd.blobs.todos()).find((b) => b.operation_id === id);
    if (enCola && enCola.estado === "rechazada") await syncBd.transaccion(["blobs"], "readwrite", (t) => t.put("blobs", { ...enCola, estado: "pendiente", intentos: 0, siguiente_en: 0 }));
    else if (!enCola && !(await syncBd.outbox.todos()).some((op) => op.op_id === id)) {
      let blob = FotosMigrar.dataUrlABlob(f.dataUrl);
      try { blob = (await SyncFotos.comprimir(blob)).blob; } catch (e) { /* se sube la original */ }
      await SyncFotos.encolar(syncBd, { ordenUid: f.ordenUid, blob, destino: f.destino, operationId: id, migrada: true });
    }
    if (i % 5 === 4 || i === lista.length - 1) {
      const r = await flushFotosPendientes();
      await syncMotor.flush();
      if (!isOnline() || r?.detenido) break;
    }
  }
}
document.getElementById("btnSubirFotosLocales")?.addEventListener("click", async (e) => {
  const btn = e.currentTarget;
  if (btn.disabled) return;
  btn.disabled = true;
  try {
    if (!isOnline()) { toast("Necesitas Internet para subir las fotos", "off"); return; }
    if (!(await showConfirm("Usa datos: mejor con Wi-Fi. Puedes seguir trabajando mientras suben.", { titulo: "¿Subir las fotos a la nube?", textoOk: "Subir" }))) return;
    await subirFotosLocales((i, n) => { btn.textContent = `Subiendo ${i} de ${n}…`; });
    // las últimas pueden ir todavía en camino: se espera su confirmación (hasta 15 s) antes de decir cuántas quedan
    for (let i = 0; i < 60 && isOnline(); i++) {
      if (!fotosTrasLigar.size && !(await syncBd.outbox.todos()).some((o) => o.rpc === "agregar_foto_taller" && o.estado !== "rejected")) break;
      await new Promise((ok) => setTimeout(ok, 250));
    }
    const quedan = await pintarFotosLocales();
    toast(quedan ? `Quedan ${quedan} foto${quedan === 1 ? "" : "s"} en este teléfono: vuelve a intentarlo con buena señal` : "Fotos subidas a la nube", quedan ? "off" : undefined);
  } catch (err) { toast("No se pudieron subir las fotos: " + (err?.message || err), "off"); } finally { btn.disabled = false; pintarFotosLocales(); }
});
const fotosTrasLigar = new Set();
function alConfirmarFoto(r) {
  const p = trasFotoLigada(r).catch((e) => console.warn("[3.17.1] foto subida: no se pudo poner al día la copia local", e)).finally(() => fotosTrasLigar.delete(p));
  fotosTrasLigar.add(p);
}
/* Cualquier foto se abre en grande al tocarla. */
document.addEventListener("click", (e) => {
  const img = e.target.closest?.("img[data-ver-foto]");
  if (!img || !img.src) return;
  document.getElementById("modalFotoImg").src = img.src;
  document.getElementById("modalFoto").classList.add("active");
});
document.getElementById("btnCerrarFoto")?.addEventListener("click", () => document.getElementById("modalFoto").classList.remove("active"));

/* ================= 3.15 · BLOQUE 3 · ALMACENAMIENTO LOCAL: FALLO A LA VISTA =================
   Nunca se confunde con «sin Internet» (eso sigue funcionando offline). Se detiene lo que podría escribir, se explica y se
   ofrece reintentar/reabrir. Nada se borra, recrea ni limpia. */
let falloAlmacen = null;
const TEXTO_FALLO_ALMACEN = {
  ocupada: "Otra pestaña o ventana de ENTIMOTORS está usando el almacenamiento de este dispositivo. Ciérrala y toca «Reintentar».",
  llena: "El dispositivo se quedó sin espacio para guardar. Libera espacio y toca «Reintentar».",
  version: "Este dispositivo tiene datos guardados por una versión MÁS NUEVA de ENTIMOTORS. Actualiza la aplicación antes de seguir.",
  "no-disponible": "El navegador no deja abrir o escribir el almacenamiento de ENTIMOTORS en este dispositivo (puede estar dañado, desactivado o en modo privado).",
  cerrada: "El navegador cerró el almacenamiento de ENTIMOTORS mientras trabajabas (por ejemplo, al borrar los datos del sitio o por falta de espacio).",
};
function mostrarFalloAlmacen(info) {
  falloAlmacen = info || { tipo: "no-disponible" };
  try { syncMotor?.detener(); } catch (e) { /* ya */ }
  detenerRealtime();
  document.getElementById("shell")?.classList.remove("active");
  document.getElementById("gateModo")?.classList.remove("active");
  const txt = document.getElementById("gateAlmacenTexto");
  if (txt) txt.textContent = TEXTO_FALLO_ALMACEN[falloAlmacen.tipo] || TEXTO_FALLO_ALMACEN["no-disponible"];
  const det = document.getElementById("gateAlmacenDetalle");
  const e = falloAlmacen.error;
  if (det) det.textContent = e ? `Detalle técnico: ${e.nombre || ""}${e.mensaje ? " — " + e.mensaje : ""}` : "";
  document.getElementById("gateAlmacen")?.classList.add("active");
}
document.getElementById("btnAlmacenReintentar")?.addEventListener("click", async () => {
  const btn = document.getElementById("btnAlmacenReintentar");
  btn.disabled = true;
  try {
    // se comprueba de verdad (abrir + escribir) antes de volver a entrar; si sigue igual, se dice por qué
    const r = await SyncDB.abrirSeguro({ nombre: SyncDB.nombreParaSesion(currentUser || {}), esperasMs: [300, 900] });
    if (!r.ok) { mostrarFalloAlmacen(r); toast("El almacenamiento sigue sin estar disponible. No se borró nada.", "off"); return; }
    r.bd.cerrar();
    location.reload();   // arranque limpio: la cola pendiente vive en la base y se retoma tal cual
  } finally { btn.disabled = false; }
});
document.getElementById("btnAlmacenRecargar")?.addEventListener("click", () => location.reload());

/* ================= 3.15 · BLOQUE 3 · AVISOS EN TIEMPO REAL =================
   Una conexión Realtime por dispositivo (sync-realtime.js). El aviso NO trae datos: se pide solo ese registro (pullUno, bajo RLS)
   o, para un aviso de tabla del Taller, lo nuevo de esa entidad con su cursor. Con avisos conectados, la descarga periódica pasa a
   ser una red de seguridad cada 5 min; sin ellos (sin red, bloqueados), vuelve a los 30 s de siempre. */
let syncRt = null, rtEstado = "apagado";
const RT_INTERVALO_CONECTADO_MS = 5 * 60000, RT_INTERVALO_SIN_AVISOS_MS = 30000;
// tabla de la nube → entidad local que la contiene (los renglones viajan dentro de su cabecera)
const TABLA_A_ENTIDAD = { clientes: "clientes", motos: "motos", citas: "citas", categorias_inv: "categorias_inv", inventario: "inventario",
  cotizaciones: "cotizaciones", cotizacion_items: "cotizaciones", ordenes: "ordenes", orden_items: "ordenes", ventas: "ventas_rapidas",
  creditos: "creditos", abonos: "creditos", caja_movimientos: "caja_movimientos", mensajes: "mensajes" };
function temasRealtime() {
  if (esMecanicoCuenta()) return ["mt:" + currentUser.perfilId];
  if (esAdmin()) return ["taller", "admin"];
  if (esCajero()) return ["taller"];
  return [];
}
function rtOnline() { syncRt?.reintentar(); }
function rtOffline() { syncRt?.pausar(); }
function rtVisible() {
  if (document.visibilityState !== "visible" || !syncRt) return;
  syncRt.reintentar();
  comprobarCuentaPropia("volver");   // al volver a la app (el aviso pudo llegar con el teléfono dormido)
  if (esMecanicoCuenta()) ponerAlDia("reabrir");
}
function detenerRealtime() {
  clearTimeout(window.__rtPuestaAlDia);
  if (!syncRt) return;
  syncRt.cerrar(); syncRt = null; rtEstado = "apagado";
  window.removeEventListener("online", rtOnline); window.removeEventListener("offline", rtOffline);
  document.removeEventListener("visibilitychange", rtVisible);
}
function prepararRealtime() {
  detenerRealtime();
  if (!window.SyncRealtime || !syncMotor || !window.ENTIMOTORS_SUPABASE?.url || !("WebSocket" in window)) return;
  const temas = temasRealtime();
  if (!temas.length) return;
  syncRt = SyncRealtime.crear({
    url: window.ENTIMOTORS_SUPABASE.url, apiKey: window.ENTIMOTORS_SUPABASE.anonKey, temas,
    getToken: () => { const s = SupabaseCliente.sesion(); return s ? s.access_token : null; },
    alAviso: recibirAviso,
    alEstado: (e) => {
      rtEstado = e;
      if (e === "sin-acceso") comprobarCuentaPropia("canal-rechazado");   // el canal lo niega RLS: ¿seguimos activos?
      syncMotor?.ajustarIntervalo(e === "conectado" ? RT_INTERVALO_CONECTADO_MS : RT_INTERVALO_SIN_AVISOS_MS);
      pintarEstadoVivo();
    },
    // al RE-conectar (se cortó la red, el teléfono durmió): lo que pasó mientras tanto se baja una vez y se concilia
    alConectado: (reconexion) => {
      if (reconexion) { ponerAlDia("reconexion"); comprobarCuentaPropia("reconexion"); return; }
      /* 3.15 (Bloque 8 · caso Y) · Realtime activa el «broadcast desde la base» del proyecto con el PRIMER join privado y tarda ~6–10 s en
         empezar a entregar (medido: b8-realtime-y); lo que se avisa en esa ventana no llega nunca (Realtime no lo reenvía), aunque el
         canal diga «ok». Por eso, tras la PRIMERA conexión, una puesta al día y una comprobación de la cuenta pasada esa ventana: lo
         ocurrido mientras tanto aparece en segundos y no al siguiente ciclo periódico. */
      clearTimeout(window.__rtPuestaAlDia);
      window.__rtPuestaAlDia = setTimeout(() => { if (!syncMotor) return; ponerAlDia("tras-activar-realtime"); comprobarCuentaPropia("tras-activar-realtime"); }, RT_VENTANA_ACTIVACION_MS);
    },
  });
  window.addEventListener("online", rtOnline); window.addEventListener("offline", rtOffline);
  document.addEventListener("visibilitychange", rtVisible);
  syncRt.conectar();
}
function pintarEstadoVivo() {
  const txt = rtEstado === "conectado" ? "● En vivo: lo que te asignen aparece solo."
    : !isOnline() ? "Sin conexión: trabajas con lo guardado; lo nuevo llega al volver la red."
    : rtEstado === "sin-sesion" || rtEstado === "sin-acceso" ? "Vuelve a iniciar sesión para recibir avisos al instante."
    : "Conectando… (mientras tanto se revisa cada 30 s).";
  ["miTrabajoVivo", "mensajesVivo"].forEach((id) => { const el = document.getElementById(id); if (el) { el.textContent = txt; el.dataset.estado = rtEstado; } });
}
let ponerAlDiaEnCurso = null;
async function ponerAlDia(motivo) {
  if (!syncMotor || ponerAlDiaEnCurso) return ponerAlDiaEnCurso;
  const gen = generacionSesion;
  ponerAlDiaEnCurso = (async () => {
    try {
      // al reconectar y tras la ventana de activación de Realtime (caso Y): lo nuevo se BAJA (barrer solo quita lo que ya no corresponde)
      if (motivo === "reconexion" || motivo === "tras-activar-realtime") await syncMotor.sincronizar();
      if (esMecanicoCuenta()) for (const e of ["ordenes", "citas"]) await syncMotor.barrer(e);
    } catch (e) { /* sin red: la red de seguridad lo reintenta */ }
    if (gen !== generacionSesion || !syncBd) return;   // la sesión cambió mientras tanto: no se pinta nada de la anterior
    await alCambiosRemotos([{ ent: "*" }]);
  })().finally(() => { ponerAlDiaEnCurso = null; });
  return ponerAlDiaEnCurso;
}
const avisosCola = new Map();
let avisosT = null, avisosCorriendo = false;
/* 3.15 (Bloque 4) · CUENTA ELIMINADA/DESACTIVADA. El aviso solo dice «la cuenta X cambió»: se comprueba el perfil propio con el servidor
   (nunca se cree al aviso) y, si ya no está activo, se corta todo en ESTE dispositivo: realtime, motor, sesión. Los datos del negocio que
   hay en el dispositivo no se borran (la cola pendiente queda sin enviar, a la vista del administrador si vuelve a entrar alguien). */
let comprobandoCuenta = null;
/* 3.15 (Checkpoint 8A) · Renovar la sesión para la sincronización, las fotos y las autorizaciones, por la PUERTA ÚNICA de auth.js
   (que decide si se sale: solo con evidencia de Auth). Devuelve lo que entienden sync-rest y sync-fotos:
   true = renovó · "temporal" = red o servidor (la sesión sigue) · "cuenta-desactivada" = Auth lo confirmó · false = sesión rechazada. */
function renovarSesionNube() {
  const p = window.Auth?.renovar ? Auth.renovar() : SupabaseCliente.refrescarSesion();
  return Promise.resolve(p).then((r) => {
    if (r?.ok) return true;
    const clase = r?.clase || SupabaseCliente.clasificarFallo?.(r);
    if (clase === "cuenta-desactivada") return "cuenta-desactivada";
    return clase === "transporte" || clase === "servidor-temporal" ? "temporal" : false;
  }, () => "temporal");
}
const RT_VENTANA_ACTIVACION_MS = 12000;   // ver alConectado (caso Y)
async function comprobarCuentaPropia(motivo) {
  if (!syncRest || !currentUser?.uid || comprobandoCuenta) return comprobandoCuenta;
  comprobandoCuenta = (async () => {
    try {
      /* 3.15 (Bloque 8): la lectura solo es EVIDENCIA si la hizo la MISMA persona. Si mientras tanto se cambió de usuario (o la sesión
         activa es de otra cuenta), la RLS oculta el perfil ajeno y eso NO es una baja (antes: falso «cuenta eliminada» en un cambio de
         usuario; visto en b8-realtime-estres R7). */
      const uid = currentUser.uid, rest = syncRest;
      const subDeLaSesion = () => { try { const t = SupabaseCliente.sesion()?.access_token; return t ? JSON.parse(atob(t.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub || null : null; } catch (e) { return null; } };
      if (subDeLaSesion() && subDeLaSesion() !== uid) return false;
      const r = await rest.seleccionar("perfiles", { select: "id,activo", filtros: [["id", "eq", uid]], limite: 1 });
      if (currentUser?.uid !== uid || syncRest !== rest || (subDeLaSesion() && subDeLaSesion() !== uid)) return false;
      const p = r.ok && Array.isArray(r.datos) ? r.datos[0] : null;
      // sin fila (RLS la oculta a un perfil desactivado/eliminado) o inactiva → fuera; error de red → se deja para la próxima
      if (r.ok && (!p || p.activo === false)) { cerrarPorCuentaEliminada(); return true; }
      /* 3.15 (Checkpoint 8A): «cuenta eliminada o desactivada» SOLO con evidencia POSITIVA del servidor: el perfil, leído con un token
         VÁLIDO, no está o está inactivo (arriba), o Auth contestó user_banned al renovar. Un corte de red, un tiempo agotado o un
         servidor caído NO son una baja (sync-rest los devuelve como «red»). Una sesión rechazada (revocada) la cierra auth.js con
         su propio aviso («tu sesión terminó»), no con este. */
      if (!r.ok && r.codigo === "CUENTA_DESACTIVADA") { cerrarPorCuentaEliminada(); return true; }
    } catch (e) { /* sin red: se vuelve a comprobar al reconectar */ }
    return false;
  })().finally(() => { comprobandoCuenta = null; });
  return comprobandoCuenta;
}
function cerrarPorCuentaEliminada() {
  try { detenerRealtime(); } catch (e) { /* ya */ }
  try { syncMotor?.detener(); } catch (e) { /* ya */ }
  window.ENTIMOTORS_SYNC = { enabled: false };
  denegarSesion("Tu cuenta fue eliminada o desactivada por el administrador: ya no tienes acceso a ENTIMOTORS. Si es un error, habla con el administrador.");
}
function recibirAviso(a) {
  if (a?.e === "cuenta") { if (a.id && currentUser && (a.id === currentUser.uid || a.id === currentUser.perfilId)) comprobarCuentaPropia("aviso"); return; }
  const ent = TABLA_A_ENTIDAD[a?.e];
  if (!ent || !window.ENTIMOTORS_SYNC_MAPPERS?.[ent] || !(window.ENTIMOTORS_SYNC_ORDEN || []).includes(ent)) return;
  if (!avisosCola.has(ent)) avisosCola.set(ent, new Set());
  avisosCola.get(ent).add(a.todo || !a.id ? "*" : a.id);   // «todo» = aviso de tabla (el id que traiga NO es de un registro)
  if (!avisosT) avisosT = setTimeout(procesarAvisos, 120);   // junta los avisos de una misma operación
}
async function procesarAvisos() {
  avisosT = null;
  if (avisosCorriendo) { avisosT = setTimeout(procesarAvisos, 150); return; }
  if (!syncMotor || !syncBd) { avisosCola.clear(); return; }
  avisosCorriendo = true;
  const orden = window.ENTIMOTORS_SYNC_ORDEN || [];
  const lote = [...avisosCola.entries()].sort((a, b) => orden.indexOf(a[0]) - orden.indexOf(b[0]));
  avisosCola.clear();
  const cambios = [];
  try {
    for (const [ent, ids] of lote) {
      const m = window.ENTIMOTORS_SYNC_MAPPERS[ent];
      if (ids.has("*") || ids.size > 25) { await syncMotor.pull(ent); cambios.push({ ent }); continue; }
      for (const uid of ids) {
        const existia = !!(await syncBd.datos.porUid(m.store, uid));
        const r = await syncMotor.pullUno(ent, uid);
        if (r && r.ok) cambios.push({ ent, uid, estado: r.estado, nuevo: !existia && r.estado === "actualizado" });
      }
    }
  } catch (e) { /* sin red: la red de seguridad lo reintenta */ }
  finally { avisosCorriendo = false; }
  await alCambiosRemotos(cambios);
}
/* Qué se ve cuando llega algo: la pantalla que está abierta se repinta (sin tocar lo que la persona está escribiendo). */
async function alCambiosRemotos(cambios) {
  // 3.15 (Bloque 8): sin almacén de sesión (cambio de usuario en curso) no se repinta nada: la sesión nueva se pinta sola al arrancar.
  // Antes, un aviso o una puesta al día que llegaba en ese momento leía sin almacén y dejaba marcado «almacén no disponible» (falso).
  if (window.ENTIMOTORS_SYNC?.enabled !== false && currentUser?.origen === "supabase" && !syncBd) return;
  programarChipNube();
  await pintarBadgeMensajes();
  if (esMecanicoCuenta()) {
    if (cambios.some((c) => c.ent === "mensajes" && c.nuevo)) await avisarMensajeNuevo();
    if (cambios.some((c) => c.ent === "ordenes" && c.nuevo)) toast("Te asignaron un trabajo nuevo");
    if (currentOrderId != null && document.getElementById("view-detalle")?.classList.contains("active")) {
      const uid = await syncBd.mapa.uidDe("ordenes", currentOrderId);
      const c = cambios.find((x) => x.ent === "ordenes" && x.uid === uid);
      if (c && c.estado === "retirado") { toast("Esa orden ya no está asignada a ti", "off"); currentOrderId = null; showView("mi-trabajo"); await renderMiTrabajo(); return; }
      const escribiendo = document.activeElement && document.getElementById("view-detalle").contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
      if (c && c.estado === "actualizado") { if (!escribiendo) openOrder(currentOrderId); else toast("Esta orden cambió en la nube: se actualizará al terminar"); }
    }
    if (document.getElementById("view-mi-trabajo")?.classList.contains("active")) await renderMiTrabajo();
    return;
  }
  if (document.getElementById("view-mensajes")?.classList.contains("active") && cambios.some((c) => c.ent === "mensajes" || c.ent === "*")) await renderMensajes();
  // 3.15 (Bloque 8): con el detalle de una orden abierto, la evidencia nueva del mecánico aparece sola (solo se repintan las FOTOS:
  // lo que la persona esté escribiendo en la orden no se toca)
  if (currentOrderId != null && document.getElementById("view-detalle")?.classList.contains("active") && cambios.some((c) => c.ent === "ordenes" || c.ent === "*")) {
    await repintarFotosOrden().catch(() => {});
  }
}

/* ================= 3.15 · BLOQUE 3 · MENSAJES ADMIN → MECÁNICO =================
   Comunicación DIRIGIDA, aparte de las notas de la orden (esas siguen siendo parte de la orden). Si el mensaje trata de una orden,
   se guarda la relación (orden_id), nunca se copia texto entre una y otra. Se envía por el outbox (offline: queda «pendiente de
   envío», jamás «enviado» hasta que el servidor lo confirma) y se marca leído también por el outbox. */
const ALMACEN_MENSAJES = window.SyncDB?.ALMACEN_MENSAJES || "auditoria";
async function mensajesLocales() {
  if (!syncBd) return [];
  try { return (await syncBd.datos.todos(ALMACEN_MENSAJES)).sort((a, b) => (b.creadoEn || 0) - (a.creadoEn || 0)); } catch (e) { return []; }
}
async function opsDeMensajes() {
  if (!syncBd) return [];
  try { return (await syncBd.outbox.todos()).filter((o) => o.entidad === "mensajes"); } catch (e) { return []; }
}
function noLeido(m) { return !m.leidoEn && !m.leidoLocal && m.destinatarioId === currentUser?.perfilId; }
async function pintarBadgeMensajes() {
  const n = esMecanicoCuenta() ? (await mensajesLocales()).filter(noLeido).length : 0;
  ["miTrabajoMsgBadge", "navMiTrabajoBadge"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = n ? String(n) : ""; el.style.display = n ? "" : "none";
  });
}
async function contextoMensaje(m) {
  if (m.ordenUid) {
    const localId = await syncBd.mapa.localDe(m.ordenUid);
    const o = localId != null ? await syncBd.datos.get("ordenes", localId) : null;
    if (!o) return { texto: esMecanicoCuenta() ? "Sobre una orden que ya no está asignada a ti" : "Sobre una orden", ordenId: null };
    const moto = esMecanicoCuenta() ? `${o.motoMarca || ""} ${o.motoModelo || ""}`.trim() : "";
    const cliente = esMecanicoCuenta() ? o.clienteNombre : (o.clienteId ? (await DB.get("clientes", o.clienteId))?.nombre : "");
    return { texto: `Sobre la orden #${o.id}${moto ? " — " + moto : ""}${cliente ? " · " + cliente : ""}`, ordenId: o.id };
  }
  if (m.citaUid) {
    const localId = await syncBd.mapa.localDe(m.citaUid);
    const c = localId != null ? await syncBd.datos.get("citas", localId) : null;
    return { texto: c ? `Sobre la cita del ${FechaNegocio.dia(c.fecha)} a las ${c.hora || ""}` : "Sobre una cita", ordenId: null };
  }
  return null;
}
async function renderMensajesMiTrabajo() {
  const cont = document.getElementById("miTrabajoMensajes");
  if (!cont) return;
  const contFijos = document.getElementById("miTrabajoMensajesFijos");
  if (contFijos) contFijos.innerHTML = "";
  if (!esMecanicoCuenta()) { cont.innerHTML = ""; return; }
  const [msgs, ops] = await Promise.all([mensajesLocales(), opsDeMensajes()]);
  const mios = msgs.filter((m) => m.destinatarioId === currentUser.perfilId);
  if (!mios.length) { cont.innerHTML = `<div class="card"><p style="color:var(--text-muted); margin:0;">No tienes mensajes del administrador.</p></div>`; return; }
  // 3.16 (cambio 6): los de las últimas 36 h y los sin leer quedan FIJOS arriba de Mi Trabajo; el resto, plegado más abajo
  const { fijos, historial } = MensajesFijos.separar(mios, Date.now(), noLeido);
  // la franja de «mensaje nuevo» sobra cuando ya no queda ninguno sin leer (se marcó leído o se leyó en otro dispositivo)
  if (!mios.some(noLeido)) { const franja = document.getElementById("avisoMensajeNuevo"); if (franja) franja.style.display = "none"; }
  if (contFijos) contFijos.innerHTML = fijos.length
    ? `<h3 class="font-display" style="font-size:0.95rem; margin:0 0 0.5rem;">📌 Mensajes del administrador</h3>` + (await tarjetasMensajes(fijos, ops, "mensaje-fijo")).join("")
    : "";
  const viejos = await tarjetasMensajes(historial.slice(0, 50), ops, "");
  cont.innerHTML = viejos.length
    ? `<details><summary class="btn ghost small">Mensajes anteriores (${historial.length})</summary><div style="margin-top:0.6rem;">${viejos.join("")}</div></details>`
    : (fijos.length ? "" : `<div class="card"><p style="color:var(--text-muted); margin:0;">No tienes mensajes del administrador.</p></div>`);
  [contFijos, cont].forEach((c) => {
    if (!c) return;
    c.querySelectorAll("[data-marcar-leido]").forEach((b) => b.addEventListener("click", () => marcarMensajeLeido(Number(b.dataset.marcarLeido))));
    c.querySelectorAll("[data-abrir-orden]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openOrder(Number(a.dataset.abrirOrden)); }));
  });
}
async function tarjetasMensajes(lista, ops, clase) {
  const filas = [];
  for (const m of lista) {
    const ctx = await contextoMensaje(m);
    const confirmando = ops.some((o) => o.rpc === "marcar_mensaje_leido" && o.uid === m.uid && ["pending", "syncing"].includes(o.estado));
    const estado = m.leidoEn ? `Leído ${esc(FechaNegocio.fechaHora(m.leidoEn))}` : (m.leidoLocal || confirmando) ? "Leído · pendiente de confirmar" : "";
    filas.push(`<div class="card mensaje-mt${clase ? " " + clase : ""}${noLeido(m) ? " no-leido" : ""}" data-mensaje="${m.id}" style="margin-bottom:0.6rem;">
      <div style="display:flex; justify-content:space-between; gap:0.6rem; align-items:baseline;">
        <b>${esc(m.remitenteNombre || "Administrador")}</b>
        <span class="meta">${esc(FechaNegocio.fechaHora(m.creadoEn))}</span>
      </div>
      <div style="white-space:pre-wrap; margin:0.35rem 0;">${esc(m.texto)}</div>
      ${ctx ? `<div class="meta">${ctx.ordenId != null ? `<a href="#" data-abrir-orden="${ctx.ordenId}">${esc(ctx.texto)}</a>` : esc(ctx.texto)}</div>` : ""}
      <div class="meta" style="display:flex; justify-content:space-between; align-items:center; gap:0.5rem; margin-top:0.35rem;">
        <span>${estado}</span>
        ${noLeido(m) ? `<button type="button" class="btn small" data-marcar-leido="${m.id}">Marcar como leído</button>` : ""}
      </div>
    </div>`);
  }
  return filas;
}

/* 3.16 (cambio 6): el aviso de mensaje nuevo era un toast de 3,4 s sin el texto. Ahora es una franja arriba con el comienzo del
   mensaje, que se queda hasta que el mecánico la cierra o toca «Ver». El texto va con textContent: nunca como marcado. */
async function avisarMensajeNuevo() {
  if (!esMecanicoCuenta()) return;
  const ultimo = (await mensajesLocales()).filter(noLeido)[0];
  if (!ultimo) return;
  let el = document.getElementById("avisoMensajeNuevo");
  if (!el) {
    el = document.createElement("div");
    el.id = "avisoMensajeNuevo"; el.setAttribute("role", "status");
    el.innerHTML = `<div class="aviso-msg-cuerpo"><b>📌 Mensaje nuevo del administrador</b><span data-texto></span></div>
      <div class="aviso-msg-acciones"><button type="button" class="btn primary small" data-ver-aviso>Ver</button>
      <button type="button" class="btn ghost small" data-cerrar-aviso>Cerrar</button></div>`;
    el.querySelector("[data-cerrar-aviso]").addEventListener("click", () => { el.style.display = "none"; });
    el.querySelector("[data-ver-aviso]").addEventListener("click", async () => {
      el.style.display = "none";
      if (showView("mi-trabajo")) await renderMiTrabajo();
      document.getElementById("miTrabajoMensajesFijos")?.scrollIntoView({ block: "start" });
    });
    document.body.appendChild(el);
  }
  const texto = String(ultimo.texto || "");
  el.querySelector("[data-texto]").textContent = texto.length > 120 ? texto.slice(0, 120) + "…" : texto;
  el.style.display = "flex";
}
async function marcarMensajeLeido(localId) {
  if (!syncMotor || !esMecanicoCuenta()) return;
  const m = await syncBd.datos.get(ALMACEN_MENSAJES, localId);
  if (!m || m.leidoEn || m.leidoLocal || m.destinatarioId !== currentUser.perfilId) return;
  const ya = (await opsDeMensajes()).some((o) => o.rpc === "marcar_mensaje_leido" && o.uid === m.uid && ["pending", "syncing"].includes(o.estado));
  if (!ya) await syncMotor.encolarRpc("marcar_mensaje_leido", { p_mensaje_id: m.uid, p_device: await syncBd.deviceId() }, { entidad: "mensajes", uid: m.uid });
  // marca local provisional (se ve «leído · pendiente de confirmar»); la fecha real la pone el servidor al confirmar
  await syncBd.transaccion([ALMACEN_MENSAJES], "readwrite", async (t) => {
    const x = await t.get(ALMACEN_MENSAJES, localId);
    if (x && !x.leidoEn) { x.leidoLocal = Date.now(); await t.put(ALMACEN_MENSAJES, x); }
  });
  await renderMensajesMiTrabajo(); await pintarBadgeMensajes();
}

/* Administrador: redactar y ver el estado básico (pendiente de envío / enviado / leído / no se envió). */
let mensajeDestinoPrefijado = null;   // {destinatario, ordenUid} al abrir desde el detalle de una orden
async function renderMensajes() {
  const lista = document.getElementById("mensajesLista");
  const form = document.getElementById("mensajesForm");
  if (!lista || !form) return;
  pintarEstadoVivo();
  if (!esAdmin() || !syncMotor) {
    form.style.display = "none";
    lista.innerHTML = `<div class="card"><p style="color:var(--text-muted); margin:0;">Los mensajes al equipo necesitan la sesión del administrador en la nube.</p></div>`;
    return;
  }
  form.style.display = "";
  const sel = document.getElementById("msgDestinatario");
  const reales = await mecanicosParaMensajes();
  const activos = reales.filter((p) => p.activo !== false);
  const previo = mensajeDestinoPrefijado?.destinatario || sel.value;
  sel.innerHTML = `<option value="">Elige un mecánico…</option>` + activos.map((p) => `<option value="${esc(p.id)}">${esc(p.nombre)}</option>`).join("");
  if (previo && activos.some((p) => p.id === previo)) sel.value = previo;
  await poblarOrdenesMensaje(mensajeDestinoPrefijado?.ordenUid || null);
  mensajeDestinoPrefijado = null;

  const nombres = {}; reales.forEach((p) => { nombres[p.id] = p.nombre; });
  const [msgs, ops] = await Promise.all([mensajesLocales(), opsDeMensajes()]);
  if (!msgs.length) { lista.innerHTML = `<div class="card"><p style="color:var(--text-muted); margin:0;">Todavía no has enviado mensajes.</p></div>`; return; }
  const filas = [];
  for (const m of msgs.slice(0, 100)) {
    const op = ops.find((o) => o.rpc === "enviar_mensaje" && o.uid === m.uid);
    let estado, clase = "";
    if (op && op.estado === "rejected") { estado = `No se envió: ${esc(op.error?.mensaje || "rechazado")}`; clase = "due"; }
    else if (op || !m.enviado) { estado = "Pendiente de envío"; clase = "soon"; }
    else if (m.leidoEn) { estado = `Leído ${esc(FechaNegocio.fechaHora(m.leidoEn))}`; clase = "ok"; }
    else estado = "Enviado · sin leer";
    const ctx = await contextoMensaje(m);
    filas.push(`<div class="card" style="margin-bottom:0.6rem;" data-mensaje-admin="${m.id}">
      <div style="display:flex; justify-content:space-between; gap:0.6rem; align-items:baseline;">
        <b>Para ${esc(nombres[m.destinatarioId] || "un mecánico")}</b>
        <span class="meta">${esc(FechaNegocio.fechaHora(m.creadoEn))}</span>
      </div>
      <div style="white-space:pre-wrap; margin:0.35rem 0;">${esc(m.texto)}</div>
      ${ctx ? `<div class="meta">${esc(ctx.texto)}</div>` : ""}
      <div class="meta" style="margin-top:0.35rem; display:flex; justify-content:space-between; gap:0.5rem; align-items:center;">
        <span class="mant-badge ${clase}" data-estado-mensaje>${estado}</span>
        ${op && op.estado === "rejected" ? `<button type="button" class="btn small ghost" data-quitar-mensaje="${m.id}" data-seq="${op.seq}">Quitar</button>` : ""}
      </div>
    </div>`);
  }
  lista.innerHTML = filas.join("");
  lista.querySelectorAll("[data-quitar-mensaje]").forEach((b) => b.addEventListener("click", async () => {
    await syncMotor.descartarRechazada(Number(b.dataset.seq));
    await syncBd.transaccion([ALMACEN_MENSAJES], "readwrite", (t) => t.borrar(ALMACEN_MENSAJES, Number(b.dataset.quitarMensaje)));
    renderMensajes(); programarChipNube();
  }));
}
/* Mecánicos a los que se puede escribir: por el MISMO cliente REST del motor (token y refresco de la sesión de nube) y, sin red, la
   última lista conocida de este dispositivo (así se puede dejar un mensaje pendiente sin conexión). El servidor revalida al enviar. */
let mecanicosMensajesEn = 0;
async function mecanicosParaMensajes() {
  const clave = "mecanicos_mensajes";
  // la vista se repinta con cada aviso de mensajes: la lista se pide como mucho una vez por minuto
  if (Date.now() - mecanicosMensajesEn < 60000) { const g = await syncBd?.meta.get(clave); if (g) return g; }
  if (syncRest && isOnline()) {
    try {
      const r = await syncRest.seleccionar("perfiles", { select: "id,nombre,activo", filtros: [["rol", "eq", "mecanico"]], orden: "nombre.asc" });
      if (r.ok && Array.isArray(r.datos)) { await syncBd.meta.set(clave, r.datos); mecanicosMensajesEn = Date.now(); return r.datos; }
    } catch (e) { /* sin red: la lista guardada */ }
  }
  try { return (await syncBd?.meta.get(clave)) || (await mecanicosRealesDisponibles()) || []; } catch (e) { return []; }
}
async function poblarOrdenesMensaje(ordenUidElegida) {
  const selO = document.getElementById("msgOrden");
  const dest = document.getElementById("msgDestinatario").value;
  const ordenes = dest ? (await DB.getAll("ordenes")).filter((o) => o.mecanicoId === dest && o.estado !== "entregado" && !o.anulada && o.uid) : [];
  const motos = ordenes.length ? await DB.getAll("motos") : [];
  const previo = ordenUidElegida || selO.value;
  const motoPorId = indicePor(motos);
  selO.innerHTML = `<option value="">Sin orden relacionada</option>` + ordenes.map((o) => {
    const mt = motoPorId.get(o.motoId);
    return `<option value="${esc(o.uid)}">#${o.id}${mt ? " — " + esc(`${mt.marca || ""} ${mt.modelo || ""}`.trim()) : ""}</option>`;
  }).join("");
  if (previo && ordenes.some((o) => o.uid === previo)) selO.value = previo;
}
document.getElementById("msgDestinatario")?.addEventListener("change", () => poblarOrdenesMensaje(null));
document.getElementById("btnMsgEnviar")?.addEventListener("click", async () => {
  if (!esAdmin() || !syncMotor) { bloquear("Solo el administrador envía mensajes"); return; }
  const dest = document.getElementById("msgDestinatario").value;
  const campo = document.getElementById("msgTexto");
  const texto = campo.value.trim();
  const ordenUid = document.getElementById("msgOrden").value || null;
  if (!dest) { toast("Elige a qué mecánico va el mensaje", "off"); return; }
  if (!texto) { toast("Escribe el mensaje", "off"); return; }
  if (texto.length > 2000) { toast("El mensaje es demasiado largo (máximo 2000 caracteres)", "off"); return; }
  const btn = document.getElementById("btnMsgEnviar");
  btn.disabled = true;
  try {
    const uid = SyncDB.uuid(), deviceId = await syncBd.deviceId();
    // copia provisional con el MISMO uid: la versión del servidor la reemplaza al confirmar (nunca se duplica)
    await syncBd.transaccion([ALMACEN_MENSAJES, "mapa"], "readwrite", async (t) => {
      const id = await t.put(ALMACEN_MENSAJES, { uid, remitenteId: currentUser.uid, remitenteNombre: currentUser.nombre || "Administrador", destinatarioId: dest, texto,
        ordenUid, citaUid: null, creadoEn: Date.now(), leidoEn: null, enviado: false, _rev: 0, _base: null, _pend: true });
      await t.put("mapa", { uid, entidad: "mensajes", local_id: id });
    });
    await syncMotor.encolarRpc("enviar_mensaje", { p_mensaje_id: uid, p_destinatario: dest, p_texto: texto, p_orden_id: ordenUid, p_cita_id: null, p_device: deviceId },
      { entidad: "mensajes", uid, crea: true });
    campo.value = "";
    toast(isOnline() ? "Mensaje en camino" : "Sin conexión: el mensaje queda pendiente y se envía solo al volver la red");
  } catch (e) { toast("No se pudo guardar el mensaje: " + (e.message || e), "off"); }
  finally { btn.disabled = false; }
  await renderMensajes();
});
/* Desde el detalle de una orden: abrir el mensaje ya dirigido a su mecánico y relacionado con ESA orden. */
async function mensajeDesdeOrden() {
  const o = currentOrderCache?.o;
  if (!o || !o.mecanicoId || !esAdmin()) return;
  mensajeDestinoPrefijado = { destinatario: o.mecanicoId, ordenUid: o.uid || null };
  if (showView("mensajes")) await renderMensajes();
  document.getElementById("msgTexto")?.focus();
}
document.getElementById("btnMensajeOrden")?.addEventListener("click", mensajeDesdeOrden);

/* ================= SYNC-7B · DINERO Y STOCK EN MODO NUBE =================
   Toda afectación de dinero o stock va por una RPC transaccional e idempotente (sync-3-rpc.sql) armada por
   sync-finanzas.js. Aquí solo se traduce la UI de siempre (ids locales) a identidades de nube (uid) y se
   refleja el resultado. El modo local (3.13 / rollback) no pasa por aquí: finanzasNube() es false. */
function finanzasNube() { return !!syncFin && modoNubeActivo("ventas_rapidas"); }
async function uidDe(entidad, idLocal) { return idLocal == null ? null : syncBd.mapa.uidDe(entidad, idLocal); }
async function bajarNube(entidades) {
  for (const e of entidades) { try { await syncMotor.pull(e); } catch (err) { /* sin red: el próximo ciclo lo baja */ } }
}
/* Copia local provisional de un registro creado por RPC (venta/crédito) mientras la nube no responde: mismo uid
   que la operación, así el pull lo reemplaza por la versión del servidor en vez de duplicarlo. No-op si ya existe. */
async function guardarProvisional(store, uid, registro) {
  await syncBd.transaccion([store, "mapa"], "readwrite", async (t) => {
    if (await t.get("mapa", uid)) return;
    const id = await t.put(store, { ...registro, uid, _rev: 0, _base: null, _pend: true });
    await t.put("mapa", { uid, entidad: store, local_id: id });
  });
  return syncBd.mapa.localDe(uid);
}
async function itemsConUid(items) {
  const out = [];
  for (const it of items) out.push({ ...it, inventarioUid: it.inventarioId ? await uidDe("inventario", it.inventarioId) : null });
  return out;
}
function errorDeOperacion(r, accion) {
  const e = new Error(r.error?.mensaje || `No se pudo ${accion}`);
  e.rechazo = true;
  return e;
}
/* Ejecuta por el outbox. ok/pendiente → sigue; rechazada → la persona ya ve el error: se retira de la cola y lanza. */
async function ejecutarFinanciera(op, accion) {
  const r = await syncFin.ejecutar(op);
  if (r.estado === "rechazada") { await syncFin.descartarRechazo(r.seq); throw errorDeOperacion(r, accion); }
  return r;
}

async function registrarVentaNube({ items, clienteId, clienteNombre, metodoPago, efectivoRecibido, mecanico }) {
  const total = items.reduce((s, it) => s + it.cantidad * it.precio, 0);
  const op = syncFin.construir.venta({
    items: await itemsConUid(items), clienteUid: await uidDe("clientes", clienteId), clienteNombre, metodoPago, efectivoRecibido,
    mecanicoUid: mecanico?.id || null,
    ocurrioEn: new Date().toISOString(), offline: !isOnline(), deviceId: await syncBd.deviceId(),
  });
  const r = await ejecutarFinanciera(op, "registrar la venta");
  if (r.estado === "ok") await bajarNube(["inventario", "ventas_rapidas", "caja_movimientos"]);
  const venta = {
    items: op.params.p_items.map((x, i) => ({ nombre: x.nombre, cantidad: x.cantidad, precio: x.precio, inventarioId: items[i].inventarioId || null, ...(x.tipo ? { tipo: x.tipo } : {}) })),
    clienteId: clienteId || null, clienteNombre: clienteNombre || null, metodoPago, total: SyncFinanzas.r2(r.resultado?.total ?? total),
    efectivoRecibido: metodoPago === "efectivo" ? Number(efectivoRecibido) || 0 : null,
    cambio: metodoPago === "efectivo" ? Math.max(0, (Number(efectivoRecibido) || 0) - total) : 0,
    fechaISO: op.params.p_occurred_at, creadoEn: Date.now(), ...(mecanico?.id ? { mecanico: mecanico.nombre || "", mecanicoId: mecanico.id } : asignacionDelUsuarioActual()),
  };
  const id = await guardarProvisional("ventas_rapidas", op.meta.uid, venta);
  const negativos = r.resultado?.stock_negativo || [];
  return { id, total: venta.total, venta, faltantes: [], estado: r.estado, stockNegativo: negativos };
}

async function registrarCreditoNube({ clienteId, clienteNombre, clienteTelefono, items, vencimiento, nota, abono, abonoMetodo, origen, ordenId }) {
  const op = syncFin.construir.credito({
    items: await itemsConUid(items), clienteUid: await uidDe("clientes", clienteId), clienteNombre, clienteTelefono, vencimiento, nota,
    abonoInicial: abono || 0, abonoMetodo, origen, ordenUid: await uidDe("ordenes", ordenId),
    ocurrioEn: new Date().toISOString(), offline: !isOnline(), deviceId: await syncBd.deviceId(),
  });
  const r = await ejecutarFinanciera(op, "registrar el crédito");
  // 3.15 (Bloque 8): el servidor YA confirmó el crédito; lo demás (inventario, créditos, caja) se pone al día en segundo plano
  if (r.estado === "ok") { estadoRegistro("registrado"); actualizarTrasConfirmar(["inventario", "creditos", "caja_movimientos"], "El crédito"); }
  const total = op.params.p_items.reduce((s, x) => s + x.cantidad * x.precio, 0);
  const ab = op.params.p_abono_inicial;
  const credito = {
    clienteId: clienteId || null, clienteNombre, clienteTelefono: clienteTelefono || "",
    items: op.params.p_items.map((x) => ({ nombre: x.nombre, cantidad: x.cantidad, precio: x.precio })),
    total, abonado: ab, saldo: SyncFinanzas.r2(total - ab), estado: ab <= 0 ? "pendiente" : (total - ab <= 0.001 ? "pagado" : "parcial"),
    vencimiento: vencimiento || null, nota: nota || "", origen: origen || null, ordenId: ordenId || null,
    historialAbonos: ab > 0 ? [{ idAbono: op.meta.uid + ":ini", monto: ab, metodoPago: abonoMetodo || "efectivo", fechaISO: op.params.p_occurred_at }] : [],
    fechaISO: op.params.p_occurred_at, creadoEn: Date.now(), ...asignacionDelUsuarioActual(),
  };
  const id = await guardarProvisional("creditos", op.meta.uid, credito);
  return { id, credito: (await syncBd.datos.get("creditos", id)) || credito, faltantes: [], estado: r.estado };
}

/* 3.15 (Bloque 8 · decisión del propietario) · Después de un registro CONFIRMADO por el servidor, las descargas que no hacen falta para
   confirmarlo (antes, ~31 s con 2,5 s por petición) corren en SEGUNDO PLANO. Estado visible en body[data-registro-estado]:
   registrando → registrado → actualizando → listo | actualizacion-pendiente. Si la actualización falla, lo registrado SIGUE registrado:
   solo se avisa de que faltan datos por traer (el ciclo normal los trae al volver la red). */
function estadoRegistro(e) { document.body.dataset.registroEstado = e; (window.__estadosRegistro = window.__estadosRegistro || []).push(e); }
function actualizarTrasConfirmar(entidades, que) {
  estadoRegistro("actualizando");
  (async () => {
    let falto = false;
    for (const e of entidades) {
      try { const r = await syncMotor?.pull(e); if (r && r.ok === false) falto = true; } catch (err) { falto = true; }
    }
    if (falto) { estadoRegistro("actualizacion-pendiente"); toast(`${que} quedó registrado. Faltan datos por actualizar en este dispositivo: se completarán solos al volver la conexión.`, "off"); }
    else estadoRegistro("listo");
    const activa = document.querySelector(".view.active")?.id;
    if (activa === "view-creditos") renderCreditos(); else if (activa === "view-finanzas") renderFinanzas(); else if (activa === "view-dashboard") renderDashboard();
  })();
}
async function registrarAbonoNube(creditoId, monto, metodoPago) {
  const cred = await syncBd.datos.get("creditos", creditoId);
  if (!cred) throw new Error("Crédito no encontrado");
  const op = syncFin.construir.abono({ creditoUid: cred.uid, monto, metodo: metodoPago, ocurrioEn: new Date().toISOString(), deviceId: await syncBd.deviceId() });
  const r = await ejecutarFinanciera(op, "registrar el abono");
  if (r.estado === "ok") await bajarNube(["creditos", "caja_movimientos"]);
  else toast("Sin conexión: el abono se enviará al volver la red (el servidor confirma el saldo)", "off");
  return (await syncBd.datos.get("creditos", creditoId)) || cred;
}

async function registrarMovimientoCajaNube(mov) {
  const op = syncFin.construir.movimientoCaja({ ...mov, metodo: mov.metodoPago, ocurrioEn: new Date().toISOString(), deviceId: await syncBd.deviceId() });
  const r = await ejecutarFinanciera(op, "registrar el movimiento");
  if (r.estado === "ok") await bajarNube(["caja_movimientos"]);
  return r;
}

/* Ítem de orden: SIEMPRE por agregar_item_orden (la nube calcula el total de la orden con orden_items al
   finalizar). 3.15 (Bloque 2): el renglón lleva su tipo y el stock lo decide el servidor según el presupuesto
   (pendiente/rechazado no descuenta; aprobado descuenta la diferencia una sola vez); nunca DB.save de cantidad. */
async function agregarItemOrdenNube(ord, { tipo, nombre, cantidad, precio, inventarioId, costoUnitario }) {
  const op = syncFin.construir.itemOrden({
    ordenUid: ord.uid, tipo: tipo ?? null, inventarioId: inventarioId ?? null, inventarioUid: await uidDe("inventario", inventarioId), nombre, cantidad, precio,
    offline: !isOnline(), ocurrioEn: new Date().toISOString(), deviceId: await syncBd.deviceId(),
  });
  const r = await ejecutarFinanciera(op, "agregar el ítem");
  return { estado: r.estado, resultado: r.resultado, item: { uid: op.params.p_item_id, tipo: op.params.p_tipo, nombre, cantidad, precio: op.params.p_precio, origenInventarioId: inventarioId ?? null,
    inventarioUid: op.params.p_inventario_id, costoUnitario: costoUnitario || 0, costoEstimado: false, cantidadAplicada: 0, aplicadaLegado: 0 } };
}
/* Editar un renglón (cantidad, precio de ESTA operación, descripción o producto): el servidor ajusta SOLO la diferencia
   de stock (2→3 saca 1, 3→1 devuelve 2, A→B devuelve A y saca B, cambiar solo el precio no mueve nada). */
async function actualizarItemOrdenNube(ord, item, { tipo, nombre, cantidad, precio, inventarioId }) {
  const op = syncFin.construir.actualizarItemOrden({
    itemUid: item.uid, ordenUid: ord.uid, tipo: tipo ?? null, inventarioId: inventarioId ?? null, inventarioUid: await uidDe("inventario", inventarioId),
    nombre, cantidad, precio, deviceId: await syncBd.deviceId(),
  });
  return ejecutarFinanciera(op, "editar el ítem");
}
async function quitarItemOrdenNube(ord, item) {
  if (!item.uid) return { estado: "local" };   // renglón viejo que nunca llegó a la nube: no movió stock allá
  const op = syncFin.construir.quitarItemOrden({ itemUid: item.uid, ordenUid: ord.uid, deviceId: await syncBd.deviceId() });
  return ejecutarFinanciera(op, "quitar el ítem");
}
/* Los renglones viejos que nunca llegaron a la nube suben ANTES de aprobar o cobrar (van por la cola, en orden). */
async function subirRenglonesPendientes(ordenId) {
  const ord = await DB.get("ordenes", ordenId);
  const items = [];
  for (const it of (ord.items || [])) {
    if (it.uid) { items.push(it); continue; }
    const r = await agregarItemOrdenNube(ord, { tipo: it.tipo ?? null, nombre: it.nombre, cantidad: it.cantidad, precio: it.precio, inventarioId: it.origenInventarioId, costoUnitario: it.costoUnitario });
    items.push({ ...it, uid: r.item.uid, tipo: r.item.tipo });
  }
  if (items.some((it, i) => it !== (ord.items || [])[i])) { ord.items = items; await DB.save("ordenes", ord); }
  return ord;
}
/* Aprobar / rechazar / reabrir el presupuesto por la cola. En línea espera el veredicto del servidor; sin red queda
   PENDIENTE DE CONFIRMACIÓN (nunca se pinta como aprobado: presupuestoEstado solo baja del servidor). */
async function decidirPresupuestoNube(ordenId, decision, via) {
  const ord = await subirRenglonesPendientes(ordenId);
  const op = syncFin.construir.decidirPresupuesto({ ordenUid: ord.uid, decision, via, deviceId: await syncBd.deviceId() });
  const r = await ejecutarFinanciera(op, decision === "aprobar" ? "aprobar el presupuesto" : decision === "rechazar" ? "rechazar el presupuesto" : "reabrir el presupuesto");
  if (r.estado === "ok") await bajarNube(["ordenes", "inventario"]);
  return r;
}
/* La última decisión de presupuesto de esta orden que sigue en la cola (sin enviar, enviándose o rechazada por la nube). */
async function decisionPresupuestoEnCola(ordenUid) {
  if (!ordenUid || !finanzasNube()) return null;
  const ops = (await syncBd.outbox.todos()).filter((x) => x.rpc === "decidir_presupuesto_orden" && x.params && x.params.p_orden_id === ordenUid);
  return ops.length ? ops[ops.length - 1] : null;
}
/* Mensaje del servidor en palabras del taller (SIN_EXISTENCIA nombra el producto y lo que falta). */
function mensajeStock(msg) {
  const m = String(msg || "");
  return /SIN_EXISTENCIA/.test(m) ? m.replace(/^.*SIN_EXISTENCIA:\s*/, "").replace(/^no hay/, "No hay") + ". No se aplicó nada: el inventario quedó igual." : m;
}

/* Finalizar/cobrar: UNA sola RPC (finalizar_orden) crea caja o crédito(+entrada) y cierra la orden, todo o nada.
   Antes se suben los renglones viejos que nunca llegaron a la nube, para que el total del servidor sea el real.
   3.15 (Bloque 2): cobrar una orden con el presupuesto aún pendiente lo aprueba ahí mismo (vía «entrega») y descuenta
   lo que falte, todo en la misma transacción; si falta existencia no se cobra nada. */
async function finalizarOrdenNube(o, total) {
  const ord = await subirRenglonesPendientes(o.id);
  const op = syncFin.construir.finalizarOrden({
    ordenUid: ord.uid, tipoCobro: o.tipoCobro === "credito" ? "credito" : "contado", metodoPago: o.metodoPago || "efectivo",
    abono: Math.min(Number(o.abonoInicial) || 0, total), abonoMetodo: o.abonoMetodo || "efectivo",
    ocurrioEn: new Date().toISOString(), deviceId: await syncBd.deviceId(),
  });
  const r = await ejecutarFinanciera(op, "finalizar la orden");
  if (r.estado === "ok") await bajarNube(["ordenes", "creditos", "caja_movimientos", "inventario"]);
  const creditoUid = op.params.p_credito_id;
  const creditoId = creditoUid ? await syncBd.mapa.localDe(creditoUid) : null;
  return { estado: r.estado, total: r.resultado?.total ?? total, margen: r.resultado?.margen, creditoUid, creditoId };
}

/* Acciones con autorización (reversos, anular, ajuste de stock): SIEMPRE en línea, nunca en la cola.
   Cajero → modal PIN (autorización de un solo uso ligada a esta acción/registro/dispositivo/monto); admin → directo;
   mecánico → negado. Devuelve true si se aplicó. */
async function accionAutorizada(construirFn, datos, entidadesABajar, textoOk, opciones) {
  if (!finanzasNube()) return false;
  if (esMecanicoCuenta()) { bloquear("Un mecánico no puede hacer esta operación"); return false; }
  if (!isOnline()) { toast(SyncFinanzas.SIN_CONEXION_PIN, "off"); return false; }
  let accion;
  try { accion = construirFn({ ...datos, deviceId: await syncBd.deviceId() }); }
  catch (e) { toast(e.message, "off"); return false; }
  const r = await syncFin.conAutorizacion(accion, currentUser?.rol, opciones);
  if (!r.ok) {
    // PinUI ya avisó sus propios errores (PIN incorrecto, bloqueos…); aquí solo los de la operación en sí
    if (r.op_id || r.motivo === "sin-conexion" || r.motivo === "sin-permiso") toast(r.mensaje, "off");
    return false;
  }
  await bajarNube(entidadesABajar);
  toast(textoOk);
  markDirty();
  return true;
}
async function pedirMotivo(titulo) {
  const m = await showPrompt("Motivo (queda en la auditoría)", { titulo });
  if (m === null || m === undefined) return null;
  if (String(m).trim().length < 3) { toast("El motivo es obligatorio (mínimo 3 caracteres)", "off"); return null; }
  return String(m).trim();
}

const ALL_STORES = ["clientes", "motos", "ordenes", "inventario", "citas", "cotizaciones", "ventas_rapidas", "caja_movimientos", "creditos", "web_cms", "categorias_inv", "auditoria"];
// sync_cola queda FUERA del respaldo a propósito: es un registro de "qué falta
// subir" que solo tiene sentido en el dispositivo donde se generó. Restaurarla
// en otro equipo reintentaría subir cambios que no le corresponden.
const STORES_NO_RESPALDABLES = ["sync_cola"];
// La bitácora se respalda (para no perder el historial al cambiar de equipo)
// pero al restaurar NUNCA se reemplaza: solo se le suma lo que traiga el
// archivo. Si restaurar pudiera borrarla, cualquiera taparía un movimiento raro
// restaurando un respaldo viejo — y entonces la bitácora no probaría nada.
const STORES_SOLO_AGREGAR = ["auditoria"];
async function updateOrder(id, mutator) {
  if (esMecanicoCuenta()) {
    const actual = await DB.get("ordenes", id);
    if (!esTrabajoPropio(actual)) { bloquear("Ese trabajo no está asignado a ti"); return actual; }
    if (actual?.estado === "entregado") { bloquear("Este trabajo ya fue entregado"); return actual; }
    /* Misma regla que el trigger de 4D, aquí arriba: un peldaño, hacia
       adelante, y nunca hasta "entregado". Se comprueba sobre el resultado del
       mutator y no sobre el botón, porque a updateOrder se llega por varios
       caminos y el botón es solo uno de ellos. */
    const tentativa = { ...actual };
    mutator(tentativa);
    if (tentativa.estado !== actual.estado) {
      const paso = AVANCE_MECANICO[actual.estado];
      if (!paso?.siguiente || tentativa.estado !== paso.siguiente) {
        bloquear(tentativa.estado === "entregado"
          ? "Entregar y cobrar es del administrador"
          : "Solo puedes avanzar una etapa a la vez");
        return actual;
      }
    }
  }
  const o = await DB.get("ordenes", id);
  mutator(o);
  await DB.save("ordenes", o);
  markDirty();
  return o;
}
function setStage(ord, key) {
  ord.estado = key;
  if (key === "entregado") {
    if (!ord.entregadoEn) ord.entregadoEn = Date.now();
    if (ord.garantiaDias === undefined) ord.garantiaDias = 30;
  }
}

// mensajes de progreso por WhatsApp — uno por etapa, se envían desde el detalle
// de la orden con el botón "📲 Progreso por WhatsApp".
const PROGRESO_MENSAJES = {
  recibido: (m) => `hemos recibido tu ${m} en el taller. Pronto comenzamos el diagnóstico.`,
  diagnostico: (m) => `estamos revisando tu ${m} para diagnosticar la falla.`,
  presupuesto: (m) => `ya tenemos el presupuesto de tu ${m} listo.`,
  reparacion: (m) => `tu ${m} ya está en reparación.`,
  calidad: (m) => `tu ${m} está en control de calidad final, ya casi lista.`,
  entregado: (m) => `¡tu ${m} está lista! Ya puedes pasar a recogerla.`,
};

/* ---------------- auditoría y cola de sincronización ----------------
   registrarAuditoria() deja constancia de quién movió dinero o inventario.
   encolarSync() anota el cambio para poder subirlo a Supabase más adelante.
   Las dos son "mejor esfuerzo": si fallan, NUNCA deben tumbar la operación
   real que las llamó — perder una línea de bitácora es malo, perder la venta
   es peor. Por eso van con catch y sin await bloqueante donde importa. */
async function registrarAuditoria(accion, entidad, entidadId, detalle) {
  try {
    await DB.save("auditoria", {
      usuario: currentUser?.nombre || "—",
      usuarioLogin: currentUser?.user || "",
      rol: currentUser?.rol || "",
      accion, entidad, entidadId: entidadId ?? null,
      detalle: detalle || "",
      fechaISO: new Date().toISOString(),
      creadoEn: Date.now(),
    });
  } catch (e) { /* la bitácora nunca bloquea la operación */ }
}

async function encolarSync(entidad, entidadId, operacion, datos) {
  try {
    await DB.save("sync_cola", {
      entidad, entidadId: entidadId ?? null, operacion,
      datos: datos ?? null,
      estado: "pendiente", intentos: 0,
      creadoEn: Date.now(), fechaISO: new Date().toISOString(),
    });
  } catch (e) { /* igual que la bitácora: nunca bloquea */ }
}

/* Congela lo que costó cada renglón EN EL MOMENTO de la operación.
   Sin esto, la utilidad de una venta de hace tres meses se recalculaba con el
   costo de compra de hoy: subir el precio del proveedor cambiaba hacia atrás
   ganancias ya cerradas, y borrar el repuesto las inflaba a costo cero. */
function sellarCostoHistorico(items, inventario) {
  return (items || []).map((it) => {
    if (it.costoUnitario !== undefined) return it;
    const idRep = it.inventarioId ?? it.origenInventarioId ?? null;
    const rep = idRep ? inventario.find((r) => r.id === idRep) : null;
    return { ...it, costoUnitario: rep ? (rep.costoCompra || 0) : 0, costoEstimado: false };
  });
}

// El costo de un renglón: el que quedó sellado. Solo si es un registro viejo
// (anterior a la v6) se recurre al costo actual, y se avisa de que es estimado.
function costoDelItem(it, inventario) {
  if (it.costoUnitario !== undefined) return it.costoUnitario;
  const idRep = it.inventarioId ?? it.origenInventarioId ?? null;
  const rep = idRep ? inventario.find((r) => r.id === idRep) : null;
  return rep ? (rep.costoCompra || 0) : 0;
}

/* ---------------- venta rápida (TPV): transacción atómica multi-store ----------------
   IndexedDB ya garantiza atomicidad dentro de una misma transacción: si cualquier
   request falla, el navegador aborta TODA la transacción automáticamente (no hay
   que revertir nada a mano) y t.onerror/t.onabort se disparan en vez de t.oncomplete. */
function registrarVentaRapida({ items, clienteId, clienteNombre, metodoPago, efectivoRecibido, mecanico }) {
  // SYNC-7B: en modo nube la venta es UNA RPC (venta+renglones+ledger+caja+auditoría, todo o nada)
  if (finanzasNube()) return registrarVentaNube({ items, clienteId, clienteNombre, metodoPago, efectivoRecibido, mecanico });
  return new Promise((resolve, reject) => {
    if (!items || !items.length) { reject(new Error("El carrito está vacío")); return; }

    const t = db.transaction(["ventas_rapidas", "inventario", "caja_movimientos"], "readwrite");
    // el faltante que no alcanzó a descontarse, para no perderlo en silencio
    const faltantes = [];
    const ventasStore = t.objectStore("ventas_rapidas");
    const invStore = t.objectStore("inventario");
    const cajaStore = t.objectStore("caja_movimientos");

    const total = items.reduce((s, it) => s + it.cantidad * it.precio, 0);
    const fechaISO = new Date().toISOString();
    let ventaId = null;

    const venta = {
      items, clienteId: clienteId || null, clienteNombre: clienteNombre || null, metodoPago, total,
      efectivoRecibido: metodoPago === "efectivo" ? Number(efectivoRecibido) || 0 : null,
      cambio: metodoPago === "efectivo" ? Math.max(0, (Number(efectivoRecibido) || 0) - total) : 0,
      fechaISO, creadoEn: Date.now(), ...asignacionDelUsuarioActual(),
    };

    const ventaReq = ventasStore.add(venta);
    ventaReq.onsuccess = () => {
      ventaId = ventaReq.result;
      cajaStore.add({
        tipo: "ingreso", categoria: "Venta mostrador", monto: total, metodoPago,
        descripcion: `Venta rápida #${ventaId}`, ventaId, fechaISO, creadoEn: Date.now(),
      });
    };

    items.forEach((it, i) => {
      if (!it.inventarioId) return; // ítem manual (mano de obra suelta, etc.) sin control de stock
      const getReq = invStore.get(it.inventarioId);
      getReq.onsuccess = () => {
        const rep = getReq.result;
        if (!rep) return;
        // el costo se sella DENTRO de la transacción: es el dato más fiel
        // posible del momento exacto de la venta
        venta.items[i].costoUnitario = rep.costoCompra || 0;
        venta.items[i].costoEstimado = false;
        // Math.max(0, …) evita stock negativo, pero antes se tragaba la
        // diferencia sin dejar rastro: ahora queda anotada.
        if (rep.cantidad < it.cantidad) {
          faltantes.push(`${rep.nombre} (pedía ${it.cantidad}, había ${rep.cantidad})`);
        }
        rep.cantidad = Math.max(0, rep.cantidad - it.cantidad);
        invStore.put(rep);
        ventasStore.put({ ...venta, id: ventaId });
      };
    });

    t.oncomplete = () => resolve({ id: ventaId, total, venta, faltantes });
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/* ---------------- créditos: clientes que se llevan repuestos/servicios a crédito ----------------
   Se descuenta el inventario igual que una venta (el repuesto sí sale del
   estante), pero NO se registra ingreso en caja_movimientos todavía — el
   dinero no ha entrado. Ese ingreso se crea después, cuando el cliente abona
   (ver registrarAbonoCredito), y es lo que hace que los créditos se vean
   reflejados en Finanzas y caja. */
function registrarCredito({ clienteId, clienteNombre, clienteTelefono, items, vencimiento, nota }) {
  if (finanzasNube()) return registrarCreditoNube({ clienteId, clienteNombre, clienteTelefono, items, vencimiento, nota, abono: 0 });
  return new Promise((resolve, reject) => {
    if (!items || !items.length) { reject(new Error("Agrega al menos un repuesto o servicio")); return; }

    const t = db.transaction(["creditos", "inventario"], "readwrite");
    const credStore = t.objectStore("creditos");
    const invStore = t.objectStore("inventario");
    const faltantes = [];

    const total = items.reduce((s, it) => s + it.cantidad * it.precio, 0);
    const fechaISO = new Date().toISOString();
    let credId = null;

    const credito = {
      clienteId: clienteId || null, clienteNombre, clienteTelefono: clienteTelefono || "",
      items, total, abonado: 0, saldo: total, estado: "pendiente",
      vencimiento: vencimiento || null, nota: nota || "",
      historialAbonos: [], fechaISO, creadoEn: Date.now(), ...asignacionDelUsuarioActual(),
    };
    const credReq = credStore.add(credito);
    credReq.onsuccess = () => { credId = credReq.result; };

    items.forEach((it, i) => {
      if (!it.inventarioId) return;
      const getReq = invStore.get(it.inventarioId);
      getReq.onsuccess = () => {
        const rep = getReq.result;
        if (!rep) return;
        credito.items[i].costoUnitario = rep.costoCompra || 0;
        credito.items[i].costoEstimado = false;
        if (rep.cantidad < it.cantidad) faltantes.push(`${rep.nombre} (pedía ${it.cantidad}, había ${rep.cantidad})`);
        rep.cantidad = Math.max(0, rep.cantidad - it.cantidad);
        invStore.put(rep);
        credStore.put({ ...credito, id: credId });
      };
    });

    t.oncomplete = () => resolve({ id: credId, credito, faltantes });
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/* El abono baja el saldo del crédito Y mete el dinero en caja. Antes eran dos
   guardados sueltos: si el segundo fallaba —o se cerraba la pestaña entre uno y
   otro— el crédito quedaba cobrado y la plata no aparecía en ninguna parte del
   libro de caja. Ahora las dos escrituras van en la MISMA transacción de
   IndexedDB: o entran las dos, o no entra ninguna.

   idAbono además hace la operación idempotente: si el mismo abono se manda dos
   veces (doble toque, reintento), la segunda se ignora en vez de cobrar doble. */
function registrarAbonoCredito(creditoId, monto, metodoPago, idAbono) {
  // SYNC-7B: el saldo lo decide el servidor (registrar_abono_v2); el operation_id es la idempotencia
  if (finanzasNube()) return registrarAbonoNube(creditoId, monto, metodoPago);
  return new Promise((resolve, reject) => {
    const t = db.transaction(["creditos", "caja_movimientos"], "readwrite");
    const credStore = t.objectStore("creditos");
    const fechaISO = new Date().toISOString();
    const clave = idAbono || `${creditoId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let resultado = null;
    let duplicado = false;

    const getReq = credStore.get(creditoId);
    getReq.onsuccess = () => {
      const cred = getReq.result;
      if (!cred) { t.abort(); return; }

      // ¿ya se aplicó este mismo abono? entonces no se vuelve a cobrar
      if ((cred.historialAbonos || []).some((a) => a.idAbono && a.idAbono === clave)) {
        duplicado = true;
        resultado = cred;
        return;
      }

      const abonado = cred.abonado + monto;
      const saldo = Math.max(0, cred.total - abonado);
      cred.abonado = abonado;
      cred.saldo = saldo;
      cred.estado = saldo <= 0 ? "pagado" : "parcial";
      cred.historialAbonos = (cred.historialAbonos || []).concat([{ idAbono: clave, monto, metodoPago, fechaISO }]);
      cred.actualizadoEn = Date.now();
      credStore.put(cred);

      t.objectStore("caja_movimientos").add({
        tipo: "ingreso", categoria: "Cobro de crédito", monto, metodoPago,
        descripcion: `Abono crédito #${creditoId} — ${cred.clienteNombre}`, creditoId,
        idAbono: clave, fechaISO, creadoEn: Date.now(),
      });
      resultado = cred;
    };

    t.oncomplete = () => {
      if (!resultado) { reject(new Error("Crédito no encontrado")); return; }
      if (!duplicado) {
        markDirty();
        registrarAuditoria("abono", "creditos", creditoId, `${money(monto)} por ${metodoPago} · saldo ${money(resultado.saldo)}`);
        encolarSync("creditos", creditoId, "abono", { monto, metodoPago, idAbono: clave });
      }
      resolve(resultado);
    };
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("Crédito no encontrado"));
  });
}

// solo se puede eliminar un crédito que todavía no tiene abonos — si ya
// recibió pagos, borrarlo dejaría ese dinero sin respaldo en la factura.
async function eliminarCredito(id) {
  const cred = await DB.get("creditos", id);
  if (!cred) return;
  if (finanzasNube()) {
    // SYNC-7B: un crédito nunca se borra: se revierte (abonos + caja compensatoria + stock), con autorización
    const motivo = await pedirMotivo("Anular crédito #" + id);
    if (!motivo) return false;
    return accionAutorizada((d) => syncFin.construir.reversarCredito(d), { creditoUid: cred.uid, total: cred.total, motivo },
      ["creditos", "caja_movimientos", "inventario"], "Crédito anulado (queda en el historial)");
  }
  if (cred.abonado > 0) { toast("No se puede eliminar un crédito que ya tiene abonos registrados", "off"); return; }

  const t = db.transaction(["creditos", "inventario"], "readwrite");
  const invStore = t.objectStore("inventario");
  cred.items.forEach((it) => {
    if (!it.inventarioId) return;
    const getReq = invStore.get(it.inventarioId);
    getReq.onsuccess = () => {
      const rep = getReq.result;
      if (rep) { rep.cantidad += it.cantidad; invStore.put(rep); }
    };
  });
  t.objectStore("creditos").delete(id);
  await new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
  markDirty();
}

/* Un crédito necesita saber a quién cobrarle. Si se eligió un cliente de la
   lista usamos ese; si solo se escribió un nombre suelto, reutilizamos el
   cliente que ya exista con ese mismo nombre y solo creamos uno nuevo si de
   verdad no está — así cobrar al crédito desde el TPV no llena la lista de
   clientes repetidos. */
/* 3.15 (Checkpoint 8A): crédito desde la Venta rápida con un nombre escrito. Antes se tomaba el primer cliente con el MISMO nombre
   (homónimos = cliente equivocado) o se creaba uno en silencio. Ahora decide la persona: usar un cliente existente, registrar uno
   nuevo, o seguir solo con el nombre (el servidor lo admite: el crédito guarda el nombre tal cual). Devuelve null si cancela
   (el formulario y el carrito quedan intactos). */
async function resolverClienteCredito(clienteId, nombreLibre) {
  if (clienteId) {
    const c = await DB.get("clientes", clienteId);
    return { clienteId, clienteNombre: c?.nombre || nombreLibre || "Cliente", clienteTelefono: c?.telefono || "" };
  }
  const nombre = (nombreLibre || "").trim();
  if (!nombre) return null;
  const d = await decidirCliente({ nombre, permitirSinRegistrar: true, preguntarSiNoHay: true,
    contexto: "Para un crédito conviene registrarlo (así queda su historial y su teléfono para cobrar), pero puedes seguir solo con el nombre." });
  if (d.accion === "cancelar") return null;
  if (d.accion === "existente") return { clienteId: d.cliente.id, clienteNombre: d.cliente.nombre, clienteTelefono: d.cliente.telefono || "" };
  if (d.accion === "sin-registrar") return { clienteId: null, clienteNombre: nombre, clienteTelefono: "" };
  const nuevoId = await DB.save("clientes", { nombre, telefono: "" });
  markDirty();
  return { clienteId: nuevoId, clienteNombre: nombre, clienteTelefono: "" };
}

/* Cobrar al crédito desde cualquier parte del sistema (TPV, servicio suelto,
   orden de taller entregada): crea la factura pendiente y, si el cliente dejó
   algo de entrada, registra ese abono de una vez — que es lo que hace que el
   dinero recibido sí entre a caja y el saldo quede en lo que falta. */
async function cobrarAlCredito({ clienteId, clienteNombre, clienteTelefono, items, abono, abonoMetodo, nota, origen, ordenId }) {
  // SYNC-7B: crédito + entrada en UNA RPC (registrar_credito con p_abono_inicial): nunca un crédito sin su abono
  if (finanzasNube()) return registrarCreditoNube({ clienteId, clienteNombre, clienteTelefono, items, vencimiento: null, nota, abono, abonoMetodo, origen, ordenId });
  const { id, credito } = await registrarCredito({ clienteId, clienteNombre, clienteTelefono, items, vencimiento: null, nota });
  if (origen || ordenId) {
    const cred = await DB.get("creditos", id);
    if (origen) cred.origen = origen;
    if (ordenId) cred.ordenId = ordenId;
    await DB.save("creditos", cred);
  }
  let credFinal = credito;
  if (abono > 0) credFinal = await registrarAbonoCredito(id, abono, abonoMetodo || "efectivo");
  markDirty();
  return { id, credito: await DB.get("creditos", id) };
}

/* ---------------- caja chica: registrar un ingreso de una orden de taller entregada ---------------- */
function registrarIngresoTaller(orden, total, metodoPago) {
  // en modo nube el ingreso de una orden lo crea finalizar_orden (ver finalizarOrdenNube): nunca por separado
  if (finanzasNube()) return Promise.reject(new Error("En modo nube el cobro de la orden va por finalizar_orden"));
  return new Promise((resolve, reject) => {
    const t = db.transaction(["caja_movimientos"], "readwrite");
    t.objectStore("caja_movimientos").add({
      tipo: "ingreso", categoria: "Servicio taller", monto: total, metodoPago: metodoPago || "efectivo",
      descripcion: `Orden de taller #${orden.id}`, ordenId: orden.id,
      fechaISO: new Date().toISOString(), creadoEn: Date.now(),
    });
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}

/* ---------------- estado de sincronización (simulado) ---------------- */
let pending = 0;
let forcedOffline = false;
function isOnline() { return !forcedOffline && navigator.onLine; }
function markDirty() {
  pending++;
  renderSyncChip();
  if (isOnline()) setTimeout(() => { pending = Math.max(0, pending - 1); renderSyncChip(); }, 900);
}
/* El indicador decía "En línea · sincronizado" aunque no exista ningún servidor
   al que sincronizar: le hacía creer al taller que su información estaba a salvo
   en algún lado cuando en realidad solo está en este teléfono. Mientras no haya
   servidor de verdad, dice la verdad — que está guardado aquí y nada más.

   HAY_SERVIDOR se pondrá en true el día que la sincronización con Supabase esté
   conectada; hasta entonces el texto no promete nada que no esté pasando. */
const HAY_SERVIDOR = false;

function renderSyncChip() {
  // SYNC-8: con sesión de nube el indicador dice lo que de verdad pasa con la cola (ver renderSyncChipNube)
  if (syncMotor) { programarChipNube(); return; }
  const dot = document.getElementById("syncDot");
  const label = document.getElementById("syncLabel");

  if (!HAY_SERVIDOR) {
    // sin servidor la conexión a internet es irrelevante para los datos:
    // lo único cierto es que todo vive en este dispositivo
    dot.className = "dot off";
    label.textContent = "Solo en este dispositivo · respalda seguido";
    return;
  }

  if (!isOnline()) {
    dot.className = "dot off";
    label.textContent = pending > 0
      ? `Sin conexión · ${pending} cambio${pending === 1 ? "" : "s"} sin subir`
      : "Sin conexión · guardado en este dispositivo";
  } else if (pending > 0) {
    dot.className = "dot off";
    label.textContent = `Subiendo ${pending}…`;
  } else {
    dot.className = "dot on";
    label.textContent = "En línea · sincronizado";
  }
}

/* ---------------- SYNC-8 · estado real de la sincronización y lo que requiere revisión ----------------
   Solo en modo nube (syncMotor armado). Lo que la nube no aceptó, los conflictos, las dependencias rechazadas y el
   stock negativo por ventas sin conexión se juntan en UN lugar (⚠ Por revisar): nada se pierde en un log. */
let chipNubeT = null;
function programarChipNube() {
  if (chipNubeT) return;
  chipNubeT = setTimeout(() => { chipNubeT = null; renderSyncChipNube(); }, 150);
}
const ENTIDAD_LEGIBLE = { clientes: "Clientes", motos: "Motos", citas: "Citas", categorias_inv: "Categorías", inventario: "Inventario",
  cotizaciones: "Cotizaciones", ordenes: "Órdenes", ventas_rapidas: "Ventas", creditos: "Créditos", caja_movimientos: "Caja", trabajos_rapidos: "Trabajos rápidos", rpc: "Operación" };
// SYNC-9: fotos que la nube rechazó de forma definitiva (orden reasignada/cerrada, sin permiso) — nunca en silencio
async function fotosRechazadas() {
  if (!syncBd || !window.SyncFotos) return [];
  try { return await SyncFotos.rechazadas(syncBd); } catch { return []; }
}
async function stockEnRevision() {
  if (!syncBd) return [];
  try { return (await syncBd.datos.todos("inventario")).filter((r) => r.requiereRevision); } catch { return []; }
}
async function renderSyncChipNube() {
  const dot = document.getElementById("syncDot"), label = document.getElementById("syncLabel"), btn = document.getElementById("btnRevisionSync");
  if (!syncMotor || !dot || !label) return;
  let e;
  try { e = await syncMotor.estado(); } catch { return; }
  const porRevisar = e.rechazadas + e.conflictos + (await stockEnRevision()).length + (await fotosRechazadas()).length;
  const pendientes = (e.cola.pending || 0) + (e.cola.syncing || 0);
  let texto, ok = false;
  if (e.pausa === "cuenta-inactiva") texto = "Cuenta inactiva · no se sincroniza";
  else if (e.pausa === "auth") texto = "Sesión caducada · inicia sesión para sincronizar";
  else if (!isOnline()) texto = pendientes ? `Sin conexión · ${pendientes} cambio${pendientes === 1 ? "" : "s"} sin subir` : "Sin conexión · guardado en este dispositivo";
  else if (descargaArranque) texto = "Actualizando con la nube…";   // 3.15 (Bloque 7): puesta al día del arranque en curso
  else if (!e.bootstrapCompleto) texto = "Descarga inicial incompleta · reintentando";
  else if (pendientes) texto = `Subiendo ${pendientes}…`;
  else { texto = "En línea · sincronizado"; ok = true; }
  if (e.deOtraPersona) texto += ` · ${e.deOtraPersona} de otra cuenta en espera`;
  dot.className = ok && !porRevisar ? "dot on" : "dot off";
  label.textContent = texto;
  if (btn) { btn.style.display = porRevisar ? "" : "none"; btn.textContent = `⚠ ${porRevisar} por revisar`; }
}
function fechaCorta(ms) { return ms ? FechaNegocio.fechaHora(ms) : ""; }
async function abrirRevisionSync() {
  if (!syncMotor) return;
  const r = await syncMotor.revision();
  const stock = await stockEnRevision();
  const lista = document.getElementById("revisionSyncLista");
  const filas = [];
  for (const x of r.rechazadas) {
    const que = x.tipo === "dependencia" ? "No se envió: depende de un registro que la nube rechazó" : "La nube no lo aceptó";
    filas.push(`<div class="card" style="margin:6px 0;padding:8px;"><strong>${esc(ENTIDAD_LEGIBLE[x.entidad] || x.entidad)}</strong> · ${esc(que)}<br>
      <small>${esc(x.mensaje || x.codigo || "")}${x.creadoEn ? " · " + esc(fechaCorta(x.creadoEn)) : ""}</small><br>
      ${x.protegida ? `<small data-rev-protegida="${Number(x.seq)}">Esta información solo existe en este dispositivo. Se conservará aquí hasta que soporte pueda respaldarla.</small></div>`
        : `${x.retieneLocal ? `<small>Este cambio solo existe en este dispositivo: se conserva aquí mientras siga en esta lista.</small><br>` : ""}
      <button type="button" class="btn small ghost" data-rev-descartar="${Number(x.seq)}"${x.retieneLocal ? ' data-rev-retiene="1"' : ""}>Entendido, quitar de la lista</button></div>`}`);
  }
  for (const c of r.conflictos) {
    const que = c.motivo === "borrado_remoto" ? "Se borró en otro dispositivo mientras lo editabas" : "Otro dispositivo cambió el mismo dato";
    filas.push(`<div class="card" style="margin:6px 0;padding:8px;"><strong>${esc(ENTIDAD_LEGIBLE[c.entidad] || c.entidad)}</strong> · ${esc(que)}<br>
      <small>${c.campos.length ? "Campos: " + esc(c.campos.join(", ")) + " · " : ""}${esc(fechaCorta(c.creadoEn))}</small><br>
      <button type="button" class="btn small ghost" data-rev-conflicto="${Number(c.id)}" data-decision="servidor">Usar la versión de la nube</button>
      ${c.motivo === "borrado_remoto" ? "" : `<button type="button" class="btn small ghost" data-rev-conflicto="${Number(c.id)}" data-decision="mio">Conservar la mía</button>`}</div>`);
  }
  for (const b of await fotosRechazadas()) {
    filas.push(`<div class="card" style="margin:6px 0;padding:8px;"><strong>Fotos</strong> · La nube no aceptó una foto de ${b.entidad === "trabajos_rapidos" ? "un trabajo rápido" : "una orden"}<br>
      <small>${esc(b.error || "")}${b.creado_en ? " · " + esc(fechaCorta(b.creado_en)) : ""}</small><br>
      <button type="button" class="btn small ghost" data-rev-foto="${Number(b.id)}">Entendido, quitar de la lista</button></div>`);
  }
  for (const it of stock) {
    filas.push(`<div class="card" style="margin:6px 0;padding:8px;"><strong>Inventario</strong> · ${esc(it.nombre)}: existencia ${esc(String(it.cantidad))}<br>
      <small>Una venta hecha sin conexión dejó el stock por debajo de cero. Revisa el conteo con «Ajustar stock».</small></div>`);
  }
  if (r.esperandoOtraPersona) filas.push(`<p class="hint">${r.esperandoOtraPersona} cambio(s) de otra cuenta esperan a que esa persona inicie sesión en este dispositivo.</p>`);
  document.getElementById("revisionSyncResumen").textContent = filas.length ? "Nada de esto se resolvió solo: decide qué hacer con cada uno." : "No hay nada pendiente de revisión.";
  lista.innerHTML = filas.join("");
  lista.querySelectorAll("[data-rev-descartar]").forEach((b) => b.addEventListener("click", async () => {
    // 3.15 (F-1): esta rechazada es lo único que respalda un dato local → nunca se pierde sin que la persona lo confirme
    if (b.dataset.revRetiene === "1" && !(await showConfirm("La nube no aceptó este cambio y solo existe en este dispositivo. Si lo quitas de la lista, la próxima vez que este dispositivo se ponga al día se borrará de aquí y quedará lo que tiene la nube.",
      { titulo: "¿Quitar y descartar el cambio local?", textoOk: "Sí, descartarlo" }))) return;
    await syncMotor.descartarRechazada(Number(b.dataset.revDescartar)); abrirRevisionSync(); renderSyncChip();
  }));
  lista.querySelectorAll("[data-rev-foto]").forEach((b) => b.addEventListener("click", async () => {
    await syncBd.blobs.borrar(Number(b.dataset.revFoto)); abrirRevisionSync(); renderSyncChip();
  }));
  lista.querySelectorAll("[data-rev-conflicto]").forEach((b) => b.addEventListener("click", async () => {
    const res = await syncMotor.resolverConflicto(Number(b.dataset.revConflicto), b.dataset.decision);
    if (!res.ok) toast("No se pudo resolver: " + res.motivo, "off");
    abrirRevisionSync(); renderSyncChip();
  }));
  document.getElementById("modalRevisionSync").classList.add("active");
}
document.getElementById("btnRevisionSync")?.addEventListener("click", () => abrirRevisionSync());
document.getElementById("btnRevisionSyncCerrar")?.addEventListener("click", () => document.getElementById("modalRevisionSync").classList.remove("active"));

/* ---------------- botones que cobran/registran: bloquea doble-tap ----------------
   en un taller usando esto en pantalla táctil, un toque doble accidental en
   "Cobrar" o "Registrar" disparaba la acción varias veces (venta duplicada +
   inventario descontado de más, o un movimiento de caja repetido) porque nada
   deshabilitaba el botón mientras la primera se procesaba. */
function alHacerClicUnaVez(btn, handler) {
  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      await handler();
    } finally {
      btn.disabled = false;
    }
  });
}

/* ---------------- toasts ---------------- */
/* 3.15.1 (TOAST-XSS): `msg` es TEXTO PLANO y se escapa aquí, una sola vez, para TODAS las llamadas. Antes se pintaba como HTML
   y varias llamadas metían nombres escritos por usuarios (cliente, repuesto, CSV importado, sincronizados de otro dispositivo):
   un nombre con marcado ejecutaba código en la sesión de quien viera el aviso. Nadie le pasa HTML a propósito. */
function toast(msg, kind = "on", alTocar = null) {
  const wrap = document.getElementById("toastWrap");
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `<span class="dot ${kind}"></span>${esc(msg)}`;
  // 3.17.3 · PEDIDO 25: un aviso que lleva a algún sitio se toca para ir ahí (y dura un poco más, para alcanzar a tocarlo)
  if (typeof alTocar === "function") {
    el.style.cursor = "pointer"; el.setAttribute("role", "button");
    el.addEventListener("click", () => { el.remove(); alTocar(); });
  }
  wrap.appendChild(el);
  setTimeout(() => el.remove(), alTocar ? 7000 : 3400);
}
/* 3.17.3 · PEDIDO 25: el botón «⚠ Por revisar» vive dentro del panel de la cuenta; el aviso lleva directo a la lista. */
const abrirPorRevisar = () => { abrirRevisionSync().catch((e) => console.warn("[3.17.3] no se pudo abrir Por revisar", e)); };
/* 3.17.3 · PEDIDO 25: el kilometraje es un número ENTERO (en la nube, motos.km y ordenes.km_salida son enteros). Un «15000.5» del
   teclado numérico hacía que la nube rechazara la moto y la orden quedara detenida. Se redondea; vacío, ilegible o negativo → 0. */
function leerKm(id) {
  const n = Math.round(Number(document.getElementById(id).value));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/* ---- confirmación con código de administrador para acciones que no se pueden deshacer ---- */
let adminCodeCallback = null;
function requestAdminCode(onConfirm) {
  adminCodeCallback = onConfirm;
  document.getElementById("adminCodeInput").value = "";
  document.getElementById("adminCodeError").textContent = "";
  document.getElementById("modalAdminCode").classList.add("active");
  document.getElementById("adminCodeInput").focus();
}
document.getElementById("btnCancelarAdminCode").addEventListener("click", () => {
  document.getElementById("modalAdminCode").classList.remove("active");
  adminCodeCallback = null;
});
document.getElementById("btnConfirmarAdminCode").addEventListener("click", async () => {
  const code = document.getElementById("adminCodeInput").value.trim();
  if (code !== codigoAdminLocal()) {
    document.getElementById("adminCodeError").textContent = "Código incorrecto.";
    return;
  }
  document.getElementById("modalAdminCode").classList.remove("active");
  const cb = adminCodeCallback;
  adminCodeCallback = null;
  if (cb) await cb();
});

/* ================= modales genéricos (reemplazan confirm()/prompt() nativos) ================= */
function showConfirm(mensaje, { titulo = "Confirmar", textoOk = "Aceptar", textoCancelar = "Cancelar" } = {}) {
  return new Promise((resolve) => {
    document.getElementById("confirmTitulo").textContent = titulo;
    document.getElementById("confirmMensaje").textContent = mensaje;
    const modal = document.getElementById("modalConfirm");
    const btnOk = document.getElementById("btnConfirmAceptar");
    const btnCancel = document.getElementById("btnConfirmCancelar");
    btnOk.textContent = textoOk;
    btnCancel.textContent = textoCancelar;
    const cleanup = (result) => {
      modal.classList.remove("active");
      btnOk.removeEventListener("click", onOk);
      btnCancel.removeEventListener("click", onCancel);
      resolve(result);
    };
    const onOk = () => cleanup(true);
    const onCancel = () => cleanup(false);
    btnOk.addEventListener("click", onOk);
    btnCancel.addEventListener("click", onCancel);
    modal.classList.add("active");
  });
}

function showPrompt(mensaje, { titulo = "Ingresa un valor", valorInicial = "" } = {}) {
  return new Promise((resolve) => {
    document.getElementById("promptTitulo").textContent = titulo;
    document.getElementById("promptLabel").textContent = mensaje;
    const input = document.getElementById("promptInput");
    input.value = valorInicial;
    const modal = document.getElementById("modalPrompt");
    const btnOk = document.getElementById("btnPromptAceptar");
    const btnCancel = document.getElementById("btnPromptCancelar");
    const cleanup = (result) => {
      modal.classList.remove("active");
      btnOk.removeEventListener("click", onOk);
      btnCancel.removeEventListener("click", onCancel);
      input.removeEventListener("keydown", onKeydown);
      resolve(result);
    };
    const onOk = () => cleanup(input.value.trim() || null);
    const onCancel = () => cleanup(null);
    const onKeydown = (e) => { if (e.key === "Enter") onOk(); };
    btnOk.addEventListener("click", onOk);
    btnCancel.addEventListener("click", onCancel);
    input.addEventListener("keydown", onKeydown);
    modal.classList.add("active");
    setTimeout(() => input.focus(), 50);
  });
}

/* ================= GATE 1: instalación como PWA ================= */
function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}
function devBypassed() { return sessionStorage.getItem("enti_dev_bypass") === "1"; }

/* ---------------- impresión ----------------
   En iOS, una app instalada en la pantalla de inicio corre en modo
   "standalone", y ahí Safari IGNORA window.print(): al tocar imprimir no pasa
   absolutamente nada. Como este sistema solo arranca instalado, en el iPhone
   ningún botón de imprimir funcionaba.

   La salida es sacar el documento de la app: se abre una pestaña de Safari con
   la factura ya armada, y desde ahí el botón Compartir del navegador sí ofrece
   "Imprimir" y "Guardar en Archivos" (PDF). En una computadora no hace falta
   nada de esto, así que se sigue imprimiendo directo como siempre. */
function necesitaVentanaDeImpresion() {
  return isStandalone();
}

// debe llamarse SINCRÓNICAMENTE dentro del clic: si se abre después de un
// await, el navegador la bloquea por "gesto vencido" (igual que con WhatsApp).
function abrirVentanaImpresion() {
  return necesitaVentanaDeImpresion() ? window.open("", "_blank") : null;
}

const CSS_IMPRESION = `
  * { box-sizing: border-box; }
  body { margin: 0; background: #f2f0ed; color: #1a1613;
         font-family: -apple-system, "Segoe UI", system-ui, sans-serif; font-size: 14px; line-height: 1.55;
         -webkit-print-color-adjust: exact; print-color-adjust: exact; }

  /* la hoja: en pantalla se ve como un papel centrado, al imprimir ocupa todo */
  .doc { position: relative; width: 100%; max-width: 190mm; margin: 1.2rem auto; padding: 16mm 14mm;
         background: #fff; box-shadow: 0 10px 40px -12px rgba(0,0,0,0.25); overflow: hidden; }

  /* Marca de agua: va como <img> real y no como fondo CSS, porque los
     navegadores no imprimen fondos a menos que la persona marque "gráficos de
     fondo" a mano — una imagen normal sí sale siempre. */
  .marca-agua { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%);
                width: 62%; max-width: 340px; opacity: 0.07; pointer-events: none; z-index: 0; }
  .doc > *:not(.marca-agua) { position: relative; z-index: 1; }
  /* las plantillas del HTML traen su propia marca de agua pensada para el
     @media print de la app; aquí sobra, porque ya ponemos la nuestra */
  .factura-watermark, .print-watermark { display: none !important; }

  .factura-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 1rem;
                    border-bottom: 3px solid #1a1613; padding-bottom: 0.9rem; margin-bottom: 1.4rem; }
  .factura-marca { display: flex; align-items: center; gap: 0.7rem; }
  .factura-logo { width: 46px; height: 46px; border-radius: 0.5rem; object-fit: cover; }
  .factura-header .marca { font-weight: 800; font-size: 1.7rem; letter-spacing: 0.01em;
                           text-transform: uppercase; line-height: 1; }
  .factura-meta { text-align: right; font-size: 0.85rem; color: #5c5349; white-space: nowrap; }
  .factura-meta div:first-child { font-weight: 700; color: #1a1613; font-size: 0.95rem; }

  /* datos del cliente / moto en fichas claras */
  .factura-block { background: #f7f5f2; border-left: 3px solid #e11d48; border-radius: 0 0.4rem 0.4rem 0;
                   padding: 0.6rem 0.8rem; margin-bottom: 0.7rem; font-size: 0.9rem; }
  .factura-block b { display: block; font-size: 0.68rem; letter-spacing: 0.1em; text-transform: uppercase;
                     color: #8a8078; margin-bottom: 0.15rem; font-weight: 700; }

  table { width: 100%; border-collapse: collapse; font-size: 0.88rem; margin-top: 1.2rem; }
  th { text-align: left; font-size: 0.66rem; letter-spacing: 0.09em; text-transform: uppercase;
       color: #fff; background: #1a1613; font-weight: 700; padding: 0.55rem 0.7rem; }
  td { padding: 0.6rem 0.7rem; border-bottom: 1px solid #e6e2dd; }
  tbody tr:nth-child(even) td { background: #faf9f7; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }

  .factura-total { text-align: right; font-size: 1rem; margin-top: 0.45rem; color: #5c5349; }
  .factura-total span { display: inline-block; min-width: 7rem; font-weight: 700; color: #1a1613;
                        font-variant-numeric: tabular-nums; }
  .factura-total:first-of-type { border-top: 2px solid #1a1613; padding-top: 0.7rem; margin-top: 1rem;
                                 font-size: 1.15rem; }

  /* la vigencia de una cotización es el dato que evita discusiones después:
     va enmarcado, no como un renglón más de letra chica */
  .cot-print-vigencia { margin-top: 1.2rem; padding: 0.7rem 0.9rem; border: 2px solid #1a1613;
                        border-radius: 0.4rem; display: flex; justify-content: space-between;
                        align-items: baseline; gap: 0.8rem; font-size: 0.9rem; }
  .cot-print-vigencia span { color: #5c5349; font-size: 0.8rem; }
  .factura-nota { margin-top: 0.7rem; font-size: 0.78rem; color: #8a8078; line-height: 1.5; }

  .edc-factura { margin-bottom: 1.4rem; break-inside: avoid; page-break-inside: avoid; }
  .edc-factura-head { font-size: 0.92rem; font-weight: 700; margin-bottom: 0.2rem;
                      border-bottom: 2px solid #1a1613; padding-bottom: 0.25rem; }
  .edc-factura-tot { text-align: right; font-size: 0.85rem; margin-top: 0.35rem; color: #5c5349; }
  .ticket-item-row { display: flex; justify-content: space-between; gap: 4px; }
  hr { border: none; border-top: 1px dashed #1a1613; margin: 5px 0; }

  /* barra de acción: solo en pantalla, nunca en el papel ni en el PDF */
  .barra-imprimir { position: sticky; top: 0; z-index: 9; display: flex; gap: 0.6rem; align-items: center;
                    flex-wrap: wrap; background: #1a1613; color: #fff; padding: 0.75rem 1rem;
                    font-family: -apple-system, system-ui, sans-serif; font-size: 0.82rem; }
  .barra-imprimir button { font: inherit; font-weight: 700; border: none; border-radius: 0.5rem;
                           padding: 0.6rem 1.1rem; background: #e11d48; color: #fff; cursor: pointer; }
  .barra-imprimir .ayuda { opacity: 0.75; }
  @media print {
    body { background: #fff; }
    .barra-imprimir { display: none !important; }
    .doc { max-width: none; margin: 0; padding: 0; box-shadow: none; }
  }
`;

const CSS_TICKET = `
  body { background: #fff; }
  .doc { width: 62mm; max-width: 62mm; margin: 0; padding: 3mm;
         font-family: "Courier New", monospace; font-size: 11px; line-height: 1.45; box-shadow: none; }
  .doc .marca-agua { width: 40%; opacity: 0.08; }
  @media print { .doc { width: 58mm; max-width: 58mm; padding: 2mm; } }
`;

/* Arma el documento completo, autocontenido: sus propios estilos, la marca de
   agua y un <base> para que las rutas relativas de los logos no salgan rotas. */
function armarDocumentoImpresion(idPlantilla, { conBarra = true } = {}) {
  const contenido = document.getElementById(idPlantilla).innerHTML;
  const esTicket = idPlantilla === "ticketPrint";
  const base = location.href.replace(/[^/]*$/, "");
  return `<!doctype html>
<html lang="es"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base href="${base}">
<title>ENTIMOTORS</title>
<style>${CSS_IMPRESION}${esTicket ? CSS_TICKET : ""}</style>
</head><body>
${conBarra ? `<div class="barra-imprimir">
  <button type="button" onclick="window.print()">🖨️ Imprimir o guardar PDF</button>
  <span class="ayuda">o usa el botón Compartir del navegador</span>
</div>` : ""}
<div class="doc">
  <img class="marca-agua" src="icons/logo-watermark-doc.png" alt="">
  ${contenido}
</div>
</body></html>`;
}

/* Le pasa el documento al service worker para que lo publique en una dirección
   real. Sin dirección real (about:blank) el iPhone no ofrece ni Imprimir ni
   Guardar en Archivos, que era justo el problema. */
function publicarDocumentoEnSW(html) {
  const sw = navigator.serviceWorker?.controller;
  if (!sw) return Promise.reject(new Error("sin service worker"));
  return new Promise((resolve, reject) => {
    const alResponder = (e) => {
      if (e.data?.tipo === "impresion-lista") { limpiar(); resolve(); }
      else if (e.data?.tipo === "impresion-fallo") { limpiar(); reject(new Error("no se pudo guardar")); }
    };
    const limpiar = () => {
      clearTimeout(temporizador);
      navigator.serviceWorker.removeEventListener("message", alResponder);
    };
    const temporizador = setTimeout(() => { limpiar(); reject(new Error("sin respuesta")); }, 3000);
    navigator.serviceWorker.addEventListener("message", alResponder);
    sw.postMessage({ tipo: "guardar-impresion", html });
  });
}

function imprimirPlantilla(idPlantilla, claseBody, ventana) {
  if (!ventana) {
    if (claseBody) document.body.classList.add(claseBody);
    window.print();
    if (claseBody) setTimeout(() => document.body.classList.remove(claseBody), 300);
    return;
  }

  const html = armarDocumentoImpresion(idPlantilla);
  publicarDocumentoEnSW(html)
    // ?t= evita que el navegador muestre la factura anterior desde su caché
    .then(() => { ventana.location.href = `impresion.html?t=${Date.now()}`; })
    .catch(() => {
      // respaldo si el service worker no está activo: se vuelca el HTML directo
      ventana.document.write(html);
      ventana.document.close();
    });
}

/* ================= ENVIAR UN DOCUMENTO COMO ARCHIVO =================
   Compartir la factura con el botón del navegador manda solo la *dirección*, y
   esa dirección (impresion.html) la publica el service worker únicamente dentro
   del teléfono que la generó: al que la recibe le llega un enlace roto. Y si en
   vez de eso la guardan desde el menú Compartir, el iPhone escribe un
   .webarchive, que no abre ningún Android ni ninguna PC. En los dos casos "le
   llega pero no la puede abrir".

   Lo único que funciona siempre es generar un archivo de verdad —una imagen o
   un PDF— y entregárselo al menú de compartir del sistema, que ya trae WhatsApp
   adentro. Una imagen además llega visible dentro del chat, sin que el cliente
   tenga que abrir nada. */

const CDN_HTML2CANVAS = "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js";
const CDN_JSPDF = "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/dist/jspdf.umd.min.js";

const scriptsExternos = new Map();
function cargarScriptExterno(url) {
  if (!scriptsExternos.has(url)) {
    scriptsExternos.set(url, new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = url;
      el.onload = () => resolve();
      // se borra del mapa para que un segundo intento (ya con señal) vuelva a probar
      el.onerror = () => { scriptsExternos.delete(url); el.remove(); reject(new Error("no se pudo descargar " + url)); };
      document.head.appendChild(el);
    }));
  }
  return scriptsExternos.get(url);
}

function nombreArchivoLimpio(texto) {
  return (texto || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "cliente";
}

/* Dibuja el documento en un <iframe> aparte y lo captura. Va en iframe —y no en
   un div escondido— para que use exactamente los mismos estilos que la versión
   impresa, sin que el CSS oscuro de la app se le meta encima. */
async function renderizarDocumentoACanvas(idPlantilla) {
  const esTicket = idPlantilla === "ticketPrint";
  const ancho = esTicket ? 360 : 794; // 794 px = el ancho de una hoja A4 a 96 dpi
  const marco = document.createElement("iframe");
  marco.setAttribute("aria-hidden", "true");
  marco.setAttribute("tabindex", "-1");
  // fuera de la pantalla, pero renderizado: con display:none el navegador no
  // calcula el diseño y la captura saldría en blanco.
  marco.style.cssText = `position:fixed; top:0; left:-20000px; border:0; opacity:0;
                         pointer-events:none; width:${ancho}px; height:2200px;`;
  document.body.appendChild(marco);

  try {
    const doc = marco.contentDocument;
    doc.open();
    doc.write(armarDocumentoImpresion(idPlantilla, { conBarra: false }));
    doc.close();

    // sin esperar a las imágenes, la marca de agua y el logo salen en blanco
    await Promise.all([...doc.images].map((img) =>
      img.complete ? Promise.resolve() : new Promise((listo) => { img.onload = img.onerror = listo; })
    ));
    if (doc.fonts?.ready) await doc.fonts.ready;

    const hoja = doc.querySelector(".doc");
    const alto = Math.max(hoja.scrollHeight, doc.body.scrollHeight) + 40;
    marco.style.height = `${alto}px`;
    // dos cuadros para que el navegador termine de reacomodar con la altura nueva
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    await cargarScriptExterno(CDN_HTML2CANVAS);
    return await window.html2canvas(hoja, {
      backgroundColor: "#ffffff",
      scale: esTicket ? 4 : 2, // el ticket es angosto, necesita más resolución para leerse
      useCORS: true,
      logging: false,
      windowWidth: ancho,
      windowHeight: alto,
    });
  } finally {
    marco.remove();
  }
}

function canvasABlob(canvas, tipo, calidad) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no se pudo generar la imagen"))), tipo, calidad);
  });
}

async function canvasAPdf(canvas, esTicket) {
  await cargarScriptExterno(CDN_JSPDF);
  const { jsPDF } = window.jspdf;
  const imagen = canvas.toDataURL("image/jpeg", 0.92);

  if (esTicket) {
    // el ticket no es una hoja A4: el PDF se hace del tamaño exacto del rollo
    const ancho = 58, alto = (canvas.height / canvas.width) * ancho;
    const pdf = new jsPDF({ unit: "mm", format: [ancho, alto], orientation: "portrait" });
    pdf.addImage(imagen, "JPEG", 0, 0, ancho, alto);
    return pdf.output("blob");
  }

  const MARGEN = 8, ANCHO = 210 - MARGEN * 2, ALTO_PAGINA = 297 - MARGEN * 2;
  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  const altoTotal = (canvas.height / canvas.width) * ANCHO;

  if (altoTotal <= ALTO_PAGINA) {
    pdf.addImage(imagen, "JPEG", MARGEN, MARGEN, ANCHO, altoTotal);
    return pdf.output("blob");
  }

  // más largo que una hoja (un estado de cuenta con varias facturas): se corta
  // en franjas del alto de una página, una por página.
  const pxPorPagina = Math.floor((ALTO_PAGINA / ANCHO) * canvas.width);
  const franja = document.createElement("canvas");
  franja.width = canvas.width;
  const ctx = franja.getContext("2d");
  for (let y = 0, pagina = 0; y < canvas.height; y += pxPorPagina, pagina++) {
    const altoFranja = Math.min(pxPorPagina, canvas.height - y);
    franja.height = altoFranja;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, franja.width, altoFranja);
    ctx.drawImage(canvas, 0, y, canvas.width, altoFranja, 0, 0, canvas.width, altoFranja);
    if (pagina > 0) pdf.addPage();
    pdf.addImage(franja.toDataURL("image/jpeg", 0.92), "JPEG", MARGEN, MARGEN, ANCHO, (altoFranja / canvas.width) * ANCHO);
  }
  return pdf.output("blob");
}

/* El archivo se prepara al abrir el modal, no al tocar "Enviar": el navegador
   solo abre el menú de compartir mientras el toque sigue "fresco", y armar la
   imagen tarda un segundo. Para cuando la persona toca Enviar, ya está hecho.
   De paso ve una vista previa de lo que va a mandar. */
let docCompartir = null; // { idPlantilla, nombreBase, titulo, texto, formato, archivo }

function abrirCompartirDoc(datos) {
  if (!datos) return;
  docCompartir = { ...datos, formato: "imagen", archivo: null };
  document.getElementById("compartirDocTitulo").textContent = datos.titulo;
  document.querySelectorAll("#compartirDocFormato .seg-opt").forEach((b) =>
    b.classList.toggle("active", b.dataset.formato === "imagen"));
  document.getElementById("modalCompartirDoc").classList.add("active");
  prepararArchivoCompartir();
}

function cerrarCompartirDoc() {
  docCompartir = null;
  const img = document.getElementById("compartirDocImg");
  if (img.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
  img.removeAttribute("src");
  document.getElementById("modalCompartirDoc").classList.remove("active");
}

async function prepararArchivoCompartir() {
  const ctx = docCompartir;
  if (!ctx) return;
  const estado = document.getElementById("compartirDocEstado");
  const img = document.getElementById("compartirDocImg");
  const ficha = document.getElementById("compartirDocArchivo");
  const btnEnviar = document.getElementById("btnCompartirDocEnviar");
  const btnBajar = document.getElementById("btnCompartirDocDescargar");

  btnEnviar.disabled = btnBajar.disabled = true;
  img.style.display = ficha.style.display = "none";
  if (img.src.startsWith("blob:")) URL.revokeObjectURL(img.src);
  img.removeAttribute("src");
  estado.style.display = "flex";
  estado.classList.remove("error");
  estado.innerHTML = `<span class="compartir-spinner"></span> Preparando ${ctx.formato === "pdf" ? "el PDF" : "la imagen"}…`;

  try {
    const canvas = await renderizarDocumentoACanvas(ctx.idPlantilla);
    // si mientras tanto cambiaron de formato o cerraron, este resultado ya no sirve
    if (docCompartir !== ctx) return;

    const esPdf = ctx.formato === "pdf";
    const blob = esPdf
      ? await canvasAPdf(canvas, ctx.idPlantilla === "ticketPrint")
      : await canvasABlob(canvas, "image/jpeg", 0.92);
    if (docCompartir !== ctx) return;

    const nombre = `${ctx.nombreBase}.${esPdf ? "pdf" : "jpg"}`;
    ctx.archivo = new File([blob], nombre, { type: esPdf ? "application/pdf" : "image/jpeg" });

    estado.style.display = "none";
    if (esPdf) {
      document.getElementById("compartirDocNombre").textContent = nombre;
      document.getElementById("compartirDocPeso").textContent = `${Math.max(1, Math.round(blob.size / 1024))} KB · listo para enviar`;
      ficha.style.display = "flex";
    } else {
      img.src = URL.createObjectURL(blob);
      img.style.display = "block";
    }
    btnEnviar.disabled = btnBajar.disabled = false;
  } catch (err) {
    if (docCompartir !== ctx) return;
    estado.style.display = "block";
    estado.classList.add("error");
    estado.textContent = navigator.onLine
      ? "No se pudo preparar el archivo. Puedes usar el botón de imprimir."
      : "La primera vez hace falta internet para preparar el archivo. Conéctate y vuelve a intentarlo.";
  }
}

document.getElementById("compartirDocFormato").addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-opt");
  if (!btn || !docCompartir || btn.dataset.formato === docCompartir.formato) return;
  document.querySelectorAll("#compartirDocFormato .seg-opt").forEach((b) => b.classList.toggle("active", b === btn));
  // objeto nuevo a propósito: así la preparación anterior se descarta sola
  docCompartir = { ...docCompartir, formato: btn.dataset.formato, archivo: null };
  prepararArchivoCompartir();
});

function descargarArchivoCompartir() {
  const archivo = docCompartir?.archivo;
  if (!archivo) return;
  const url = URL.createObjectURL(archivo);
  const a = document.createElement("a");
  a.href = url;
  a.download = archivo.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

document.getElementById("btnCompartirDocEnviar").addEventListener("click", () => {
  const ctx = docCompartir;
  if (!ctx?.archivo) return;
  // ni un solo await antes de share(): el navegador solo lo permite mientras el
  // toque sigue vigente (el mismo motivo por el que WhatsApp e imprimir se
  // abren de inmediato). Por eso el archivo ya viene preparado de antes.
  if (navigator.canShare?.({ files: [ctx.archivo] })) {
    navigator.share({ files: [ctx.archivo], title: ctx.titulo, text: ctx.texto })
      .then(() => { cerrarCompartirDoc(); toast("Documento compartido"); })
      .catch((err) => {
        if (err?.name === "AbortError") return; // canceló el menú, no es un error
        toast("No se pudo abrir el menú de compartir — descárgalo y adjúntalo", "off");
      });
    return;
  }
  // navegadores que no comparten archivos (PC sobre todo): se descarga y se adjunta a mano
  descargarArchivoCompartir();
  toast("Este navegador no comparte archivos: se descargó para que lo adjuntes", "off");
});

document.getElementById("btnCompartirDocDescargar").addEventListener("click", descargarArchivoCompartir);
document.getElementById("btnCompartirDocCerrar").addEventListener("click", cerrarCompartirDoc);

let deferredInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
});

function wireInstallGate() {
  document.getElementById("btnInstallApp").addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
    } else {
      toast("Este navegador no ofrece instalación con un clic aquí — usa el menú ⋮ y busca \"Instalar aplicación\"", "off");
    }
  });
  document.getElementById("devBypassLink").addEventListener("click", (e) => {
    e.preventDefault();
    sessionStorage.setItem("enti_dev_bypass", "1");
    location.reload();
  });
}

/* ================= GATE 2: login ================= */
function readSession() {
  try { return JSON.parse(localStorage.getItem("enti_session") || "null"); } catch { return null; }
}
/* Un correo entra por Supabase; un usuario suelto, por la lista local de
   siempre. Los dos caminos conviven a propósito: mientras la información viva
   en el teléfono, el taller tiene que poder entrar sin señal. */
function pareceCorreo(v) { return /.+@.+\..+/.test(v); }

function sesionDesdePerfil(perfil, correo) {
  // perfilId es el identificador ESTABLE de la persona (perfiles.id en
  // Supabase). Es lo que se guarda en las citas y órdenes que crea, para que
  // el trabajo siga siendo suyo aunque cambie de nombre. En una sesión local
  // (lista TEAM, sin cuenta) vale null, y eso es válido: ver identidadMecanico().
  return { user: correo, uid: perfil.uid, perfilId: perfil.uid || perfil.id || null,
           nombre: perfil.nombre, telefono: "", rol: perfil.rol, origen: "supabase",
           // lo comprueba el portero: una cuenta dada de baja no abre ninguna base
           activo: perfil.activo !== false };
}

/* 3.15.1 (LOGIN-ESTADO): antes decía «Conectado al servidor» solo porque el aparato tenía internet (navigator.onLine), aunque el
   servidor no contestara; y sin señal ofrecía «acceso local», que en el producto publicado no existe (solo con config-local.js).
   Ahora dice solo lo que sabe: si hay internet o no. Lo del servidor lo dice el intento de entrar (ver el submit), sin llamar al
   servidor solo por abrir la app: sin sesión no se le habla. */
const loginLocalDisponible = () => PERMITE_LOGIN_LOCAL && modoDesarrollo();
const AVISO_SERVIDOR_NO_RESPONDE = "El servidor no responde ahora. Revisa la conexión y vuelve a intentarlo en un momento.";
function pintarModoLogin() {
  const el = document.getElementById("loginModo");
  if (!el) return;
  const hay = window.Auth && Auth.disponible();
  el.textContent = !hay ? ""
    : navigator.onLine ? "Con internet — entra con tu correo."
    : loginLocalDisponible() ? "Sin señal — solo acceso local." : "Sin señal — para entrar hace falta internet.";
}

let loginGateCableado = false;
function wireLoginGate() {
  // Idempotente: el portero puede mostrar el login en un arranque donde
  // arrancarConSesion() ya lo había cableado, y duplicar el listener haría que
  // cada intento de entrar se procesara dos veces.
  if (loginGateCableado) return;
  loginGateCableado = true;
  pintarModoLogin();
  window.addEventListener("online", pintarModoLogin);
  window.addEventListener("offline", pintarModoLogin);

  document.getElementById("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const entrada = document.getElementById("loginUser").value.trim();
    const p = document.getElementById("loginPass").value;
    const errEl = document.getElementById("loginError");
    const btn = e.target.querySelector('button[type=submit]');
    errEl.textContent = "";

    // ── camino Supabase ──
    if (pareceCorreo(entrada) && window.Auth && Auth.disponible()) {
      btn.disabled = true; btn.textContent = "Entrando…";
      const r = await Auth.iniciarSesion(entrada.toLowerCase(), p);
      btn.disabled = false; btn.textContent = "Entrar";
      document.getElementById("loginPass").value = "";   // la contraseña no se queda en el DOM
      if (!r.ok) {
        errEl.textContent =
          r.motivo === "credenciales-invalidas" ? "Correo o contraseña incorrectos." :
          r.motivo === "cuenta-desactivada"     ? "Esta cuenta está dada de baja. Habla con el administrador." :
          r.motivo === "sin-perfil"             ? "La cuenta existe pero no tiene perfil asignado." :
          r.motivo === "sin-conexion"           ? (loginLocalDisponible() ? "Sin conexión con el servidor. Entra con tu usuario local."
                                                                          : "Sin conexión con el servidor. Revisa tu internet y vuelve a intentarlo.") :
                                                  "No se pudo entrar. Inténtalo de nuevo.";
        // con internet pero sin respuesta: el aviso de arriba lo dice (sin internet ya lo decía «Sin señal»)
        if (r.motivo === "sin-conexion" && navigator.onLine) { const m = document.getElementById("loginModo"); if (m) m.textContent = AVISO_SERVIDOR_NO_RESPONDE; }
        return;
      }
      entrarConSesion(sesionDesdePerfil(r.datos, entrada.toLowerCase()));
      return;
    }

    // ── camino local (sin red, o usuario del equipo sin correo) ──
    /* En «Mi Trabajo» este camino no existe, y se corta ANTES de mirar la lista
       TEAM o de llamar a claveLocal(). No depende de que config-local.js dé
       404: aunque alguien inyecte window.ENTIMOTORS_LOCAL en la consola, por
       aquí no se pasa. */
    if (!PERMITE_LOGIN_LOCAL) {
      errEl.textContent = "Aquí se entra solo con tu correo y contraseña de ENTIMOTORS.";
      return;
    }
    const u = entrada.toLowerCase();
    const miembro = TEAM.find(t => t.user === u);
    const clave = miembro && claveLocal(miembro.user);
    const found = miembro && typeof clave === "string" && clave === p ? miembro : null;
    if (!found) {
      errEl.textContent = pareceCorreo(entrada) && !navigator.onLine
        ? "Sin conexión: para entrar con correo hace falta señal."
        : "Usuario o contraseña incorrectos.";
      return;
    }
    document.getElementById("loginPass").value = "";
    entrarConSesion({ user: found.user, nombre: found.nombre, telefono: found.telefono,
                      rol: found.rol, origen: "local" });
  });
}

/* El desarrollador no entra al taller: mientras los datos vivan en IndexedDB,
   RLS no puede protegerlos, y su rol existe precisamente para no verlos. */
function entrarConSesion(session) {
  // El panel técnico solo existe en el taller; en «Mi Trabajo» al desarrollador
  // lo rechaza el portero como a cualquier otro rol que no sea mecánico.
  if (!ES_APP_MECANICOS && session.rol === "desarrollador") {
    const errEl = document.getElementById("loginError");
    errEl.innerHTML = mensajeCuentaTecnica();
    if (window.Auth) Auth.cerrarSesion();
    return;
  }
  /* Se comprueba ANTES de guardar la sesión: una cuenta que no es de este
     producto no deja rastro en el dispositivo. */
  const admitida = sesionAdmitida(session);
  if (!admitida.ok) { denegarSesion(admitida.motivo); return; }
  localStorage.setItem("enti_session", JSON.stringify(session));
  document.getElementById("gateLogin").classList.remove("active");
  startApp(session);
}
document.getElementById("btnLogout").addEventListener("click", async () => {
  // Cerrar sesión NO borra nada del taller: ni clientes, ni inventario, ni
  // órdenes, ni la configuración. Solo se va la sesión.
  limpiarFormClave();   // SECURITY-1E: nada escrito en Ajustes → Seguridad sobrevive al cierre de sesión
  detenerRealtime();    // 3.15: el canal de esta persona se cierra antes de que entre otra
  if (window.Auth && Auth.estado().conSesion) { try { await Auth.cerrarSesion(); } catch (e) {} }
  localStorage.removeItem("enti_session");
  location.reload();
});

/* ================= modo claro / oscuro ================= */
// el <script> inline en <head> ya aplicó el tema guardado antes de pintar;
// aquí solo hace falta que el botón muestre el estado correcto y lo cambie.
function temaActual() {
  const explicito = document.documentElement.getAttribute("data-theme");
  if (explicito === "light" || explicito === "dark") return explicito;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}
function actualizarBotonTema() {
  const btn = document.getElementById("btnTema");
  if (!btn) return;
  // sin innerHTML: el SVG ya está en index.html; aquí solo cambian el símbolo y el texto
  const oscuro = temaActual() === "dark";
  document.getElementById("btnTemaIcono")?.setAttribute("href", oscuro ? "#i-sol" : "#i-luna");
  const texto = document.getElementById("btnTemaTexto");
  if (texto) texto.textContent = oscuro ? "Modo claro" : "Modo oscuro";
  else btn.textContent = oscuro ? "Modo claro" : "Modo oscuro";
}
document.getElementById("btnTema").addEventListener("click", () => {
  const nuevo = temaActual() === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", nuevo);
  localStorage.setItem("enti_theme", nuevo);
  actualizarBotonTema();
});
actualizarBotonTema();

/* ================= navegación entre vistas ================= */
/* Qué vistas puede abrir un rol. Hasta ahora los permisos solo escondían el
   botón del menú, así que showView("finanzas") desde la consola —o cualquier
   código que se equivocara de destino— abría la sección igual. Esto lo cierra.

   OJO, y es importante: esto es una defensa de la interfaz, NO seguridad de
   los datos. Todo lo que se ve vive en IndexedDB, en el propio teléfono, y ahí
   no hay nada que impida leerlo por otros medios. La barrera de verdad son las
   políticas RLS del servidor, que todavía no distinguen entre miembros del
   equipo (ver informe de Fase 4A). Esto evita el acceso accidental y el
   "me equivoqué de botón"; no evita a alguien decidido con su propio dispositivo. */
function puedeVerVista(name) {
  if (!currentUser) return true;              // durante el arranque no hay rol todavía
  if (VISTAS_OCULTAS_POR_ROL[currentUser.rol] === null) return false;  // desarrollador
  return !vistasOcultasParaSesion().includes(name);
}

function showView(name) {
  if (!puedeVerVista(name)) {
    toast("No tienes acceso a esa sección", "off");
    return false;   // quien despacha no debe renderizar la vista tampoco
  }
  // SECURITY-1E: al salir de Ajustes no queda ninguna contraseña escrita ni a la vista
  if (name !== "ajustes") limpiarFormClave();
  if (name !== "ajustes") limpiarFormPinProp();   // 3.15 (Bloque 4): tampoco queda un PIN escrito
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  document.getElementById(`view-${name}`).classList.add("active");
  document.querySelectorAll(".nav-item[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === name));
  document.getElementById("fabHome").classList.toggle("fab-hidden", name === "dashboard");
  closeMobileSidebar();
  return true;
}

document.getElementById("fabHome").addEventListener("click", () => {
  showView("dashboard");
  renderByView.dashboard();
});

/* ================= menú hamburguesa (mobile/tablet) ================= */
function openMobileSidebar() {
  document.getElementById("sidebar").classList.add("open");
  document.getElementById("sidebarBackdrop").classList.add("open");
}
function closeMobileSidebar() {
  document.getElementById("sidebar").classList.remove("open");
  document.getElementById("sidebarBackdrop").classList.remove("open");
}
document.getElementById("btnMenuToggle").addEventListener("click", () => {
  document.getElementById("sidebar").classList.contains("open") ? closeMobileSidebar() : openMobileSidebar();
});
document.getElementById("sidebarBackdrop").addEventListener("click", closeMobileSidebar);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMobileSidebar(); });

/* ================= cerrar cualquier modal al tocar fuera de él ================= */
document.querySelectorAll(".modal-bg").forEach(bg => {
  bg.addEventListener("click", (e) => {
    if (e.target !== bg) return;
    const cancelBtn = bg.querySelector(".modal-actions button.ghost");
    if (cancelBtn) cancelBtn.click(); else bg.classList.remove("active");
  });
});

/* ================= buscador global (Ctrl+K) ================= */
function abrirBuscadorGlobal() {
  document.getElementById("modalBuscarGlobal").classList.add("active");
  const input = document.getElementById("buscarGlobalInput");
  input.value = "";
  document.getElementById("buscarGlobalResultados").innerHTML = "";
  setTimeout(() => input.focus(), 50);
}
function cerrarBuscadorGlobal() { document.getElementById("modalBuscarGlobal").classList.remove("active"); }

document.getElementById("btnBuscarGlobal").addEventListener("click", abrirBuscadorGlobal);
document.getElementById("btnCerrarBuscarGlobal").addEventListener("click", cerrarBuscadorGlobal);
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); abrirBuscadorGlobal(); }
});

document.getElementById("buscarGlobalInput").addEventListener("input", async (e) => {
  const q = e.target.value.trim().toLowerCase();
  const box = document.getElementById("buscarGlobalResultados");
  if (!q) { box.innerHTML = ""; return; }

  const [clientes, motos, ordenes, inventario, cotizaciones] = await Promise.all([
    DB.getAll("clientes"), DB.getAll("motos"), DB.getAll("ordenes"), DB.getAll("inventario"), DB.getAll("cotizaciones"),
  ]);
  const resultados = [];
  const clientePorId = indicePor(clientes), primeraMotoDe = indicePor(motos, "clienteId");

  clientes.filter(c => c.nombre.toLowerCase().includes(q) || (c.telefono || "").includes(q)).forEach(c => {
    const moto = primeraMotoDe.get(c.id);
    resultados.push({
      ic: "persona", tipo: "Cliente", titulo: c.nombre,
      sub: moto ? `${moto.marca} ${moto.modelo} · ${moto.placa || "sin placa"}` : "sin moto registrada",
      onClick: () => { cerrarBuscadorGlobal(); showView("clientes"); renderClientes(); openClienteDetalle(c.id); },
    });
  });
  motos.filter(m => (m.placa || "").toLowerCase().includes(q) && !(m.clienteId && clientePorId.get(m.clienteId)?.nombre.toLowerCase().includes(q))).forEach(m => {
    const cliente = clientePorId.get(m.clienteId);
    resultados.push({
      ic: "moto", tipo: "Moto", titulo: `${m.marca} ${m.modelo} — ${m.placa || "sin placa"}`, sub: cliente?.nombre || "sin cliente asociado",
      onClick: () => { cerrarBuscadorGlobal(); showView("clientes"); renderClientes(); if (cliente) openClienteDetalle(cliente.id); },
    });
  });
  ordenes.filter(o => (o.falla || "").toLowerCase().includes(q)).forEach(o => {
    const cliente = clientePorId.get(o.clienteId);
    resultados.push({
      ic: "orden", tipo: "Orden", titulo: `Orden #${o.id} — ${STAGES.find(s => s.key === o.estado)?.label || o.estado}`, sub: cliente?.nombre || "",
      onClick: () => { cerrarBuscadorGlobal(); showView("ordenes"); openOrder(o.id); },
    });
  });
  cotizaciones.filter(c => (c.clienteNombre || "").toLowerCase().includes(q)
      || (c.diagnostico || "").toLowerCase().includes(q)
      || (c.motoDesc || "").toLowerCase().includes(q)).forEach(c => {
    const est = estadoCotizacion(c);
    resultados.push({
      ic: "cotizacion", tipo: "Cotización", titulo: `Cotización #${c.id} — ${c.clienteNombre}`,
      sub: `${COT_ESTADO_LABEL[est]} · ${money(totalCotizacion(c))}`,
      onClick: () => { cerrarBuscadorGlobal(); showView("cotizaciones"); renderCotizaciones(); abrirCotizacionDetalle(c.id); },
    });
  });
  inventario.filter(r => r.nombre.toLowerCase().includes(q) || (r.codigoBarras || "").toLowerCase().includes(q)).forEach(r => {
    resultados.push({
      // precioVenta es el campo al día; precio queda de respaldo para los
      // registros viejos que se importaron antes de que existiera
      ic: "inventario", tipo: "Repuesto", titulo: r.nombre, sub: `${r.cantidad} en stock · ${money(r.precioVenta ?? r.precio)}`,
      onClick: () => { cerrarBuscadorGlobal(); showView("inventario"); renderInventario(); openRepuestoDetalle(r.id); },
    });
  });

  box.innerHTML = resultados.length
    ? resultados.slice(0, 20).map((r, i) => `
      <div class="search-result-row" data-i="${i}">
        <span class="ic">${icono(r.ic)}</span>
        <div class="txt"><b>${esc(r.titulo)}</b><span class="sub">${esc(r.tipo)}${r.sub ? " · " + esc(r.sub) : ""}</span></div>
      </div>`).join("")
    : `<div class="empty" style="padding:1rem 0;">Sin resultados</div>`;
  box.querySelectorAll(".search-result-row").forEach((el, i) => el.addEventListener("click", () => resultados[i].onClick()));
});

/* ================= centro de notificaciones ================= */
async function renderNotificaciones() {
  const [citasAll, motos, inventario, cotizaciones] = await Promise.all([
    DB.getAll("citas"), DB.getAll("motos"), DB.getAll("inventario"), DB.getAll("cotizaciones"),
  ]);
  const avisos = [];

  citasAll.filter(c => !citaCerrada(c) && citaWhenInfo(c).diffDays === 0).forEach(c => {
    avisos.push({ ic: "cita", titulo: "Cita hoy", sub: c.motivo || "Sin motivo especificado", onClick: () => { showView("citas"); renderCitasList(); } });
  });
  motos.filter(m => ["due", "soon"].includes(mantStatus(m).cls)).forEach(m => {
    avisos.push({ ic: "mantenimiento", titulo: `Mantenimiento: ${m.marca} ${m.modelo}`, sub: mantStatus(m).cls === "due" ? "Vencido" : "Por vencer", onClick: () => { showView("clientes"); renderClientes(); } });
  });
  inventario.filter(r => r.cantidad <= (r.stockMinimo ?? 3)).forEach(r => {
    avisos.push({ ic: "stock-bajo", titulo: `Stock bajo: ${r.nombre}`, sub: `Quedan ${r.cantidad}`, onClick: () => { showView("inventario"); renderInventario(); } });
  });
  // una cotización a punto de vencer es plata que se puede perder por no llamar
  cotizaciones.filter(c => estadoCotizacion(c) === "pendiente" && diasParaVencer(c) <= DIAS_AVISO_VENCIMIENTO).forEach(c => {
    const dias = diasParaVencer(c);
    avisos.push({
      ic: "cotizacion",
      titulo: `Cotización por vencer: ${c.clienteNombre}`,
      sub: `${money(totalCotizacion(c))} · ${dias <= 0 ? "vence hoy" : dias === 1 ? "vence mañana" : `vence en ${dias} días`}`,
      onClick: () => { showView("cotizaciones"); renderCotizaciones(); abrirCotizacionDetalle(c.id); },
    });
  });

  const badge = document.getElementById("notifBadge");
  if (avisos.length) { badge.style.display = "flex"; badge.textContent = avisos.length; } else { badge.style.display = "none"; }

  document.getElementById("notifLista").innerHTML = avisos.length
    ? avisos.map((a, i) => `<div class="notif-row" data-i="${i}"><span class="ic">${icono(a.ic)}</span><div class="txt"><b>${esc(a.titulo)}</b><span>${esc(a.sub)}</span></div></div>`).join("")
    : `<div class="notif-row" style="cursor:default;"><div class="txt"><span>Todo al día — sin avisos pendientes.</span></div></div>`;
  document.getElementById("notifLista").querySelectorAll(".notif-row[data-i]").forEach((el, i) => {
    el.addEventListener("click", () => { avisos[i].onClick(); document.getElementById("notifPanel").classList.remove("open"); });
  });
}

document.getElementById("btnNotificaciones").addEventListener("click", async () => {
  const panel = document.getElementById("notifPanel");
  if (panel.classList.contains("open")) { panel.classList.remove("open"); return; }
  await renderNotificaciones();
  panel.classList.add("open");
});
document.addEventListener("click", (e) => {
  const wrap = document.getElementById("notifPanel").closest(".topbar-icon-wrap");
  if (!wrap.contains(e.target)) document.getElementById("notifPanel").classList.remove("open");
});

document.getElementById("btnCuenta")?.addEventListener("click", () => {
  document.getElementById("accountPanel").classList.toggle("open");
});
document.addEventListener("click", (e) => {
  const wrap = document.getElementById("accountWrap");
  if (wrap && !wrap.contains(e.target)) document.getElementById("accountPanel").classList.remove("open");
});
const renderByView = {
  "mi-trabajo": () => renderMiTrabajo(),
  mensajes: () => renderMensajes(),
  dashboard: () => renderDashboard(),
  ordenes: () => renderOrdersList(),
  cotizaciones: () => renderCotizaciones(),
  citas: () => renderCitasList(),
  clientes: () => renderClientes(),
  inventario: () => renderInventario(),
  pos: () => renderPOS(),
  finanzas: () => renderFinanzas(),
  creditos: () => renderCreditos(),
  ajustes: () => renderAjustes(),
  // vive en usuarios.js: habla con el api-server, no con IndexedDB
  usuarios: () => window.PantallaUsuarios?.render(),
};
document.querySelectorAll(".nav-item[data-view]").forEach(btn => {
  btn.addEventListener("click", () => {
    if (btn.dataset.view === "web-cms") { abrirGestorWeb(); closeMobileSidebar(); return; }   // 3.15 (Bloque 6): panel real, otra pestaña
    if (showView(btn.dataset.view)) renderByView[btn.dataset.view]?.();
  });
});

// botones de "acceso rápido" en la página principal: mismos destinos que el
// menú hamburguesa, mismo despacho de render. Cuáles se ven lo decide
// aplicarPermisosPorRol (puedeVerVista), igual que en el menú.
document.querySelectorAll(".qa-btn[data-view]").forEach(btn => {
  btn.addEventListener("click", () => {
    if (btn.dataset.view === "web-cms") { abrirGestorWeb(); closeMobileSidebar(); return; }   // 3.15 (Bloque 6): panel real, otra pestaña
    if (showView(btn.dataset.view)) renderByView[btn.dataset.view]?.();
  });
});

/* ================= widgets compartidos (mini-tarjetas clicables) ================= */
// 3.15 (Bloque 3): mes EMPRESARIAL (America/Tegucigalpa), no el del reloj del dispositivo ni el UTC
function sameMonth(a, b) { return FechaNegocio.mismoMes(a, b); }
function countMantenimientos(motos) { return motos.filter(m => ["due", "soon"].includes(mantStatus(m).cls)).length; }

// items: { ic, val, lbl, active?, goto? (navega a otra vista) | onClick? (ej. aplicar un filtro en la misma vista) }
function renderWidgetRow(containerId, items) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.innerHTML = items.map((m, i) => `
    <button type="button" class="widget-mini ${m.active ? "active" : ""}" data-i="${i}"><span class="ic">${icono(m.ic)}</span><span class="val">${m.val}</span><span class="lbl">${esc(m.lbl)}</span></button>
  `).join("");
  el.querySelectorAll(".widget-mini").forEach((btn, i) => {
    const item = items[i];
    if (item.goto) {
      btn.addEventListener("click", () => {
        if (!showView(item.goto)) return;
        document.querySelectorAll(".nav-item[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === item.goto));
        renderByView[item.goto]?.();
      });
    } else if (item.onClick) {
      btn.addEventListener("click", item.onClick);
    }
  });
}

/* ================= DASHBOARD ================= */
/* ── MI TRABAJO ───────────────────────────────────────────────────────────
   La pantalla del mecánico. No es el panel del taller recortado: es su lista
   de trabajo y nada más.

   Filtra por esTrabajoPropio(), es decir, por uuid. Sobre la base aislada del
   mecánico ese filtro debería ser redundante —ahí solo debería haber lo suyo—
   pero se hace igual: si algún día un error de sincronización mete de más, la
   pantalla no lo enseña. */
async function renderMiTrabajo() {
  const [citas, ordenes, clientes, motos] = await Promise.all([
    DB.getAll("citas"), DB.getAll("ordenes"), DB.getAll("clientes"), DB.getAll("motos"),
  ]);
  const clientePorId = indicePor(clientes), motoPorId = indicePor(motos);
  const nombreCliente = (id) => clientePorId.get(id)?.nombre || "Cliente";
  const telCliente = (id) => clientePorId.get(id)?.telefono || "";
  const motoDe = (id) => motoPorId.get(id);

  document.getElementById("miTrabajoSub").textContent =
    `${currentUser?.nombre || ""} · acceso para mecánicos.`;
  // 3.15 (Bloque 3): mensajes del administrador y estado de los avisos en vivo
  pintarEstadoVivo();
  await renderMensajesMiTrabajo();
  await pintarBadgeMensajes();

  await renderMiRendimiento();
  await renderTrabajosRapidos();

  await renderCitasMecanico(citas, nombreCliente, telCliente);

  const abiertas = ordenes.filter(esTrabajoPropio).filter(o => o.estado !== "entregado");
  const entregadas = ordenes.filter(esTrabajoPropio).filter(o => o.estado === "entregado");
  // SYNC-6: con cuenta real de nube, la orden ya trae cliente/moto aplanados (ver openOrder); las cuentas
  // locales de TEAM (sin perfilId de verdad) siguen resolviendo por id contra la base del dispositivo, igual
  // que siempre — esRealDeNube distingue exactamente ese caso.
  const esRealDeNube = esMecanicoCuenta();
  const tarjeta = (o, historial) => {
    const motoTxt = esRealDeNube ? (o.motoMarca ? `${o.motoMarca} ${o.motoModelo || ""}`.trim() : "Moto")
      : (() => { const m = motoDe(o.motoId); return m ? `${m.marca} ${m.modelo}` : "Moto"; })();
    const placa = esRealDeNube ? o.motoPlaca : motoDe(o.motoId)?.placa;
    const clienteTxt = esRealDeNube ? (o.clienteNombre || "Cliente") : nombreCliente(o.clienteId);
    return `<div class="card orden-mia" data-id="${o.id}" style="margin-bottom:0.6rem; cursor:pointer;">
      <div style="display:flex; justify-content:space-between; gap:0.6rem; align-items:baseline;">
        <b>#${o.id} — ${esc(motoTxt)}</b>
        <span class="pill ${esc(o.estado)}">${esc(etiquetaEtapa(o.estado))}</span>
      </div>
      <div class="meta">${esc(clienteTxt)}${placa ? " · placa " + esc(placa) : ""}</div>
      <div class="meta">${esc(o.falla || "Sin descripción de la falla")}</div>
      ${historial ? `<div class="meta">Solo lectura — trabajo entregado.</div>` : ""}
    </div>`;
  };
  document.getElementById("miTrabajoOrdenes").innerHTML = abiertas.length
    ? abiertas.map(o => tarjeta(o, false)).join("")
    : `<div class="card"><p style="color:var(--text-muted); margin:0;">No hay órdenes abiertas en este dispositivo.</p></div>`;
  document.getElementById("miTrabajoHistorial").innerHTML = entregadas.length
    ? entregadas.map(o => tarjeta(o, true)).join("")
    : `<div class="card"><p style="color:var(--text-muted); margin:0;">Todavía no hay trabajos entregados en este dispositivo.</p></div>`;

  document.querySelectorAll(".orden-mia").forEach(el => {
    el.addEventListener("click", () => openOrder(Number(el.dataset.id)));
  });
}

/* ================= 3.17.0 · MI TRABAJO · «＋ TRABAJO RÁPIDO» =================
   El mecánico anota un trabajo suelto (sin orden) y cómo le pagaron. Sube por el outbox con registrar_trabajo_rapido (sin señal queda en
   la cola); el dueño lo confirma («Recibí el dinero», entra a caja) o lo rechaza desde el Taller. Aquí solo se muestra el estado
   propio del trabajo. La copia local provisional lleva el MISMO uid: la versión del servidor la reemplaza, nunca se duplica. */
async function trabajosRapidosLocales() {
  if (!syncBd) return [];
  try { return await syncBd.datos.todos("trabajos_rapidos"); } catch (e) { return []; }
}
let trabajosRapidosPullEn = 0;
async function renderTrabajosRapidos(sinPull) {
  const caja = document.getElementById("miTrabajoRapidoBox");
  if (!caja) return;
  caja.style.display = esMecanicoCuenta() && syncBd ? "" : "none";
  if (caja.style.display === "none") return;
  // sin aviso en vivo para esta tabla: al abrir Mi trabajo se pregunta a la nube (como mucho cada 15 s) y se repinta solo si algo cambió
  if (!sinPull && isOnline() && Date.now() - trabajosRapidosPullEn > 15000) {
    trabajosRapidosPullEn = Date.now();
    syncMotor.pull("trabajos_rapidos").then((r) => { if (r && r.ok) renderTrabajosRapidos(true); }).catch(() => {});
  }
  const hoy = FechaNegocio.hoy();
  const [todos, ops] = await Promise.all([trabajosRapidosLocales(), syncBd.outbox.todos().catch(() => [])]);
  const lista = todos.filter((t) => t.mecanicoUid === currentUser.perfilId && FechaNegocio.diaDe(t.ocurrioEn) === hoy)
    .sort((a, b) => (b.ocurrioEn || 0) - (a.ocurrioEn || 0));
  const cont = document.getElementById("miTrabajoRapidos");
  if (!lista.length) { cont.innerHTML = `<div class="card"><p style="color:var(--text-muted); margin:0;">Hoy no has anotado trabajos rápidos.</p></div>`; return; }
  cont.innerHTML = lista.map((t) => {
    const op = ops.find((o) => o.rpc === "registrar_trabajo_rapido" && o.uid === t.uid);
    let estado, clase = "soon", quitar = "";
    if (op && op.estado === "rejected") { estado = `No se registró: ${esc(op.error?.mensaje || "rechazado")}`; clase = "due"; quitar = `<button type="button" class="btn small ghost" data-quitar-trabajo="${t.id}" data-seq="${op.seq}">Quitar</button>`; }
    else if (t.estado === "confirmado") { estado = "Recibido por el dueño"; clase = "ok"; }
    else if (t.estado === "rechazado") { estado = `No recibido: ${esc(t.rechazoMotivo || "sin motivo")}`; clase = "due"; }
    else estado = op || t._pend ? "Por confirmar · pendiente de envío" : "Por confirmar";
    const precio = Number.isInteger(t.precio) ? String(t.precio) : t.precio.toFixed(2);
    return `<div class="card" style="margin-bottom:0.6rem;" data-trabajo-rapido="${esc(t.uid)}">
      <div style="display:flex; justify-content:space-between; gap:0.6rem; align-items:baseline; flex-wrap:wrap;">
        <span><b>${esc(t.descripcion)}</b> · L ${esc(precio)} · <span class="mant-badge ${clase}" data-estado-trabajo>${estado}</span></span>${quitar}
      </div>
      <div class="meta">${t.metodoPago === "transferencia" ? "Transferencia" : "Efectivo"}${t.placa ? " · placa " + esc(t.placa) : ""}</div>
    </div>`;
  }).join("");
  cont.querySelectorAll("[data-quitar-trabajo]").forEach((b) => b.addEventListener("click", async () => {
    const t0 = todos.find((t) => t.id === Number(b.dataset.quitarTrabajo));
    for (const f of await syncBd.blobs.todos()) if (f.entidad === "trabajos_rapidos" && f.uid === t0?.uid) await syncBd.blobs.borrar(f.id);   // su foto ya no tiene a qué ligarse
    await syncMotor.descartarRechazada(Number(b.dataset.seq));
    await syncBd.transaccion(["trabajos_rapidos"], "readwrite", (t) => t.borrar("trabajos_rapidos", Number(b.dataset.quitarTrabajo)));
    renderTrabajosRapidos(); programarChipNube();
  }));
}
/* 3.17.2 (pedido 17) · MI RENDIMIENTO. El mecánico ve lo que hizo (Hoy / Semana / Mes): la mano de obra de sus órdenes cerradas, sus
   trabajos rápidos y lo que la caja cobró a su nombre, renglón por renglón con cantidad y precio. SOLO LECTURA: la nube decide qué es
   suyo (mi_rendimiento, sync-17d: por su sesión, nunca por un id que mande el teléfono) y aquí no hay ningún botón que cambie nada.
   Sin red se muestra lo último que se trajo, con su hora. */
let periodoRendimiento = "hoy", rendimientoTurno = 0;
function rangoRendimiento(periodo) {
  const hoy = FechaNegocio.hoy();
  return { desde: periodo === "semana" ? FechaNegocio.sumarDias(hoy, -6) : periodo === "mes" ? FechaNegocio.inicioMes() : hoy, hasta: hoy };
}
async function renderMiRendimiento() {
  const caja = document.getElementById("miRendimientoBox");
  if (!caja) return;
  caja.style.display = esMecanicoCuenta() && syncBd ? "" : "none";
  if (caja.style.display === "none") return;
  document.querySelectorAll("#miRendimientoPeriodo [data-periodo-rend]").forEach((b) => b.classList.toggle("active", b.dataset.periodoRend === periodoRendimiento));
  const cont = document.getElementById("miRendimiento"), periodo = periodoRendimiento, turno = ++rendimientoTurno;
  const { desde, hasta } = rangoRendimiento(periodo);
  const clave = `mi_rendimiento:${currentUser.perfilId}:${periodo}`;
  let filas = null, guardado = null, aviso = "";
  if (isOnline() && syncRest) {
    let r;
    try { r = await syncRest.rpc("mi_rendimiento", { p_desde: desde, p_hasta: hasta }, { timeout: 15000 }); } catch (e) { r = { ok: false, clase: "red" }; }
    if (turno !== rendimientoTurno) return;   // otro período se pidió mientras tanto
    if (r.ok && Array.isArray(r.datos)) { filas = r.datos; try { await syncBd.meta.set(clave, { desde, hasta, filas, en: Date.now() }); } catch (e) { /* sin caché */ } }
    else aviso = r.clase === "red" ? "" : "No se pudo traer tu rendimiento ahora: " + (r.mensaje || "error de la nube");
  }
  if (!filas) {
    try { guardado = await syncBd.meta.get(clave); } catch (e) { guardado = null; }
    if (turno !== rendimientoTurno) return;
    if (guardado && guardado.desde === desde) { filas = guardado.filas; aviso = aviso || `Sin conexión: lo de las ${FechaNegocio.hora ? FechaNegocio.hora(guardado.en) : new Date(guardado.en).toLocaleTimeString("es-HN", { hour: "2-digit", minute: "2-digit" })}`; }
  }
  if (!filas) { cont.innerHTML = `<div class="card"><p style="color:var(--text-muted); margin:0;" data-rend-aviso>${esc(aviso || "Tu rendimiento se ve con conexión")}</p></div>`; return; }
  const total = filas.reduce((s, f) => s + Number(f.monto || 0), 0);
  const porConfirmar = filas.filter((f) => f.estado === "por_confirmar").reduce((s, f) => s + Number(f.monto || 0), 0);
  const etiqueta = { hoy: "Hoy", semana: "Últimos 7 días", mes: "Este mes" }[periodo];
  const origen = (f) => f.origen === "orden" ? `Orden${f.placa ? " · " + esc(f.placa) : ""}` : f.origen === "trabajo_rapido" ? `Trabajo rápido${f.placa ? " · " + esc(f.placa) : ""}` : "Cobrado en caja";
  const verDia = periodo !== "hoy";
  cont.innerHTML = `
    <div class="widget-grid" style="margin-bottom:0.6rem;" data-rend-resumen>
      <div class="widget-card tint-red"><span class="eyebrow">${etiqueta}</span><span class="big" data-rend-total>${esc(lempirasCorto(total))}</span><span class="sub" data-rend-cantidad>${filas.length} trabajo${filas.length === 1 ? "" : "s"}</span></div>
      <div class="widget-card tint-green"><span class="eyebrow">Recibido</span><span class="big">${esc(lempirasCorto(total - porConfirmar))}</span><span class="sub">Órdenes cobradas y trabajos confirmados</span></div>
      ${porConfirmar ? `<div class="widget-card tint-amber"><span class="eyebrow">Por confirmar</span><span class="big">${esc(lempirasCorto(porConfirmar))}</span><span class="sub">Trabajos rápidos que el dueño aún no confirma</span></div>` : ""}
    </div>
    ${aviso ? `<p class="hint" style="margin:0 0 0.5rem;" data-rend-aviso>${esc(aviso)}</p>` : ""}
    ${filas.length ? filas.map((f) => {
      const cant = Number(f.cantidad) || 0;
      return `<div class="card" style="margin-bottom:0.5rem;" data-rend-fila>
        <div style="display:flex; justify-content:space-between; gap:0.6rem; align-items:baseline;"><span><b>${esc(f.descripcion)}</b>${cant !== 1 ? ` × ${esc(cant)}` : ""}</span><b style="white-space:nowrap;">${esc(lempirasCorto(f.monto))}</b></div>
        <div class="meta">${origen(f)}${verDia ? " · " + esc(FechaNegocio.dia(FechaNegocio.diaDe(f.fecha), { day: "2-digit", month: "short" })) : ""}${f.estado === "por_confirmar" ? ` · <span class="mant-badge soon">Por confirmar</span>` : ""}${cant !== 1 ? ` · ${esc(lempirasCorto(f.precio))} c/u` : ""}</div>
      </div>`;
    }).join("") : `<div class="card"><p style="color:var(--text-muted); margin:0;">Todavía no hay trabajos en este período.</p></div>`}
    <p class="hint" style="margin:0.3rem 0 0;">Solo para ver. Lo que no esté aquí o esté mal, díselo al dueño.</p>`;
}
document.querySelectorAll("#miRendimientoPeriodo [data-periodo-rend]").forEach((b) => b.addEventListener("click", () => {
  periodoRendimiento = b.dataset.periodoRend;
  renderMiRendimiento();
}));

/* 3.17.1 · CITAS DEL MECÁNICO (cambio 4). Con cuenta de nube el mecánico ve «Mis citas» o la «Agenda del taller» (hoy a 30 días, de
   todos; el teléfono solo en las suyas y en las sin asignar: lo decide el servidor) y agenda, mueve o cancela las suyas. Todo va por la
   cola (citas-mecanico.js → agendar/mover/cancelar_cita_mecanico): sin señal queda «pendiente de envío». Lo pendiente o rechazado se lee
   de la cola, no del registro: una cita movida sin señal NO se reescribe en el teléfono hasta que el servidor la acepta. */
const RPC_CITAS_MEC = ["agendar_cita_mecanico", "mover_cita_mecanico", "cancelar_cita_mecanico"];
let filtroCitasMec = "mias";
let citaMecEnEdicion = null;   // null = agendar; { uid } = mover esa cita
const diaCitaMec = (iso) => (window.CitasMecanico ? CitasMecanico.etiquetaDia(iso, FechaNegocio.hoy()) : iso);
async function renderCitasMecanico(citas, nombreCliente, telCliente) {
  const cont = document.getElementById("miTrabajoCitas");
  const nube = esMecanicoCuenta() && !!syncBd && !!window.CitasMecanico;
  document.getElementById("btnAgendarCitaMec").style.display = nube ? "" : "none";
  document.getElementById("miCitasFiltro").style.display = nube ? "" : "none";
  document.getElementById("miTrabajoCitasTitulo").textContent = nube ? "Citas" : "Mis citas";
  const esMia = (c) => (nube && c.esMia !== undefined ? c.esMia : esTrabajoPropio(c));
  const abiertas = citas.filter(c => !citaCerrada(c));
  const ops = nube ? (await syncBd.outbox.todos().catch(() => [])).filter((o) => RPC_CITAS_MEC.includes(o.rpc)) : [];
  const opDe = (uid) => ops.filter((o) => o.uid === uid).sort((a, b) => b.seq - a.seq)[0];
  // una cita agendada que la nube RECHAZÓ ya no está en la agenda (el barrido retira la copia provisional): se arma desde la cola para
  // que siga a la vista con su motivo hasta que el mecánico elija otra hora o la quite. Nunca desaparece en silencio.
  const conUid = new Set(citas.map((c) => c.uid));
  const rechazadasSinCopia = ops.filter((o) => o.rpc === "agendar_cita_mecanico" && o.estado === "rejected" && !conUid.has(o.uid)).map((o) => ({
    uid: o.uid, fecha: o.params.p_fecha, hora: o.params.p_hora, motivo: o.params.p_motivo, nombreTmp: o.params.p_nombre, telefonoTmp: o.params.p_telefono || "",
    clienteId: null, mecanicoId: o.params.p_para_mi ? currentUser?.perfilId : null, mecanico: "", esMia: true }));
  const lista = [...((!nube || filtroCitasMec === "mias") ? abiertas.filter(esMia) : abiertas), ...rechazadasSinCopia];
  if (!lista.length) {
    cont.innerHTML = `<div class="card"><p style="color:var(--text-muted); margin:0;">${nube && filtroCitasMec === "taller" ? "No hay citas en los próximos 30 días." : nube ? "No tienes citas pendientes." : "No hay citas en este dispositivo."}</p></div>`;
    return;
  }
  const grupos = nube ? CitasMecanico.agruparAgenda(lista.map((c) => ({ ...c, esMia: esMia(c) })), FechaNegocio.hoy())
    : [{ etiqueta: "", citas: lista.sort((a, b) => `${a.fecha}${a.hora}`.localeCompare(`${b.fecha}${b.hora}`)) }];
  cont.innerHTML = grupos.map((g) => `${g.etiqueta ? `<p class="meta" style="margin:0.4rem 0 0.3rem; font-weight:600;">${esc(g.etiqueta)}</p>` : ""}${g.citas.map((c) => {
    const op = opDe(c.uid);
    let estado = "", acciones = "";
    if (op && op.estado === "rejected") {
      const que = op.rpc === "agendar_cita_mecanico" ? "No se agendó" : op.rpc === "mover_cita_mecanico" ? "No se movió" : "No se canceló";
      estado = `<span class="mant-badge due" data-estado-cita>${que}: ${esc(op.error?.mensaje || "rechazada")}</span>`;
      acciones = op.rpc === "agendar_cita_mecanico"
        ? `<button type="button" class="btn small" data-cita-otra-hora="${esc(c.uid)}" data-seq="${op.seq}">Elegir otra hora</button> <button type="button" class="btn small ghost" data-cita-quitar="${esc(c.uid)}" data-seq="${op.seq}">Quitar</button>`
        : `<button type="button" class="btn small ghost" data-cita-entendido="${op.seq}">Entendido</button>`;
    } else if (op) {
      estado = `<span class="mant-badge soon" data-estado-cita>${op.rpc === "mover_cita_mecanico" ? `Moviendo a ${esc(diaCitaMec(op.params.p_fecha))} ${esc(op.params.p_hora)} · ` : op.rpc === "cancelar_cita_mecanico" ? "Cancelando · " : ""}pendiente de envío</span>`;
    } else if (nube && c.puedoEditar) {
      acciones = `<button type="button" class="btn small" data-cita-mover="${esc(c.uid)}">Mover</button> <button type="button" class="btn small ghost" data-cita-cancelar="${esc(c.uid)}">Cancelar</button>`;
    }
    const tel = telCliente(c.clienteId) || c.telefonoTmp || "";
    const quien = c.mecanicoId ? (c.mecanicoId === currentUser?.perfilId ? "Tú" : (c.mecanico || "Otro mecánico")) : "Sin asignar";
    return `<div class="card" style="margin-bottom:0.6rem;" data-cita-mec="${esc(c.uid || "")}">
      <div style="display:flex; justify-content:space-between; gap:0.6rem; align-items:baseline; flex-wrap:wrap;">
        <b>${esc(c.hora || "")} · ${esc(nombreCliente(c.clienteId) !== "Cliente" ? nombreCliente(c.clienteId) : (c.nombreTmp || "Cliente"))}</b>
        <span class="pill">${nube ? esc(quien) : `${esc(citaWhenInfo(c).label)} ${esc(c.hora || "")}`}</span>
      </div>
      <div class="meta">${esc(c.motivo || "Sin motivo especificado")}</div>
      ${tel ? `<div class="meta">${esc(tel)}</div>` : ""}
      ${c.agendadaPor ? `<div class="meta">Agendada por ${esc(c.agendadaPor)}</div>` : ""}
      ${estado ? `<div style="margin-top:0.3rem;">${estado}</div>` : ""}
      ${acciones ? `<div style="margin-top:0.5rem; display:flex; gap:0.4rem; flex-wrap:wrap;">${acciones}</div>` : ""}
    </div>`;
  }).join("")}`).join("");
  const porUid = (uid) => lista.find((c) => c.uid === uid);
  cont.querySelectorAll("[data-cita-mover]").forEach((b) => b.addEventListener("click", () => abrirCitaMec(porUid(b.dataset.citaMover))));
  cont.querySelectorAll("[data-cita-cancelar]").forEach((b) => b.addEventListener("click", () => cancelarCitaMec(porUid(b.dataset.citaCancelar))));
  cont.querySelectorAll("[data-cita-entendido]").forEach((b) => b.addEventListener("click", async () => {
    await syncMotor.descartarRechazada(Number(b.dataset.citaEntendido));
    await bajarNube(["citas"]); renderMiTrabajo(); programarChipNube();
  }));
  const quitarAgendada = async (uid, seq) => {
    await syncMotor.descartarRechazada(seq);
    const c = porUid(uid);
    if (c?.id != null) await syncBd.transaccion(["citas"], "readwrite", (t) => t.borrar("citas", c.id));
    return c;
  };
  cont.querySelectorAll("[data-cita-quitar]").forEach((b) => b.addEventListener("click", async () => {
    await quitarAgendada(b.dataset.citaQuitar, Number(b.dataset.seq)); renderMiTrabajo(); programarChipNube();
  }));
  cont.querySelectorAll("[data-cita-otra-hora]").forEach((b) => b.addEventListener("click", async () => {
    const op = ops.find((o) => o.seq === Number(b.dataset.seq));
    await quitarAgendada(b.dataset.citaOtraHora, Number(b.dataset.seq));
    await renderMiTrabajo(); programarChipNube();
    abrirCitaMec(null, op?.params);
  }));
}
function abrirCitaMec(cita, previo) {
  citaMecEnEdicion = cita ? { uid: cita.uid } : null;
  const p = previo || {};
  document.getElementById("citaMecTitulo").textContent = cita ? "Mover cita" : "＋ Agendar cita";
  document.getElementById("citaMecDatos").style.display = cita ? "none" : "";
  document.getElementById("citaMecHint").textContent = cita
    ? `${cita.nombreTmp || "Cliente"} · ${cita.motivo || ""}. Elige la nueva fecha y hora.`
    : "Queda en la agenda del taller. Si no hay señal, se envía sola al volver la red.";
  document.getElementById("citaMecFecha").value = cita ? cita.fecha : (p.p_fecha || FechaNegocio.hoy());
  document.getElementById("citaMecFecha").min = FechaNegocio.hoy();
  document.getElementById("citaMecHora").value = cita ? cita.hora : "";
  document.getElementById("citaMecNombre").value = p.p_nombre || "";
  document.getElementById("citaMecTelefono").value = p.p_telefono || "";
  document.getElementById("citaMecMotivo").value = p.p_motivo || "";
  document.querySelectorAll("#citaMecPara .seg-opt").forEach((b) => b.classList.toggle("active", b.dataset.para === (p.p_para_mi === false ? "nadie" : "mi")));
  document.getElementById("citaMecError").textContent = "";
  document.getElementById("modalCitaMec").classList.add("active");
}
async function cancelarCitaMec(cita) {
  if (!cita) return;
  const motivo = await pedirMotivo("¿Cancelar la cita?");
  if (!motivo) return;
  try {
    const op = CitasMecanico.cancelar({ uid: cita.uid, motivo, deviceId: await syncBd.deviceId() });
    await syncMotor.encolarRpc(op.rpc, op.params, op.meta);
    toast(isOnline() ? "Cancelando la cita…" : "Sin conexión: la cancelación se envía sola al volver la red");
  } catch (e) { toast(e.message || String(e), "off"); return; }
  await renderMiTrabajo(); programarChipNube();
}
document.getElementById("btnAgendarCitaMec")?.addEventListener("click", () => abrirCitaMec(null));
document.getElementById("btnCancelarCitaMec")?.addEventListener("click", () => document.getElementById("modalCitaMec").classList.remove("active"));
document.querySelectorAll("#citaMecPara .seg-opt").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("#citaMecPara .seg-opt").forEach((x) => x.classList.toggle("active", x === b));
}));
document.querySelectorAll("#miCitasFiltro .seg-opt").forEach((b) => b.addEventListener("click", () => {
  filtroCitasMec = b.dataset.filtro;
  document.querySelectorAll("#miCitasFiltro .seg-opt").forEach((x) => x.classList.toggle("active", x === b));
  renderMiTrabajo();
}));
const btnGuardarCitaMec = document.getElementById("btnGuardarCitaMec");
if (btnGuardarCitaMec) alHacerClicUnaVez(btnGuardarCitaMec, async () => {
  const error = document.getElementById("citaMecError");
  error.textContent = "";
  if (!esMecanicoCuenta() || !syncBd || !window.CitasMecanico) { error.textContent = "Este dispositivo no está conectado a la nube del taller."; return; }
  const fecha = document.getElementById("citaMecFecha").value, hora = document.getElementById("citaMecHora").value;
  let op;
  try {
    const deviceId = await syncBd.deviceId();
    op = citaMecEnEdicion
      ? CitasMecanico.mover({ uid: citaMecEnEdicion.uid, fecha, hora, deviceId }, FechaNegocio.hoy())
      : CitasMecanico.agendar({ fecha, hora, deviceId, nombre: document.getElementById("citaMecNombre").value,
          telefono: document.getElementById("citaMecTelefono").value, motivo: document.getElementById("citaMecMotivo").value,
          paraMi: document.querySelector("#citaMecPara .seg-opt.active")?.dataset.para !== "nadie" }, FechaNegocio.hoy());
  } catch (e) { error.textContent = e.message; return; }
  try {
    if (!citaMecEnEdicion) {
      const p = op.params;
      await guardarProvisional("citas", op.meta.uid, { fecha: p.p_fecha, hora: p.p_hora, motivo: p.p_motivo, estado: null, confirmada: false,
        mecanico: p.p_para_mi ? (currentUser.nombre || "") : "", mecanicoId: p.p_para_mi ? currentUser.perfilId : null,
        nombreTmp: p.p_nombre, telefonoTmp: p.p_telefono || "", clienteId: null, agendadaPor: currentUser.nombre || "", esMia: true });
    }
    await syncMotor.encolarRpc(op.rpc, op.params, op.meta);
    document.getElementById("modalCitaMec").classList.remove("active");
    toast(isOnline() ? (citaMecEnEdicion ? "Moviendo la cita…" : "Cita agendada") : "Sin conexión: la cita se envía sola al volver la red");
  } catch (e) { error.textContent = "No se pudo guardar la cita: " + (e.message || e); return; }
  await renderMiTrabajo(); programarChipNube();
});
async function trasCitaMecEnviada() {
  await bajarNube(["citas"]);
  try { await syncMotor.barrer("citas"); } catch (e) { /* sin red */ }
  if (document.getElementById("view-mi-trabajo")?.classList.contains("active")) renderMiTrabajo();
}

/* 3.17.1: foto opcional del trabajo rápido. Se comprime al elegirla y entra a la cola en el mismo toque de «Guardar»; espera a que el trabajo
   exista en la nube (esperaOp) y solo entonces sube. */
let fotoTrabajoRapido = null;   // Blob ya comprimido
function ponerFotoTrabajoRapido(blob) {
  const vista = document.getElementById("trabajoRapidoFotoVista"), antes = vista.querySelector("img");
  if (antes) URL.revokeObjectURL(antes.src);
  fotoTrabajoRapido = blob;
  vista.style.display = blob ? "" : "none";
  vista.innerHTML = blob ? `<span class="foto-orden"><img src="${esc(URL.createObjectURL(blob))}" alt="Foto del trabajo"><button type="button" class="foto-quitar" aria-label="Quitar la foto">✕</button></span>` : "";
  vista.querySelector("button")?.addEventListener("click", () => ponerFotoTrabajoRapido(null));
  document.getElementById("trabajoRapidoFotoBoton").textContent = blob ? "📷 Cambiar la foto" : "📷 Foto · opcional";
}
document.getElementById("trabajoRapidoFoto")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0], btn = document.getElementById("btnGuardarTrabajoRapido");
  e.target.value = "";
  if (!file || !window.SyncFotos) return;
  btn.disabled = true;   // «Guardar» espera a que la foto esté lista: si no, el trabajo se iría sin ella
  try { ponerFotoTrabajoRapido((await SyncFotos.comprimir(file)).blob); }
  catch (err) { document.getElementById("trabajoRapidoError").textContent = "No se pudo leer esa foto: elige otra o guarda sin foto."; }
  finally { btn.disabled = false; }
});

function abrirTrabajoRapido() {
  ponerFotoTrabajoRapido(null);
  document.getElementById("trabajoRapidoDescripcion").value = "";
  document.getElementById("trabajoRapidoPrecio").value = "";
  document.getElementById("trabajoRapidoPlaca").value = "";
  document.getElementById("trabajoRapidoError").textContent = "";
  document.querySelectorAll("#trabajoRapidoMetodo .seg-opt").forEach((b) => b.classList.toggle("active", b.dataset.metodo === "efectivo"));
  document.getElementById("modalTrabajoRapido").classList.add("active");
  document.getElementById("trabajoRapidoDescripcion").focus();
}
document.getElementById("btnTrabajoRapido")?.addEventListener("click", abrirTrabajoRapido);
document.getElementById("btnCancelarTrabajoRapido")?.addEventListener("click", () => document.getElementById("modalTrabajoRapido").classList.remove("active"));
document.querySelectorAll("#trabajoRapidoMetodo .seg-opt").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll("#trabajoRapidoMetodo .seg-opt").forEach((x) => x.classList.toggle("active", x === b));
}));
const btnGuardarTrabajoRapido = document.getElementById("btnGuardarTrabajoRapido");
if (btnGuardarTrabajoRapido) alHacerClicUnaVez(btnGuardarTrabajoRapido, async () => {
  const error = document.getElementById("trabajoRapidoError");
  error.textContent = "";
  if (!esMecanicoCuenta() || !syncBd || !syncFin) { error.textContent = "Este dispositivo no está conectado a la nube del taller."; return; }
  let op;
  try {
    op = syncFin.construir.trabajoRapido({
      descripcion: document.getElementById("trabajoRapidoDescripcion").value,
      precio: document.getElementById("trabajoRapidoPrecio").value.replace(",", "."),
      metodoPago: document.querySelector("#trabajoRapidoMetodo .seg-opt.active")?.dataset.metodo,
      placa: document.getElementById("trabajoRapidoPlaca").value,
      ocurrioEn: new Date().toISOString(), deviceId: await syncBd.deviceId(),
    });
  } catch (e) { error.textContent = e.message; return; }
  try {
    const p = op.params;
    await syncBd.transaccion(["trabajos_rapidos", "mapa"], "readwrite", async (t) => {
      const id = await t.put("trabajos_rapidos", { uid: op.meta.uid, mecanicoUid: currentUser.perfilId, mecanicoNombre: currentUser.nombre || "", descripcion: p.p_descripcion,
        precio: p.p_precio, metodoPago: p.p_metodo, placa: (p.p_placa || "").toUpperCase(), estado: "por_confirmar", ventaUid: null, decididoEn: null, rechazoMotivo: "",
        ocurrioEn: Date.now(), _rev: 0, _base: null, _pend: true });
      await t.put("mapa", { uid: op.meta.uid, entidad: "trabajos_rapidos", local_id: id });
    });
    const { op_id } = await syncMotor.encolarRpc(op.rpc, op.params, op.meta);
    if (fotoTrabajoRapido) {
      try { await SyncFotos.encolar(syncBd, { trabajoUid: op.meta.uid, destino: "trabajo_rapido", blob: fotoTrabajoRapido, esperaOp: op_id }); flushFotosPendientes(); }
      catch (e) { toast("El trabajo se guardó, pero la foto no: " + (e.message || e), "off"); }
    }
    document.getElementById("modalTrabajoRapido").classList.remove("active");
    toast(isOnline() ? "Trabajo anotado: espera la confirmación del dueño" : "Sin conexión: el trabajo queda pendiente y se envía solo al volver la red");
  } catch (e) { error.textContent = "No se pudo guardar el trabajo: " + (e.message || e); return; }
  await renderTrabajosRapidos();
  renderMiRendimiento();   // 3.17.2: el trabajo nuevo suma «por confirmar» en cuanto la nube lo tiene
});

function etiquetaEtapa(key) {
  return STAGES.find(s => s.key === key)?.label || key || "—";
}

/* El único avance que le corresponde al mecánico en cada etapa, con el texto
   que de verdad describe lo que va a pasar. "Presupuesto" en la base es un
   estado; para el mecánico es "ya terminé de diagnosticar", que es lo que
   entiende. Nunca hay más de un botón, y en calidad no hay ninguno: entregar
   y cobrar no es suyo. */
const AVANCE_MECANICO = {
  recibido:    { siguiente: "diagnostico", texto: "Empezar diagnóstico" },
  diagnostico: { siguiente: "presupuesto", texto: "Diagnóstico listo para presupuesto" },
  presupuesto: { siguiente: "reparacion",  texto: "Empezar reparación" },
  reparacion:  { siguiente: "calidad",     texto: "Pasar a control de calidad" },
  calidad:     { siguiente: null,          texto: "Trabajo técnico terminado — pendiente de entrega" },
};

async function renderDashboard() {
  // 3.15 (Bloque 7): de los clientes el tablero solo muestra CUÁNTOS hay: se cuentan sin leerlos todos
  const [ordenes, motos, totalClientes, inventario, citas, cotizaciones] = await Promise.all([
    DB.getAll("ordenes"), DB.getAll("motos"), DB.count("clientes"), DB.getAll("inventario"), DB.getAll("citas"),
    DB.getAll("cotizaciones"),
  ]);

  const activas = ordenes.filter(o => o.estado !== "entregado").length;
  const hoyStr = FechaNegocio.hoy();   // 3.15: día de Honduras (antes UTC: después de las 18:00 contaba las de mañana)
  const citasHoy = citas.filter(c => c.fecha === hoyStr && !citaCerrada(c)).length;
  const mantenimientos = countMantenimientos(motos);
  const repuestosBajos = inventario.filter(r => r.cantidad <= 3).length;
  // solo las que siguen vivas: una cotización vencida ya no es trabajo por cerrar
  const cotizacionesVivas = cotizaciones.filter(c => estadoCotizacion(c) === "pendiente");

  const now = new Date();
  /* 3.15 (Bloque 5): dinero de VERDAD. Antes «Ingresos del mes» sumaba las órdenes ENTREGADAS (cobradas o no, las de crédito por su
     total y sin quitar las anuladas) y dejaba fuera abonos y TPV: mezclaba lo facturado con lo cobrado. Ahora: lo que entró en caja
     (FinanzasCalc, misma regla que finanzas_resumen del servidor), lo que se debe y el trabajo entregado que todavía no es ni una cosa
     ni la otra. El mecánico no ve dinero. */
  let fin = null;
  if (currentUser?.rol !== "mecanico" && window.FinanzasCalc) {
    try {
      const [movs, creditos] = await Promise.all([DB.getAll("caja_movimientos"), DB.getAll("creditos")]);
      fin = FinanzasCalc.resumenLocal({ movs, creditos, ordenes, F: FechaNegocio });
    } catch (e) { fin = null; }
  }
  const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

  renderWidgetRow("widgetRow", [
    { ic: "orden", val: activas, lbl: "Órdenes activas", goto: "ordenes" },
    { ic: "cotizacion", val: cotizacionesVivas.length, lbl: "Cotizaciones vivas", goto: "cotizaciones" },
    { ic: "cita", val: citasHoy, lbl: "Citas hoy", goto: "citas" },
    { ic: "mantenimiento", val: mantenimientos, lbl: "Mantenimientos", goto: "clientes" },
    { ic: "stock-bajo", val: repuestosBajos, lbl: "Stock bajo", goto: "inventario" },
    { ic: "usuarios", val: totalClientes, lbl: "Clientes", goto: "clientes" },
  ]);

  const stageColor = { recibido: "var(--text-faint)", diagnostico: "var(--amber)", presupuesto: "var(--amber)", reparacion: "var(--red)", calidad: "var(--red)", entregado: "var(--green)" };
  const porEtapa = STAGES.map(s => ({ ...s, count: ordenes.filter(o => o.estado === s.key).length }));
  const totalOrdenes = ordenes.length || 1;

  document.getElementById("widgetGrid").innerHTML = `${fin ? `
    <div class="widget-card tint-green" id="cardCobradoMes">
      <span class="eyebrow">Cobrado este mes</span>
      <span class="big">${money(fin.cobradoMes)}</span>
      <span class="sub">Dinero que entró en caja en ${esc(FechaNegocio.fecha(now, { month: "long" }))} · hoy ${money(fin.cobradoHoy)}</span>
    </div>
    <button type="button" class="widget-card ${fin.porCobrar > 0 ? "tint-amber" : ""}" id="cardPorCobrarDash" style="text-align:left; font-family:inherit; cursor:pointer;">
      <span class="eyebrow">Por cobrar</span>
      <span class="big">${money(fin.porCobrar)}</span>
      <span class="sub">${plural(fin.creditosConSaldo, "crédito con saldo", "créditos con saldo")} · todavía no es dinero</span>
    </button>
    <button type="button" class="widget-card ${fin.entregadoSinCobrar > 0 ? "tint-amber" : ""}" id="cardEntregadoSinCobrar" style="text-align:left; font-family:inherit; cursor:pointer;">
      <span class="eyebrow">Entregado sin cobrar</span>
      <span class="big">${money(fin.entregadoSinCobrar)}</span>
      <span class="sub">${plural(fin.ordenesEntregadasSinCobrar, "orden entregada", "órdenes entregadas")} sin cobro ni crédito · toca para verlas</span>
    </button>` : ""}
    <button type="button" class="widget-card" id="cardCotizaciones" style="text-align:left; font-family:inherit; cursor:pointer;">
      <span class="eyebrow">Cotizado sin cerrar</span>
      <span class="big">${money(cotizacionesVivas.reduce((s, c) => s + totalCotizacion(c), 0))}</span>
      <span class="sub">${cotizacionesVivas.length} esperando respuesta del cliente</span>
    </button>
    <button type="button" class="widget-card ${mantenimientos > 0 ? "tint-amber" : ""}" id="cardMantenimientos" style="text-align:left; font-family:inherit; cursor:pointer;">
      <span class="eyebrow">Mantenimientos</span>
      <span class="big">${mantenimientos}</span>
      <span class="sub">Vencidos o por vencer en 7 días</span>
    </button>
    <div class="widget-card span-2">
      <span class="eyebrow" style="color:var(--text-faint);">Órdenes por etapa</span>
      <div class="seg-bar">${porEtapa.map(s => `<span title="${esc(s.label)}: ${s.count}" style="width:${(s.count / totalOrdenes) * 100}%; background:${stageColor[s.key]};"></span>`).join("")}</div>
      <div class="seg-legend">${porEtapa.map(s => `<span><span class="dot" style="background:${stageColor[s.key]}"></span>${esc(s.label)} <b>${s.count}</b></span>`).join("")}</div>
    </div>
  `;
  document.getElementById("cardEntregadoSinCobrar")?.addEventListener("click", verOrdenesSinCobrar);
  document.getElementById("cardPorCobrarDash")?.addEventListener("click", () => {
    showView("creditos");
    document.querySelectorAll(".nav-item[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === "creditos"));
    renderCreditos();
  });
  document.getElementById("cardCotizaciones").addEventListener("click", () => {
    showView("cotizaciones");
    document.querySelectorAll(".nav-item[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === "cotizaciones"));
    renderCotizaciones();
  });
  document.getElementById("cardMantenimientos").addEventListener("click", () => {
    showView("clientes");
    document.querySelectorAll(".nav-item[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === "clientes"));
  });

  // 3.15 (Bloque 6): ya no se pintan visitas web INVENTADAS; sin analítica real conectada, el dashboard no muestra esa sección.
}

/* ---------------- gráficos del dashboard (Chart.js) ---------------- */
/* 3.15 (Bloque 7): Chart.js carga en paralelo (async, index.html). Si llega cuando Finanzas ya está a la vista, se dibujan sus gráficos. */
document.getElementById("libChart")?.addEventListener("load", () => {
  if (document.getElementById("view-finanzas")?.classList.contains("active")) renderFinanzasCharts().catch(() => { /* se verán al volver a entrar */ });
});
let chartInstances = {};
function chartColors() {
  const dark = !document.documentElement.classList.contains("light") && window.matchMedia("(prefers-color-scheme: dark)").matches;
  return { grid: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.08)", text: dark ? "#a8a8a8" : "#555" };
}

async function renderFinanzasCharts(datos) {
  if (typeof Chart === "undefined") return; // sin internet la primera vez, la librería no llegó a cargar

  // 3.15 (Bloque 7): con `datos` (renderFinanzas) se usa la misma lectura de la pantalla; sin él, se lee como siempre
  const [movs, ventasTodas, ordenes, inv, creditosTodos] = datos
    ? [datos.movs, datos.ventasTodas, datos.ordenesTodas, datos.inventario, datos.creditosTodos]
    : await Promise.all([DB.getAll("caja_movimientos"), DB.getAll("ventas_rapidas"), DB.getAll("ordenes"), DB.getAll("inventario"), DB.getAll("creditos")]);
  // SYNC-7B: lo anulado se conserva (reverso) pero no cuenta como venta ni como deuda
  const ventas = ventasTodas.filter(v => !v.anulada), creditos = creditosTodos.filter(c => !c.anulado);
  const { grid, text } = chartColors();
  Chart.defaults.color = text;
  Chart.defaults.borderColor = grid;

  document.getElementById("finanzasChartsFlag").style.display = (movs.length || ventas.length) ? "none" : "block";

  // 1) Ingresos vs Gastos, últimos 7 días
  // 3.15: los 7 días empresariales (Honduras) y cada movimiento en SU día empresarial
  const hoyNeg = FechaNegocio.hoy();
  const dias = Array.from({ length: 7 }, (_, i) => FechaNegocio.sumarDias(hoyNeg, -(6 - i)));
  // 3.15 (Bloque 5): cada día, lo COBRADO y los GASTOS con la misma regla que las tarjetas (FinanzasCalc): sin fondo de caja, las
  // devoluciones y reversos restan de lo cobrado (antes un reverso se dibujaba como un «gasto» y la venta anulada seguía como ingreso)
  const porDia = dias.map(d => FinanzasCalc.caja({ movs, desde: d, hasta: d, F: FechaNegocio }));
  const ingresosPorDia = porDia.map(x => x.cobrado);
  const gastosPorDia = porDia.map(x => x.gastos);

  chartInstances.ingresosGastos?.destroy();
  chartInstances.ingresosGastos = new Chart(document.getElementById("chartIngresosGastos"), {
    type: "line",
    data: {
      labels: dias.map(d => FechaNegocio.dia(d, { day: "2-digit", month: "2-digit" })),
      datasets: [
        { label: "Cobrado", data: ingresosPorDia, borderColor: "#34d399", backgroundColor: "rgba(52,211,153,0.15)", tension: 0.3, fill: true },
        { label: "Gastos", data: gastosPorDia, borderColor: "#ef4444", backgroundColor: "rgba(239,68,68,0.15)", tension: 0.3, fill: true },
      ],
    },
    options: { responsive: true, maintainAspectRatio: false, scales: { x: { grid: { display: false } }, y: { grid: { color: grid }, beginAtZero: true } } },
  });

  // 2) Ganancias por línea de negocio: taller (órdenes de servicio) vs venta de
  // repuestos vs trabajo rápido — se calcula directo de las órdenes/ventas/créditos
  // (no de caja_movimientos) para poder separar cada ítem por su origen, algo que
  // el registro de caja ya no distingue una vez que el dinero entra como un solo monto.
  // 3.15 (Bloque 5): FACTURADO (no «ganancias»): órdenes CERRADAS (contado o crédito) y no anuladas. Antes contaba toda orden
  // entregada, aunque no se hubiera cobrado ni quedado a crédito, y también las anuladas.
  // 3.17.2 (pedido 24): de la orden, al «Taller» solo la mano de obra; sus repuestos suman en «Repuestos», como en Rendimiento
  let totalTaller = 0, totalRepuestos = 0, totalTrabajoRapido = 0;
  ordenes.filter(o => o.finalizada && !o.anulada).forEach(o => (o.items || []).forEach(it => {
    const sub = it.cantidad * it.precio;
    if (FinanzasCalc.ladoRenglonVenta(it) === "negocio") totalRepuestos += sub; else totalTaller += sub;
  }));
  // los créditos que nacen de una orden de taller ya están contados arriba en
  // "Taller" — incluirlos aquí otra vez inflaría las ganancias al doble.
  const creditosNoTaller = creditos.filter(c => c.origen !== "orden");
  [...ventas, ...creditosNoTaller].forEach(v => (v.items || []).forEach(it => {
    const sub = it.cantidad * it.precio;
    // 3.17.2 (pedido 19): misma regla que Rendimiento; antes el repuesto comprado fuera (sin producto) caía en «Trabajo rápido»
    if (FinanzasCalc.ladoRenglonVenta(it) === "negocio") totalRepuestos += sub; else totalTrabajoRapido += sub;   // sin tipo ni producto: como antes
  }));
  chartInstances.origenIngresos?.destroy();
  chartInstances.origenIngresos = new Chart(document.getElementById("chartOrigenIngresos"), {
    type: "doughnut",
    data: {
      labels: [`Mano de obra del taller (${money(totalTaller)})`, `Repuestos (${money(totalRepuestos)})`, `Mano de obra y trabajo rápido en mostrador (${money(totalTrabajoRapido)})`],
      datasets: [{ data: [totalTaller, totalRepuestos, totalTrabajoRapido], backgroundColor: ["#ef4444", "#f5a524", "#34d399"] }],
    },
    options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: "bottom", labels: { boxWidth: 12, font: { size: 11 } } } } },
  });

  // 3) Top 5 repuestos con mayor rotación (unidades vendidas por TPV)
  const rotacion = {};
  // los repuestos vendidos al crédito también salieron del estante, así que
  // cuentan igual que los de contado para medir rotación
  [...ventas, ...creditos].forEach(v => (v.items || []).forEach(it => {
    if (!it.inventarioId) return;
    rotacion[it.inventarioId] = (rotacion[it.inventarioId] || 0) + it.cantidad;
  }));
  const invPorId = indicePor(inv);
  const top5 = Object.entries(rotacion)
    .map(([id, cant]) => ({ nombre: invPorId.get(Number(id))?.nombre || `#${id}`, cant }))
    .sort((a, b) => b.cant - a.cant).slice(0, 5);

  chartInstances.topRepuestos?.destroy();
  chartInstances.topRepuestos = new Chart(document.getElementById("chartTopRepuestos"), {
    type: "bar",
    data: { labels: top5.map(x => x.nombre), datasets: [{ label: "Unidades vendidas", data: top5.map(x => x.cant), backgroundColor: "#ef4444" }] },
    options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { beginAtZero: true, grid: { color: grid } }, y: { grid: { display: false } } } },
  });
}

/* ================= ÓRDENES ================= */
let ordenesFiltro = null; // null (todas) | "activas" | "entregadas" | "sin-cobrar"
const sinCobrar = (o) => o.estado === "entregado" && !o.finalizada && !o.anulada;
function verOrdenesSinCobrar() {
  ordenesFiltro = "sin-cobrar";
  showView("ordenes");
  document.querySelectorAll(".nav-item[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === "ordenes"));
  renderOrdersList();
}

/* SYNC-7B · borrar una orden en modo nube: sin dinero → borrado suave SOLO admin, y la RPC devuelve al inventario
   los repuestos que salieron (anular_orden); cobrada → NO se borra, se anula (caja/crédito compensados), con PIN
   (3.15 B4: también para el admin). Nunca DB.delete de una orden con dinero. */
async function anularOrdenNube(id) {
  const o = await DB.get("ordenes", id);
  if (!o) return;
  const conDinero = !!o.finalizada;
  if (!conDinero && currentUser?.rol !== "admin") { bloquear("Solo el administrador elimina órdenes"); return; }
  const motivo = await pedirMotivo(conDinero ? "Anular orden cobrada #" + id : "Eliminar orden #" + id);
  if (!motivo) return;
  const devolverStock = conDinero
    ? await showConfirm("¿Los repuestos de esta orden vuelven al inventario?", { titulo: "Anular orden", textoOk: "Sí, devolver al inventario" })
    : true;
  const ok = await accionAutorizada((d) => syncFin.construir.anularOrden(d), { ordenUid: o.uid, motivo, devolverStock },
    ["ordenes", "inventario", "creditos", "caja_movimientos"], conDinero ? "Orden anulada (queda en el historial)" : "Orden eliminada",
    { sinPinAdmin: !conDinero });   // 3.15 B4: sin dinero = admin con su sesión (sin PIN); cobrada = destructiva (PIN también al admin)
  if (!ok) return;
  renderOrdersList();
  renderDashboard();
}

/* 3.17.0 · «✏️ Corregir orden cobrada»: reabrir_orden (sync-17a) deshace el cobro —la caja lo compensa y el crédito de la orden se anula
   con sus abonos— y la deja ENTREGADA SIN COBRAR: los renglones se corrigen y «Finalizar trabajo» la cobra otra vez (cobro nuevo,
   numerado por la nube). Destructiva: PIN del propietario también para el admin; solo en línea, jamás a la cola. El stock no se toca. */
function puedeCorregirOrdenCobrada(o) {
  return !!o && finanzasNube() && !esMecanicoCuenta() && (currentUser?.rol === "admin" || currentUser?.rol === "cajero")
    && !!o.finalizada && !o.anulada && !!o.uid;
}
async function reabrirOrdenNube(id) {
  const o = await DB.get("ordenes", id);
  if (!puedeCorregirOrdenCobrada(o)) return false;
  if (!isOnline()) { toast("Corregir una orden cobrada necesita conexión: el PIN del propietario se valida en línea. No se cambió nada.", "off"); return false; }
  const total = (o.items || []).reduce((s, it) => s + it.cantidad * it.precio, 0);
  const credito = (await DB.getAll("creditos")).find((c) => c.ordenId === o.id && !c.anulado);
  const aviso = credito
    ? `Se deshace el cobro de ${money(total)} (la caja compensa lo abonado) y el crédito de ${money(credito.total)} se anula. Corriges los renglones y la vuelves a cobrar. Necesita el PIN del propietario.`
    : `Se deshace el cobro de ${money(total)} (la caja lo compensa). Corriges los renglones y la vuelves a cobrar. Necesita el PIN del propietario.`;
  if (!(await showConfirm(aviso, { titulo: "Corregir orden cobrada #" + id, textoOk: "Sí, corregir" }))) return false;
  const motivo = await pedirMotivo("Corregir orden cobrada #" + id);
  if (!motivo) return false;
  const ok = await accionAutorizada((d) => syncFin.construir.reabrirOrden(d), { ordenUid: o.uid, motivo },
    ["ordenes", "caja_movimientos", "creditos"], "Orden reabierta: corrígela y vuelve a cobrarla");
  if (!ok) return false;
  // lo que describía el cobro viejo es solo local (la nube ya lo limpió): sin esto, cobrar de contado dejaría la orden apuntando al
  // crédito anulado
  await updateOrder(id, (x) => { delete x.creditoId; delete x.margen; });
  renderOrdersList();
  renderDashboard();
  if (currentOrderId === id) await openOrder(id);
  return true;
}
alHacerClicUnaVez(document.getElementById("btnCorregirOrden"), async () => { await reabrirOrdenNube(currentOrderId); });

async function renderOrdersList() {
  const [ordenesTodas, motos, clientes] = await Promise.all([DB.getAll("ordenes"), DB.getAll("motos"), DB.getAll("clientes")]);
  const ordenesAll = ordenesTodas.filter(o => !o.anulada);   // SYNC-7B: anulada = se conserva en la nube, no se lista

  const entregadasMes = ordenesAll.filter(o => o.estado === "entregado" && o.entregadoEn && sameMonth(new Date(o.entregadoEn), new Date()));
  const activas = ordenesAll.filter(o => o.estado !== "entregado");
  const porCobrar = esMecanicoCuenta() ? [] : ordenesAll.filter(sinCobrar);

  renderWidgetRow("ordenesWidgetRow", [
    { ic: "orden", val: activas.length, lbl: "Activas", active: ordenesFiltro === "activas", onClick: () => { ordenesFiltro = ordenesFiltro === "activas" ? null : "activas"; renderOrdersList(); } },
    { ic: "check", val: entregadasMes.length, lbl: "Entregadas este mes", active: ordenesFiltro === "entregadas", onClick: () => { ordenesFiltro = ordenesFiltro === "entregadas" ? null : "entregadas"; renderOrdersList(); } },
    ...(porCobrar.length || ordenesFiltro === "sin-cobrar" ? [{ ic: "alerta", val: porCobrar.length, lbl: "Sin cobrar", active: ordenesFiltro === "sin-cobrar", onClick: () => { ordenesFiltro = ordenesFiltro === "sin-cobrar" ? null : "sin-cobrar"; renderOrdersList(); } }] : []),
    { ic: "lista", val: ordenesAll.length, lbl: "Total", active: ordenesFiltro === null, onClick: () => { ordenesFiltro = null; renderOrdersList(); } },
  ]);

  let ordenes = ordenesAll;
  if (ordenesFiltro === "activas") ordenes = activas;
  else if (ordenesFiltro === "entregadas") ordenes = entregadasMes;
  else if (ordenesFiltro === "sin-cobrar") ordenes = porCobrar;

  const list = document.getElementById("ordersList");
  if (!ordenes.length) {
    list.innerHTML = ordenesAll.length
      ? `<div class="empty">Ninguna orden coincide con este filtro.</div>`
      : `<div class="empty">Todavía no hay órdenes.<br><button class="btn primary small" id="btnEmptyNuevaOrden" style="margin-top:0.8rem;">+ Crear la primera</button></div>`;
    document.getElementById("btnEmptyNuevaOrden")?.addEventListener("click", () => document.getElementById("btnNuevaOrden").click());
    return;
  }
  ordenes = [...ordenes].sort((a, b) => b.id - a.id);
  const motoPorId = indicePor(motos), clientePorId = indicePor(clientes);
  const totalOrdenes = ordenes.length;
  ordenes = ordenes.slice(0, limiteLista("ordenes"));   // 3.15 (Bloque 7): por tramos (ver verMasLista)
  list.innerHTML = ordenes.map(o => {
    const moto = motoPorId.get(o.motoId);
    const cliente = clientePorId.get(o.clienteId);
    const total = (o.items || []).reduce((s, it) => s + it.cantidad * it.precio, 0);
    const foto = (o.fotos || []).find((f) => !esRutaFoto(f)), mini = foto ? null : (o.fotosNube || []).find(esRutaFoto);
    return `
      <div class="order-row" data-id="${o.id}">
        ${foto ? `<img class="order-thumb" src="${foto}" loading="lazy" decoding="async" alt="">` : `<div class="order-thumb"${mini ? ` data-foto-mini="${esc(mini)}"` : ""}>🏍️</div>`}
        <span class="pill ${o.estado}">${STAGES.find(s => s.key === o.estado)?.label ?? o.estado}${o.finalizada ? " ✓" : ""}</span>${!esMecanicoCuenta() && sinCobrar(o) ? `<span class="mant-badge due" data-sin-cobrar>Sin cobrar</span>` : ""}
        <div class="order-info">
          <div class="moto">${esc(moto ? `${moto.marca} ${moto.modelo}` : "Moto")} <span class="cliente">— ${esc(cliente?.nombre ?? "cliente")}</span></div>
          <div class="meta">placa ${esc(moto?.placa || "s/p")} · orden #${o.id}${o.citaId ? ' · <span class="mant-badge soon">📅 Desde cita</span>' : ""}</div>
        </div>
        <span class="amount">${money(total)}</span>
        <span class="meta mech">${esc(o.mecanico || "Sin asignar")}</span>
        <button type="button" class="btn ghost small danger" data-del="${o.id}" title="Eliminar orden" aria-label="Eliminar orden">🗑</button>
      </div>`;
  }).join("") + verMasLista("ordenes", totalOrdenes);
  conectarVerMas(list, "ordenes", renderOrdersList);
  observarMinis(list);
  list.querySelectorAll(".order-row").forEach(row => {
    row.addEventListener("click", (e) => {
      if (e.target.closest("[data-del]")) return;
      openOrder(Number(row.dataset.id));
    });
  });
  list.querySelectorAll("[data-del]").forEach(btn => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (finanzasNube()) { await anularOrdenNube(Number(btn.dataset.del)); return; }
      requestAdminCode(async () => {
        await DB.delete("ordenes", Number(btn.dataset.del));
        markDirty();
        toast("Orden eliminada");
        renderOrdersList();
        renderDashboard();
      });
    });
  });
}

async function openOrder(id) {
  const o = await DB.get("ordenes", id);
  if (!o) return;
  // La orden se carga por id venga de donde venga (lista, buscador, enlace).
  // Aquí es donde se comprueba de quién es, no en el botón que la abrió.
  if (esMecanicoCuenta() && !esTrabajoPropio(o)) {
    bloquear("Ese trabajo no está asignado a ti");
    showView("mi-trabajo"); renderMiTrabajo();
    return;
  }
  currentOrderId = id;
  /* SYNC-6: el mecánico no tiene ni tendrá acceso directo a clientes/motos (SYNC-2), así que su copia de la
     orden trae el cliente y la moto APLANADOS (clienteNombre, motoMarca…, ver ordenes_tecnico_mias() en
     sync-6-mecanicos-ordenes.sql). El Taller sigue resolviendo por id, exactamente como siempre. */
  const moto = esMecanicoCuenta()
    ? { marca: o.motoMarca || "", modelo: o.motoModelo || "", placa: o.motoPlaca || "", km: null }
    : await DB.get("motos", o.motoId);
  const cliente = esMecanicoCuenta()
    ? { nombre: o.clienteNombre || "Cliente", telefono: o.clienteTelefono || "" }
    : await DB.get("clientes", o.clienteId);
  currentOrderCache = { o, moto, cliente };

  document.getElementById("detalleTitulo").textContent = `Orden #${o.id} — ${moto.marca} ${moto.modelo}`;
  const desdeCita = o.citaId
    ? ` · <span class="mant-badge soon">📅 Desde cita${o.citaFechaISO ? " del " + FechaNegocio.dia(String(o.citaFechaISO).slice(0, 10)) : ""}</span>`
    : "";
  document.getElementById("detalleSub").innerHTML =
    `${esc(cliente.nombre)} · ${esc(cliente.telefono || "sin teléfono")} · placa ${esc(moto.placa || "s/p")}${desdeCita}`;
  await renderDetalleMecanico(o);
  // 3.15 (Bloque 3): mensaje dirigido al mecánico de ESTA orden (solo admin con nube; la orden queda como relación, no se copia texto)
  const btnMsg = document.getElementById("btnMensajeOrden");
  if (btnMsg) btnMsg.style.display = esAdmin() && syncMotor && o.mecanicoId && o.uid ? "" : "none";
  document.getElementById("detalleFalla").textContent = o.falla || "(sin descripción)";
  // lo legacy se sigue viendo: si la orden no trae km propio, se muestra el de
  // la moto, igual que antes
  document.getElementById("inputKm").value = o.kmSalida ?? moto.km ?? "";
  document.getElementById("inputKm").previousElementSibling.textContent = o.estado === "entregado" ? "Kilometraje de salida" : "Kilometraje actual";

  await renderDetalleFotos(o);
  renderDetalleItemsTecnico(o);

  renderStageTracker(o.estado, o.finalizada);
  await renderStageContent(o);
  updateActionBar(o);
  bloquearCamposSiEntregada(o);

  showView("detalle");
}

/* Miniaturas de la lista con foto en la nube: se piden solo al acercarse a la pantalla (una lista larga no gasta datos de más). */
const observadorMinis = typeof IntersectionObserver === "function" ? new IntersectionObserver((entradas) => {
  for (const e of entradas) {
    if (!e.isIntersecting) continue;
    observadorMinis.unobserve(e.target);
    urlDeFoto(e.target.dataset.fotoMini).then((u) => {
      if (!u || !e.target.isConnected) return;
      const img = new Image(); img.className = "order-thumb"; img.alt = ""; img.decoding = "async";
      img.onload = () => e.target.replaceWith(img); img.src = u;
    });
  }
}, { rootMargin: "150px" }) : null;
function observarMinis(lista) { if (observadorMinis) { observadorMinis.disconnect(); lista.querySelectorAll("[data-foto-mini]").forEach((d) => observadorMinis.observe(d)); } }

/* Las fotos de la nube viven en Storage y NUNCA con URL pública permanente (SYNC-6 sección 10): se pide una firmada, de corta duración.
   En el Taller se juntan con las que sigan guardadas solo en este teléfono (base64, de 3.17.0 o antes). */
async function renderDetalleFotos(o) {
  const cont = document.getElementById("detalleFotos");
  if (!esMecanicoCuenta()) {
    await leerFotosSubiendo();
    if (currentOrderId !== o.id) return;
    const propias = (o.fotos || []).map(src => `<img src="${src}" decoding="async" alt="Foto de la orden" data-ver-foto>`).join("");
    const nube = rutasDeFotos(o, "avance");
    if (!nube.length) { cont.innerHTML = propias; return; }
    const turno = cont.dataset.turno = String(Number(cont.dataset.turno || 0) + 1);
    if (!cont.querySelector("[data-foto-nube]") || cont.dataset.orden !== String(o.id)) cont.innerHTML = propias + `<p class="meta" style="margin:0;" data-fotos-nube="cargando">Cargando fotos…</p>`;
    cont.dataset.orden = String(o.id);
    const urls = await Promise.all(nube.map(urlDeFoto));
    if (currentOrderId !== o.id || cont.dataset.turno !== turno) return;   // ya se abrió otra orden o hay un repintado más nuevo
    const fallan = urls.filter((u) => !u).length;
    cont.innerHTML = propias + nube.map((path, i) => !urls[i] ? "" : `<span class="foto-orden"><img src="${esc(urls[i])}" decoding="async" alt="Foto de la orden" data-foto-nube="1" data-ver-foto>${estaSubiendo(path)
      ? `<span class="foto-subiendo">Subiendo…</span>` : esAdmin() ? `<button type="button" class="foto-quitar" data-quitar-foto-nube="${esc(path)}" aria-label="Quitar esta foto">✕</button>` : ""}</span>`).join("")
      + (fallan ? `<p class="meta" style="margin:0;">No se pudo cargar ${fallan} foto${fallan === 1 ? "" : "s"} (sin conexión o sin permiso).</p>` : "");
    cont.querySelectorAll("[data-quitar-foto-nube]").forEach((b) => b.addEventListener("click", () => quitarFotoNube(o, "avance", b.dataset.quitarFotoNube)));
    return;
  }
  cont.innerHTML = `<p class="meta" style="margin:0;">Cargando fotos…</p>`;
  const urls = await Promise.all((o.fotos || []).map(obtenerUrlFotoFirmada));
  cont.innerHTML = urls.filter(Boolean).map(u => `<img src="${esc(u)}" decoding="async" alt="Foto de la orden">`).join("")   // sin lazy: en el detalle la foto ES lo que se vino a ver
    || `<p class="meta" style="margin:0;">${(o.fotos || []).length ? "No se pudieron cargar las fotos." : "Sin fotos todavía."}</p>`;
}
async function obtenerUrlFotoFirmada(path) {
  if (!esRutaFoto(path) || !window.SyncFotos || !window.ENTIMOTORS_SUPABASE) return null;
  try {
    const r = await SyncFotos.firmar({
      baseUrl: window.ENTIMOTORS_SUPABASE.url, anonKey: window.ENTIMOTORS_SUPABASE.anonKey,
      bucket: "entimotors-taller", path,
      obtenerToken: () => { const s = SupabaseCliente.sesion(); return s ? s.access_token : null; },
      refrescar: renovarSesionNube,
    });
    return r.ok ? r.url : null;
  } catch (e) { return null; }
}

/* Ítems de la orden para el mecánico: solo nombre y cantidad, nunca precio ni costo (SYNC-6 sección 7). El
   Taller ya ve sus ítems con precio en la sección de presupuesto/cobro (renderPresupuestoStage); esto es
   SOLO para Mi Trabajo, que hoy no mostraba ningún ítem. */
function renderDetalleItemsTecnico(o) {
  const cont = document.getElementById("detalleItemsTecnico");
  if (!cont) return;
  if (!esMecanicoCuenta()) { cont.innerHTML = ""; cont.style.display = "none"; return; }
  cont.style.display = "";
  const items = Array.isArray(o.items) ? o.items : [];
  cont.innerHTML = `
    <div class="card" style="margin-bottom:0.6rem;">
      <h4 class="font-display" style="font-size:0.95rem; margin-bottom:0.4rem;">Repuestos de esta orden</h4>
      ${items.length
        ? `<ul style="margin:0; padding-left:1.1rem;">${items.map(it => `<li>${esc(it.nombre)} × ${esc(it.cantidad)}</li>`).join("")}</ul>`
        : `<p style="color:var(--text-muted); margin:0;">Sin repuestos registrados todavía.</p>`}
    </div>`;
}

// Reasignar mecánico / cambiar origen del trabajo, editable mientras la orden
// no esté finalizada — una vez cobrada, el trabajo queda fijo, igual que su
// monto (misma razón: no se toca un registro que ya se usó para cobrar).
async function renderDetalleMecanico(o) {
  const wrap = document.getElementById("detalleMecanicoWrap");
  if (o.finalizada) {
    wrap.innerHTML = `Asignada a <b>${esc(o.mecanico || "Sin asignar")}</b> · <span class="pill ${origenTrabajoDe(o) === "negocio" ? "presupuesto" : "entregado"}">${origenTrabajoDe(o) === "negocio" ? "Negocio" : "Taller"}</span>`;
    return;
  }
  // Solo el administrador asigna y reasigna. Al cajero y al mecánico se les
  // enseña el nombre en texto: la información sigue ahí, la palanca no.
  if (!puedeAsignarMecanico()) {
    wrap.innerHTML = `Asignada a <b>${esc(o.mecanico || "Sin asignar")}</b> · <span class="pill ${origenTrabajoDe(o) === "negocio" ? "presupuesto" : "entregado"}">${origenTrabajoDe(o) === "negocio" ? "Negocio" : "Taller"}</span>`;
    return;
  }
  wrap.innerHTML = `Asignada a
    <select id="detalleMecanicoSel" style="display:inline-block; width:auto; padding:0.1rem 0.4rem; margin:0;"></select>
    · <select id="detalleOrigenSel" style="display:inline-block; width:auto; padding:0.1rem 0.4rem; margin:0;">
        <option value="taller">Taller</option><option value="negocio">Negocio</option>
      </select>`;
  await poblarSelectMecanico("detalleMecanicoSel", o.mecanico, o.mecanicoId);
  const selMec = document.getElementById("detalleMecanicoSel"), selOrigen = document.getElementById("detalleOrigenSel");
  selOrigen.value = origenTrabajoDe(o);
  /* 3.15.1 (OBS-E1a): cada cambio de estos selectores es una escritura en la nube (+1 revisión de la orden). En un teléfono es fácil
     cambiarlos sin querer al desplazar, así que se confirma antes de guardar; si se cancela, el selector vuelve a lo guardado. */
  let mecGuardado = selMec.value, origenGuardado = selOrigen.value;
  selMec.addEventListener("change", async () => {
    if (!puedeAsignarMecanico()) { bloquear("Solo el administrador asigna trabajo"); return; }
    const nombre = selMec.selectedOptions?.[0]?.textContent?.trim() || "sin asignar";
    if (!(await showConfirm(`¿Asignar la orden #${o.id} a «${nombre}»?`, { titulo: "Cambiar mecánico", textoOk: "Sí, asignar" }))) {
      selMec.value = mecGuardado; return;
    }
    await updateOrder(o.id, ord => {
      const a = asignacionDesdeSelect("detalleMecanicoSel");
      ord.mecanico = a.mecanico; ord.mecanicoId = a.mecanicoId;
    });
    mecGuardado = selMec.value;
    toast("Mecánico actualizado");
    renderOrdersList();
  });
  selOrigen.addEventListener("change", async (e) => {
    const origen = e.target.value === "negocio" ? "negocio" : "taller";
    if (!(await showConfirm(`¿Marcar la orden #${o.id} como trabajo del ${origen === "negocio" ? "negocio" : "taller"}?`, { titulo: "Origen del trabajo", textoOk: "Sí, cambiar" }))) {
      selOrigen.value = origenGuardado; return;
    }
    await updateOrder(o.id, ord => { ord.origenTrabajo = origen; });
    origenGuardado = origen;
    toast("Origen del trabajo actualizado");
  });
}

/* Una orden entregada es historial para el mecánico. La base ya lo impide
   desde 4D, pero no queremos que se entere escribiendo y recibiendo un error:
   los campos no deben poder tocarse siquiera. */
function bloquearCamposSiEntregada(o) {
  if (!esMecanicoCuenta()) return;
  const cerrada = o?.estado === "entregado" || !esTrabajoPropio(o);
  ["inputKm", "inputFotos"].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = cerrada;
  });
  document.querySelectorAll("#stageContent textarea, #stageContent input").forEach(el => {
    el.disabled = cerrada;
  });
}

function updateActionBar(o) {
  const isLast = o.estado === STAGES[STAGES.length - 1].key;
  document.getElementById("btnCorregirOrden").style.display = puedeCorregirOrdenCobrada(o) ? "inline-flex" : "none";
  const btnAvanzar = document.getElementById("btnAvanzar");
  const btnRetroceder = document.getElementById("btnRetroceder");
  const btnFactura = document.getElementById("btnImprimirFactura");
  const badge = document.getElementById("finalizadoBadge");

  /* El mecánico no retrocede, no factura y no entrega. Solo tiene el paso
     siguiente, con el nombre de lo que va a hacer — y en "calidad" ni eso:
     ahí su parte terminó y le toca a administración. */
  if (esMecanicoCuenta()) {
    btnFactura.style.display = "none";
    document.getElementById("btnEnviarFacturaWA").style.display = "none";
    btnRetroceder.style.display = "none";
    const paso = AVANCE_MECANICO[o.estado];
    badge.style.display = "none";
    if (o.estado === "entregado") {
      btnAvanzar.style.display = "none";
      badge.style.display = "inline-flex";
      badge.textContent = "Trabajo entregado — solo lectura";
      return;
    }
    if (!paso || !paso.siguiente) {
      btnAvanzar.style.display = "none";
      badge.style.display = "inline-flex";
      badge.textContent = paso?.texto || "Sin acciones pendientes";
      return;
    }
    btnAvanzar.style.display = "inline-flex";
    btnAvanzar.textContent = paso.texto;
    return;
  }

  btnFactura.style.display = isLast ? "inline-flex" : "none";
  document.getElementById("btnEnviarFacturaWA").style.display = isLast ? "inline-flex" : "none";

  if (o.finalizada) {
    btnAvanzar.style.display = "none";
    btnRetroceder.style.display = "none";
    badge.style.display = "inline-flex";
    badge.textContent = `✓ Trabajo finalizado el ${FechaNegocio.fecha(o.finalizadoEn)}`;
  } else {
    badge.style.display = "none";
    btnRetroceder.style.display = "inline-flex";
    btnAvanzar.style.display = "inline-flex";
    btnAvanzar.textContent = isLast ? textoFinalizar(o).boton : "Avanzar a la siguiente etapa →";
  }
}

function renderStageTracker(estado, finalizada) {
  const idx = STAGES.findIndex(s => s.key === estado);
  document.getElementById("stageTracker").innerHTML = STAGES.map((s, i) => {
    const cls = i < idx ? "done" : i === idx ? "current" : "";
    return `<button class="stage ${cls}" data-i="${i}"><div class="idx">${String(i + 1).padStart(2, "0")}</div><h4>${s.label}</h4></button>`;
  }).join("");
  document.querySelectorAll(".stage").forEach(btn => {
    if (esMecanicoCuenta()) { btn.disabled = true; btn.style.cursor = "default"; return; }
    btn.addEventListener("click", async () => {
      if (finalizada) { toast("Este trabajo ya está finalizado", "off"); return; }
      const i = Number(btn.dataset.i);
      /* 3.15.1 (OBS-E1a): un toque en la barra era una escritura en la nube sin preguntar (fácil al desplazar en un teléfono), y tocar
         la etapa en la que ya estaba la orden también guardaba (+1 revisión sin cambio). Ahora la etapa actual no hace nada y las demás
         se confirman. */
      if (i === idx) return;
      if (!(await showConfirm(`¿Pasar la orden #${currentOrderId} a «${STAGES[i].label}»?`, { titulo: "Cambiar etapa", textoOk: "Sí, cambiar" }))) return;
      const o = await updateOrder(currentOrderId, ord => setStage(ord, STAGES[i].key));
      toast(`Etapa: ${STAGES[i].label}`);
      openOrder(o.id);
    });
  });
}

/* 3.17.1 (pedido 12) · EL COBRO DE UNA ORDEN, SIN ENGAÑOS
   Antes, con la orden YA finalizada seguían editables «Tipo de cobro» y «¿Abonó algo?»: solo cambiaban datos de este teléfono, la
   pantalla decía «Queda debiendo L 730» y el crédito no existía (la nube la había cobrado de contado). Ahora:
     · finalizada → solo lectura, con lo que registró la NUBE; si en el teléfono quedó un «crédito» que nunca existió, se dice;
     · sin finalizar → se dice que falta, y el botón lleva escrito lo que va a pasar. */
async function cobroDeLaOrden(o) {
  let sinCredito = false;
  if (o.finalizada && !o.cobroNube && o.tipoCobro === "credito" && finanzasNube()) {
    const [creditos, ops] = await Promise.all([DB.getAll("creditos"), syncBd.outbox.todos().catch(() => null)]);
    // con el cobro todavía en la cola (o sin poder leerla) no se afirma nada
    sinCredito = !!ops && !ops.some((x) => x.rpc === "finalizar_orden" && x.params?.p_orden_id === o.uid) && !creditos.some((c) => c.ordenId === o.id);
  }
  return FinanzasCalc.cobroOrden(o, { sinCredito });
}
const METODO_PAGO_TXT = { efectivo: "efectivo", transferencia: "transferencia", tarjeta: "tarjeta" };
function htmlCobroRegistrado(c, o) {
  const metodo = METODO_PAGO_TXT[c.metodo] || c.metodo;
  const linea = c.tipo === "credito"
    ? `💳 Crédito · abonó <b>${money(c.abono)}</b>${c.abono > 0 ? ` en ${esc(metodo)}` : ""} · quedó debiendo <b>${money(c.saldo)}</b>`
    : `💵 Contado · <b>${money(c.total)}</b> en ${esc(metodo)}`;
  return `<div class="card" data-cobro-registrado="${c.tipo}">
        <h4 class="font-display" style="font-size:0.95rem; margin-bottom:0.4rem;">Cobro registrado</h4>
        <p style="margin:0 0 0.4rem;">${linea}</p>
        ${c.tipo === "credito" ? `<p class="hint" style="margin:0;">Los pagos siguientes se anotan en Créditos.</p>` : ""}
        ${c.perdido ? `<p class="aviso-cobro" data-cobro-perdido>⚠ En este teléfono se marcó «Crédito» con abono de ${money(c.perdido.abono)} después de cobrarla. Ese crédito no se registró: la caja tiene ${money(c.total)}.
          ${c.perdido.saldo > 0 ? `Si el cliente todavía debe ${money(c.perdido.saldo)}, corrige la orden y cóbrala a crédito.` : ""}</p>` : ""}
        ${puedeCorregirOrdenCobrada(o) ? `<button type="button" class="btn ghost small" id="btnCobroCorregir">✏️ ¿Se cobró mal? Corregir</button>` : ""}
      </div>`;
}
/* Lo que hará «Finalizar», en palabras: en el botón y otra vez, con los montos, al confirmar. */
function textoFinalizar(o) {
  const c = FinanzasCalc.cobroOrden({ ...o, finalizada: false });
  if (!(c.total > 0)) return { boton: "Finalizar trabajo sin cobro", aviso: "Esta orden no tiene nada que cobrar. Se cierra sin mover la caja." };
  if (c.tipo === "contado") return { boton: `Cobrar ${money(c.total)} de contado y finalizar`,
    aviso: `El cliente pagó TODO: ${money(c.total)} en ${METODO_PAGO_TXT[o.metodoPago] || "efectivo"}. Ese dinero entra a la caja. Si queda debiendo algo, cancela y elige «Crédito».` };
  if (!(c.saldo > 0)) return { boton: `Cobrar ${money(c.total)} y finalizar`, aviso: `El abono cubre todo el total: entran ${money(c.abono)} a la caja y no queda saldo.` };
  return { boton: c.abono > 0 ? `Registrar abono de ${money(c.abono)} y crédito de ${money(c.saldo)}` : `Registrar crédito de ${money(c.saldo)}`,
    aviso: c.abono > 0 ? `Entran ${money(c.abono)} a la caja y el cliente queda debiendo ${money(c.saldo)} en Créditos.` : `No entra dinero a la caja. El cliente queda debiendo ${money(c.saldo)} en Créditos.` };
}
function pintarBotonFinalizar(o) { document.getElementById("btnAvanzar").textContent = textoFinalizar(o).boton; }
function conectarCobroEntrega(o, total) {
  document.getElementById("entregaMetodoPago").addEventListener("change", (e) => {
    updateOrder(o.id, ord => { ord.metodoPago = e.target.value; });
  });
  document.getElementById("entregaTipoCobro").querySelectorAll(".seg-opt").forEach(btn => {
    btn.addEventListener("click", async () => {
      const tipo = btn.dataset.tipo;
      const ord = await updateOrder(o.id, x => { x.tipoCobro = tipo; });
      renderStageContent(ord); updateActionBar(ord);
    });
  });
  document.getElementById("entregaAbono").addEventListener("input", (e) => {
    const abono = Number(e.target.value) || 0;
    document.getElementById("entregaSaldo").textContent = money(Math.max(0, total - abono));
    pintarBotonFinalizar({ ...o, tipoCobro: "credito", abonoInicial: abono });
    document.getElementById("entregaAbonoMetodoBox").style.display = abono > 0 ? "block" : "none";
  });
  document.getElementById("entregaAbono").addEventListener("change", (e) => {
    updateOrder(o.id, ord => { ord.abonoInicial = Number(e.target.value) || 0; });
  });
  document.getElementById("entregaAbonoMetodo").addEventListener("change", (e) => {
    updateOrder(o.id, ord => { ord.abonoMetodo = e.target.value; });
  });
}

async function renderStageContent(o) {
  const el = document.getElementById("stageContent");

  if (o.estado === "recibido") {
    el.innerHTML = `<div class="card"><p style="color:var(--text-muted); margin:0;">Moto recibida. Cuando el mecánico la revise, avanza a <b>Diagnóstico</b> (o toca esa etapa arriba).</p></div>`;

  } else if (o.estado === "diagnostico") {
    el.innerHTML = `
      <div class="card">
        <h4 class="font-display" style="font-size:0.95rem; margin-bottom:0.6rem;">Diagnóstico</h4>
        <label>Notas del mecánico</label>
        <textarea id="diagNotas" rows="3">${esc(o.diagnostico?.notas || "")}</textarea>
        <label>Tiempo estimado (horas)</label>
        <input type="number" id="diagHoras" style="max-width:160px;" value="${o.diagnostico?.horas ?? ""}">
      </div>`;
    document.getElementById("diagNotas").addEventListener("change", (e) => updateOrder(o.id, ord => { ord.diagnostico = { ...(ord.diagnostico || {}), notas: e.target.value }; }));
    document.getElementById("diagHoras").addEventListener("change", (e) => updateOrder(o.id, ord => { ord.diagnostico = { ...(ord.diagnostico || {}), horas: Number(e.target.value) || 0 }; }));

  } else if (o.estado === "presupuesto") {
    /* Aquí viven los importes. El mecánico no los ve — ni siquiera se cargan
       para esconderlos después: simplemente no se pide el bloque. */
    if (esMecanicoCuenta()) {
      el.innerHTML = `<div class="card"><p style="color:var(--text-muted); margin:0;">
        Diagnóstico entregado. La cotización la prepara administración; cuando esté lista podrás empezar la reparación.
      </p></div>`;
    } else {
      await renderPresupuestoStage(o);
    }

  } else if (o.estado === "reparacion") {
    el.innerHTML = `
      <div class="card">
        <h4 class="font-display" style="font-size:0.95rem; margin-bottom:0.6rem;">Reparación en curso</h4>
        <label>Notas de avance</label>
        <textarea id="repNotas" rows="3" placeholder="Qué se ha hecho, qué falta...">${esc(o.reparacionNotas || "")}</textarea>
      </div>`;
    document.getElementById("repNotas").addEventListener("change", (e) => updateOrder(o.id, ord => { ord.reparacionNotas = e.target.value; }));
    // 3.15 (Bloque 2): durante la reparación el taller sigue ajustando repuestos y mano de obra (solo la diferencia mueve stock)
    if (!esMecanicoCuenta()) await renderPresupuestoStage(o, { anexar: true });

  } else if (o.estado === "calidad") {
    const chk = o.calidadChecklist || {};
    const items = [
      ["pruebaManejo", "Prueba de manejo"],
      ["fugas", "Sin fugas de aceite/combustible"],
      ["torque", "Torque de piezas verificado"],
      ["limpieza", "Moto limpia y lista para entregar"],
    ];
    el.innerHTML = `
      <div class="card">
        <h4 class="font-display" style="font-size:0.95rem; margin-bottom:0.4rem;">Control de calidad</h4>
        <div class="checklist">
          ${items.map(([key, label]) => `
            <label><input type="checkbox" data-key="${key}" ${chk[key] ? "checked" : ""}> ${label}</label>
          `).join("")}
        </div>
      </div>`;
    el.querySelectorAll("input[type=checkbox]").forEach(cb => {
      cb.addEventListener("change", (e) => updateOrder(o.id, ord => {
        ord.calidadChecklist = { ...(ord.calidadChecklist || {}), [e.target.dataset.key]: e.target.checked };
      }));
    });
    // 3.16: en Calidad todavía se corrigen repuestos y mano de obra (lo que se encontró en la prueba de manejo)
    if (!esMecanicoCuenta()) await renderPresupuestoStage(o, { anexar: true, soloLectura: !puedeCorregirRenglones(o) });

  } else if (o.estado === "entregado" && esMecanicoCuenta()) {
    // ni importes ni tipo de cobro ni garantía: para él es un registro cerrado
    el.innerHTML = `<div class="card">
      <h4 class="font-display" style="font-size:0.95rem; margin-bottom:0.4rem;">Entregada</h4>
      <p style="color:var(--text-muted); margin:0;">Este trabajo ya se entregó. Queda como historial: puedes consultarlo, no modificarlo.</p>
    </div>`;

  } else if (o.estado === "entregado") {
    const total = (o.items || []).reduce((s, it) => s + it.cantidad * it.precio, 0);
    const esCredito = o.tipoCobro === "credito";
    const cobro = await cobroDeLaOrden(o);
    const garantiaDias = o.garantiaDias ?? 30;
    const venceEn = o.entregadoEn ? o.entregadoEn + garantiaDias * 86400000 : null;
    const vigente = !venceEn || Date.now() <= venceEn;
    const fechaVence = venceEn ? FechaNegocio.fecha(venceEn) : "—";
    el.innerHTML = (cobro.registrado ? htmlCobroRegistrado(cobro, o) : `
      <div class="card">
        <h4 class="font-display" style="font-size:0.95rem; margin-bottom:0.4rem;">Entregada · falta registrar el cobro</h4>
        <p class="aviso-cobro" data-cobro-pendiente role="status">⚠ Todavía no hay nada en la caja ni en Créditos. Elige cómo pagó y toca el botón de abajo.</p>
        <p style="color:var(--text-muted); margin-bottom:0.6rem;">Total a cobrar: <b style="color:var(--text);">${money(total)}</b>. Imprime la factura con el botón de abajo antes de despedir al cliente.</p>
        <label>Tipo de cobro</label>
        <div class="seg-toggle" id="entregaTipoCobro" style="max-width:320px;">
          <button type="button" class="seg-opt ${esCredito ? "" : "active"}" data-tipo="contado">💵 Contado</button>
          <button type="button" class="seg-opt ${esCredito ? "active" : ""}" data-tipo="credito">💳 Crédito</button>
        </div>
        <div id="entregaContadoBox" style="display:${esCredito ? "none" : "block"};">
          <label>Método de pago</label>
          <select id="entregaMetodoPago" style="max-width:220px;">
            <option value="efectivo" ${o.metodoPago === "efectivo" || !o.metodoPago ? "selected" : ""}>Efectivo</option>
            <option value="transferencia" ${o.metodoPago === "transferencia" ? "selected" : ""}>Transferencia</option>
            <option value="tarjeta" ${o.metodoPago === "tarjeta" ? "selected" : ""}>Tarjeta</option>
          </select>
        </div>
        <div id="entregaCreditoBox" style="display:${esCredito ? "block" : "none"};">
          <label>¿Abonó algo ahora? (L.)</label>
          <input type="number" id="entregaAbono" min="0" step="0.01" style="max-width:220px;" placeholder="0.00" value="${o.abonoInicial || ""}">
          <div id="entregaAbonoMetodoBox" style="display:${(o.abonoInicial || 0) > 0 ? "block" : "none"};">
            <label>Método del abono</label>
            <select id="entregaAbonoMetodo" style="max-width:220px;">
              <option value="efectivo" ${o.abonoMetodo === "efectivo" || !o.abonoMetodo ? "selected" : ""}>Efectivo</option>
              <option value="transferencia" ${o.abonoMetodo === "transferencia" ? "selected" : ""}>Transferencia</option>
              <option value="tarjeta" ${o.abonoMetodo === "tarjeta" ? "selected" : ""}>Tarjeta</option>
            </select>
          </div>
          <div class="saldo-aviso" style="max-width:320px;"><span>Queda debiendo</span><b id="entregaSaldo">${money(Math.max(0, total - (o.abonoInicial || 0)))}</b></div>
          <p class="hint" style="margin:0;">El crédito y el abono se registran al tocar el botón de abajo; antes no.</p>
        </div>
      </div>`) + `
      <div class="card" style="margin-top:1rem;">
        <h4 class="font-display" style="font-size:0.95rem; margin-bottom:0.4rem;">Garantía</h4>
        <div class="field-row" style="grid-template-columns:1fr 1fr;">
          <div><label>Días de garantía</label><input type="number" id="garantiaDiasInput" min="0" value="${garantiaDias}"></div>
          <div><label>Vence</label>
            <p style="margin:0.55rem 0 0; display:flex; align-items:center; gap:0.5rem;">
              ${fechaVence} <span class="pill ${vigente ? "entregado" : "reparacion"}">${vigente ? "Vigente" : "Vencida"}</span>
            </p>
          </div>
        </div>
        <button class="btn wa small" id="btnEnviarGarantiaWA" style="margin-top:0.4rem;">Enviar nota de garantía por WhatsApp</button>
      </div>`;
    if (!cobro.registrado) conectarCobroEntrega(o, total);
    document.getElementById("btnCobroCorregir")?.addEventListener("click", () => document.getElementById("btnCorregirOrden").click());
    document.getElementById("garantiaDiasInput").addEventListener("change", async (e) => {
      const dias = Number(e.target.value) || 0;
      const ord = await updateOrder(o.id, x => { x.garantiaDias = dias; });
      renderStageContent(ord);
    });
    document.getElementById("btnEnviarGarantiaWA").addEventListener("click", () => {
      const ventana = abrirVentanaWA(); // sincrónico, antes de cualquier await
      const { cliente, moto } = currentOrderCache;
      const motoDesc = `${moto.marca} ${moto.modelo}`.trim();
      const cuerpo = vigente
        ? `tu garantía por el trabajo en tu ${motoDesc} (orden #${o.id}) sigue vigente hasta el ${fechaVence}. Cualquier falla relacionada, contáctanos.`
        : `tu garantía por el trabajo en tu ${motoDesc} (orden #${o.id}) venció el ${fechaVence}. Si necesitas otra revisión, con gusto te ayudamos.`;
      const texto = `Hola ${cliente.nombre}, ${cuerpo} — ENTIMOTORS`;
      navegarWA(ventana, cliente.telefono, texto);
    });
    // 3.16: antes de cobrar todavía se corrige el detalle; ya cobrada queda a la vista en solo lectura
    await renderPresupuestoStage(o, { anexar: true, soloLectura: !puedeCorregirRenglones(o) });
  }
}

/* ---- 3.15 · Bloque 2 · presupuesto de la orden ----
   · Renglones separados por tipo: taller/mano de obra, repuestos del negocio, repuestos manuales y los viejos sin clasificar.
   · Pendiente / rechazado: los repuestos del negocio NO tocan el inventario (no hay reservas).
   · Aprobar: el servidor verifica TODO el stock y descuenta cada repuesto exactamente una vez (garantía de la base); si falta
     algo no aprueba nada y nombra el producto. Sin red la aprobación queda PENDIENTE DE CONFIRMACIÓN en la cola y la decide el
     servidor al volver: nunca se pinta como aprobada antes (presupuestoEstado solo baja del servidor).
   · Después de aprobar, editar o quitar un renglón ajusta solo la diferencia (lo calcula el servidor, con movimientos
     compensatorios; nunca se borra historia). */
function estadoPresupuesto(o) {
  if (o.presupuestoEstado) return o.presupuestoEstado;
  // modo local (o una orden que todavía no bajó con el campo): la aprobación local de siempre cuenta como aprobada
  return o.aprobacion?.via === "local" ? "aprobado" : "pendiente";
}
function etiquetaStockRenglon(it) {
  if (!finanzasNube() || tipoRenglon(it) !== "repuesto_inventario") return "";
  if (!it.uid) return `<span class="renglon-tag espera">sin enviar</span>`;
  const apl = Number(it.cantidadAplicada) || 0;
  if (apl >= it.cantidad) return `<span class="renglon-tag ok">descontado</span>`;
  if (apl > 0) return `<span class="renglon-tag espera">descontado ${apl} de ${it.cantidad}</span>`;
  return `<span class="renglon-tag">se descuenta al aprobar</span>`;
}

/* 3.16 · Los renglones se corrigen en CUALQUIER etapa mientras la orden no esté cobrada (el servidor solo los cierra con
   finalizada/anulada: editar_item_orden y quitar_item_orden, sync-15b). Ya cobrada se ven en solo lectura: para corregirla se reabre
   (3.17.0 · «Corregir orden cobrada», reabrirOrdenNube) o se anula. */
function puedeCorregirRenglones(o) {
  return !esMecanicoCuenta() && !o.finalizada && !o.anulada;
}

async function renderPresupuestoStage(o, { anexar = false, soloLectura = false } = {}) {
  const items = o.items || [];
  const el = document.getElementById("stageContent");
  const html = `
    <div class="card" id="presupuestoCard"${anexar ? ` style="margin-top:0.8rem;"` : ""}>
      <h4 class="font-display" style="font-size:0.95rem; margin-bottom:0.6rem;">${anexar ? "Repuestos y mano de obra" : "Presupuesto"}</h4>
      <div class="presupuesto-estado" id="presupuestoEstado"></div>
      <div class="table-scroll">
        <table id="tablaItems" class="tabla-renglones tabla-tarjetas">
          <thead><tr><th>Ítem</th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Subtotal</th><th></th></tr></thead>
          <tbody id="itemsBody"></tbody>
        </table>
      </div>
      <div style="display:flex; justify-content:space-between; margin-top:0.6rem; font-weight:600;">
        <span>Total</span><span id="itemsTotal" style="font-variant-numeric:tabular-nums;">${money(items.reduce((s, it) => s + it.cantidad * it.precio, 0))}</span>
      </div>
      ${esMecanicoCuenta() ? "" : htmlFotosPresupuesto(o)}
      ${soloLectura
        ? `<p class="hint" style="margin:0.7rem 0 0;">${puedeCorregirOrdenCobrada(o)
            ? "La orden ya se cobró: para corregirla usa «✏️ Corregir orden cobrada» (PIN del propietario)."
            : "La orden ya se cobró: para corregirla hay que anularla (PIN del propietario)."}</p>`
        : `<button class="btn small" id="btnAgregarItem" style="margin-top:0.7rem;">+ Agregar mano de obra o repuesto</button>
      <div id="aprobacionBox" style="margin-top:1rem; padding-top:1rem; border-top:1px solid var(--line);"></div>`}
    </div>`;
  if (anexar) el.insertAdjacentHTML("beforeend", html); else el.innerHTML = html;

  document.getElementById("itemsBody").innerHTML = items.length ? filasTablaRenglones(items, ({ it, i }) => `
    <tr>
      <td class="celda-principal">${esc(it.nombre)}${etiquetaStockRenglon(it)}</td><td class="num" data-label="Cantidad">${it.cantidad}</td><td class="num" data-label="Precio">${money(it.precio)}</td><td class="num" data-label="Subtotal">${money(it.cantidad * it.precio)}</td>
      <td class="num">${soloLectura ? "" : `<span class="acciones acciones-renglon"><button type="button" class="btn ghost small" data-editar="${i}" title="Editar renglón" aria-label="Editar ${esc(it.nombre)}">✎<span class="solo-telefono"> Editar</span></button><button type="button" class="btn ghost small danger" data-quitar="${i}" title="Quitar ítem" aria-label="Quitar ${esc(it.nombre)}">🗑<span class="solo-telefono"> Quitar</span></button></span>`}</td>
    </tr>`, { cols: 5, colSub: 3 }) : `<tr><td colspan="5" style="color:var(--text-faint);">Sin ítems todavía</td></tr>`;

  conectarFotosPresupuesto(o);
  if (soloLectura) return;
  document.getElementById("itemsBody").querySelectorAll("[data-editar]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.editar);
      const it = ((await DB.get("ordenes", o.id)).items || [])[idx];
      if (!it) return;
      editorRenglonOrden.abrir({ tipo: it.tipo ?? null, nombre: it.nombre, cantidad: it.cantidad, precio: it.precio, inventarioId: it.origenInventarioId ?? null,
        idx, uid: it.uid || null, ordenId: o.id });
    });
  });

  document.getElementById("itemsBody").querySelectorAll("[data-quitar]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.dataset.quitar);
      const ord = await DB.get("ordenes", o.id);
      if (finanzasNube()) {
        // quitar_item_orden devuelve EXACTAMENTE lo aplicado de ese renglón (0 si el presupuesto no estaba aprobado),
        // con un movimiento compensatorio idempotente por op_id
        const it = (ord.items || [])[idx];
        if (!it) return;
        let r;
        try { r = await quitarItemOrdenNube(ord, it); } catch (err) { toast("No se pudo quitar: " + mensajeStock(err.message), "off"); return; }
        ord.items.splice(idx, 1);
        await DB.save("ordenes", ord);
        if (r.estado === "ok") await bajarNube(["ordenes", "inventario"]);
        const dev = Number(r.resultado?.devuelto) || 0;
        toast(r.estado === "pendiente" ? "Ítem quitado sin conexión: se enviará al volver la red" : dev > 0 ? `Ítem quitado · ${dev} devuelto(s) al inventario` : "Ítem quitado",
          r.estado === "pendiente" ? "off" : undefined);
        openOrder(o.id);
        return;
      }
      const [removido] = (ord.items || []).splice(idx, 1);
      if (removido?.origenInventarioId) {
        const rep = await DB.get("inventario", removido.origenInventarioId);
        if (rep) { rep.cantidad += removido.cantidad; await DB.save("inventario", rep); }
      }
      await DB.save("ordenes", ord);
      markDirty();
      toast(removido?.origenInventarioId ? "Ítem quitado y stock devuelto al inventario" : "Ítem quitado");
      openOrder(o.id);
    });
  });

  document.getElementById("btnAgregarItem").addEventListener("click", () => editorRenglonOrden.abrir(null, { ordenId: o.id }));
  await pintarAprobacion(o);
}

async function pintarAprobacion(o) {
  const box = document.getElementById("aprobacionBox"), est = document.getElementById("presupuestoEstado");
  if (!box || !est) return;
  const estado = estadoPresupuesto(o);
  const enCola = await decisionPresupuestoEnCola(o.uid);
  const esperando = enCola && ["pending", "syncing"].includes(enCola.estado) ? enCola : null;
  const rechazo = enCola && enCola.estado === "rejected" ? enCola : null;
  const fecha = (ms) => (ms ? FechaNegocio.fechaHora(ms) : "");
  const [clase, texto] = { aprobado: ["entregado", "Aprobado"], rechazado: ["reparacion", "No aprobado"] }[estado] || ["presupuesto", "Pendiente de aprobación"];
  const detalle = estado === "aprobado" ? [fecha(o.aprobadoEn || o.aprobacion?.en), o.aprobacionVia ? `vía ${o.aprobacionVia}` : ""].filter(Boolean).join(" · ")
    : estado === "rechazado" ? fecha(o.rechazadoEn) : "";
  const nombreDecision = { aprobar: "aprobación", rechazar: "decisión de no aprobar", reabrir: "reapertura" };
  est.innerHTML = `<span class="pill ${clase}" id="presupuestoEstadoPill" data-estado="${estado}">${texto}</span>${detalle ? `<span class="hint" style="margin:0;">${esc(detalle)}</span>` : ""}`
    + (esperando ? `<div class="presupuesto-aviso" id="presupuestoPendienteConfirmacion">La ${nombreDecision[esperando.params.p_decision] || "decisión"} se guardó sin conexión y está
        <b>pendiente de confirmación</b>. Todavía no se descontó nada: el servidor la confirma (o la rechaza) al volver la red.</div>` : "")
    + (rechazo ? `<div class="presupuesto-aviso error" id="presupuestoConflicto">No se pudo confirmar la ${nombreDecision[rechazo.params.p_decision] || "decisión"}:
        ${esc(mensajeStock(rechazo.error?.mensaje || "el servidor la rechazó"))} El presupuesto sigue «${esc(texto.toLowerCase())}» y tus renglones siguen aquí.
        <button type="button" class="btn ghost small" id="btnDescartarConflicto">Entendido</button></div>` : "");

  const wa = o.aprobacion?.via === "whatsapp" && estado === "pendiente"
    // el sistema abrió WhatsApp; que el mensaje saliera depende de la persona
    ? `<p class="hint" id="aprobacionEstado" style="margin:0.5rem 0 0;">WhatsApp abierto el ${fecha(o.aprobacion.en)} — pendiente de respuesta del cliente.</p>` : "";
  if (esperando) box.innerHTML = `<p class="hint" style="margin:0;">Esperando la confirmación del servidor.</p>`;
  else if (estado === "pendiente") box.innerHTML = `
    <p class="hint" style="margin-top:0;">El cliente puede aprobar por WhatsApp (se le escribe a su número), o directo aquí si está en el local. Al aprobar salen del inventario los repuestos del negocio.</p>
    <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
      <button class="btn wa" id="btnEnviarWA">Enviar presupuesto por WhatsApp</button>
      <button class="btn primary" id="btnAprobarLocal">Aprobar en el local</button>
      <button class="btn ghost" id="btnRechazarPresupuesto">No aprobó</button>
    </div>${wa}`;
  else if (estado === "aprobado") box.innerHTML = `<p class="hint" style="margin:0;">Los repuestos del negocio ya salieron del inventario. Si cambias cantidades o productos, se ajusta solo la diferencia.</p>`;
  else box.innerHTML = `<p class="hint" style="margin-top:0;">No aprobado: no se descontó nada (lo que se hubiera descontado volvió al inventario).</p>
    <button class="btn" id="btnReabrirPresupuesto">Reabrir presupuesto</button>`;
  // el aviso y su botón para escribirle al cliente son del Taller, no de Mi Trabajo
  if (estado === "aprobado" && !esperando && !esMecanicoCuenta()) pintarPresupuestoModificado(o, est);

  document.getElementById("btnDescartarConflicto")?.addEventListener("click", async () => {
    await syncFin.descartarRechazo(rechazo.seq);
    pintarAprobacion(await DB.get("ordenes", o.id));
  });
  document.getElementById("btnEnviarWA")?.addEventListener("click", () => {
    // sincrónico hasta abrir WhatsApp (usa lo que openOrder dejó en currentOrderCache): el toque sigue vigente
    const { o: ord, moto, cliente } = currentOrderCache;
    const texto = textoPresupuesto(ord, moto, cliente);
    const marcarEnviado = async () => {
      await updateOrder(o.id, x => { x.aprobacion = { via: "whatsapp", en: Date.now() }; });
      pintarAprobacion(await DB.get("ordenes", o.id));
    };
    // 3.16.1 (cambio 10): con fotos del presupuesto que el cliente no ha visto, se mandan junto con el texto
    if (fotosPresupuestoNuevas(ord).length) { abrirProgresoFotos(ord, cliente, texto, fotosDelPresupuesto(ord), opcionesFotosPresupuesto(ord, marcarEnviado)); return; }
    if (!navegarWA(abrirVentanaWA(), cliente.telefono, texto)) return;
    marcarEnviado();
    toast(`WhatsApp abierto con el presupuesto para ${cliente.nombre} — falta pulsar enviar`);
  });
  const decidir = (decision) => async (ev) => {
    const btn = ev.currentTarget;
    if (decision === "rechazar" && !(await showConfirm("El presupuesto queda como no aprobado. No se descuenta nada y lo que se hubiera descontado vuelve al inventario.",
      { titulo: "¿El cliente no aprobó?", textoOk: "Sí, no aprobó" }))) return;
    btn.disabled = true;
    try {
      if (finanzasNube()) {
        if (!o.uid) { toast("La orden todavía no llegó a la nube: espera unos segundos y vuelve a intentarlo.", "off"); return; }
        let r;
        try { r = await decidirPresupuestoNube(o.id, decision, "local"); }
        catch (err) {
          const msg = mensajeStock(err.message);
          toast(msg, "off");
          est.insertAdjacentHTML("beforeend", `<div class="presupuesto-aviso error" id="presupuestoError">${esc(msg)}</div>`);
          return;
        }
        if (r.estado === "pendiente") toast("Sin conexión: queda pendiente de confirmación. No se descontó nada todavía.", "off");
        else {
          const mov = Number(r.resultado?.stock_movido) || 0;
          toast(decision === "aprobar" ? (mov ? `Presupuesto aprobado · ${mov} unidad(es) salieron del inventario` : "Presupuesto aprobado")
            : decision === "rechazar" ? (mov ? `Marcado como no aprobado · ${mov} unidad(es) volvieron al inventario` : "Marcado como no aprobado") : "Presupuesto reabierto");
        }
      } else {
        await updateOrder(o.id, x => {
          x.presupuestoEstado = decision === "aprobar" ? "aprobado" : decision === "rechazar" ? "rechazado" : "pendiente";
          x.aprobacion = decision === "aprobar" ? { via: "local", en: Date.now() } : null;
          x.rechazadoEn = decision === "rechazar" ? Date.now() : null;
        });
        toast(decision === "aprobar" ? "Aprobado en el local" : decision === "rechazar" ? "Marcado como no aprobado" : "Presupuesto reabierto");
      }
      // 3.16.1 (cambio 9): lo aprobado ahora es la referencia; rechazar o reabrir la borra
      const tras = await DB.get("ordenes", o.id);
      if (tras) guardarPresupuestoComunicado(tras, estadoPresupuesto(tras) === "aprobado" ? tras.items : null);
      openOrder(o.id);
    } finally { btn.disabled = false; }
  };
  document.getElementById("btnAprobarLocal")?.addEventListener("click", decidir("aprobar"));
  document.getElementById("btnRechazarPresupuesto")?.addEventListener("click", decidir("rechazar"));
  document.getElementById("btnReabrirPresupuesto")?.addEventListener("click", decidir("reabrir"));
}

/* 3.16.1 (cambio 9) · presupuesto modificado DESPUÉS de aprobarlo. Quitar, agregar o cambiar un renglón de un presupuesto
   aprobado se guardaba sin decir nada, y el cliente se quedaba con el presupuesto viejo. Ahora se compara con lo último que
   el cliente vio (lo aprobado, o el último presupuesto actualizado que se le mandó) y, si cambió, se avisa con «antes / ahora»
   y un botón para mandarle el nuevo. La referencia vive en ESTE dispositivo (localStorage), como la marca de fotos enviadas. */
const CLAVE_PRESUPUESTO_COMUNICADO = "enti_presupuesto_comunicado";
const firmaPresupuesto = (items) => JSON.stringify((items || []).map((it) => [it.nombre, Number(it.cantidad), Number(it.precio)]));
const totalPresupuesto = (items) => (items || []).reduce((s, it) => s + it.cantidad * it.precio, 0);
function presupuestosComunicados() {
  try { return JSON.parse(localStorage.getItem(CLAVE_PRESUPUESTO_COMUNICADO) || "{}") || {}; } catch (e) { return {}; }
}
function presupuestoComunicadoDe(o) { return presupuestosComunicados()[llaveFotosAvance(o)] || null; }
function guardarPresupuestoComunicado(o, items) {
  try {
    const m = presupuestosComunicados(), llave = llaveFotosAvance(o);
    if (items) m[llave] = { firma: firmaPresupuesto(items), total: totalPresupuesto(items), en: Date.now() }; else delete m[llave];
    localStorage.setItem(CLAVE_PRESUPUESTO_COMUNICADO, JSON.stringify(m));
  } catch (e) { /* sin almacenamiento: el aviso simplemente no aparece */ }
}
function textoPresupuesto(o, moto, cliente, antes) {
  const lineas = (o.items || []).map((it) => `- ${it.nombre} x${it.cantidad}: ${money(it.cantidad * it.precio)}`).join("\n");
  const total = money(totalPresupuesto(o.items));
  return antes
    ? `Hola ${cliente.nombre}, actualizamos el presupuesto de tu ${moto.marca} ${moto.modelo} (orden #${o.id}):\n\n${lineas}\n\nTotal: ${total} (antes ${money(antes.total)})\n\nCualquier duda, aquí estamos.`
    : `Hola ${cliente.nombre}, este es el presupuesto para tu ${moto.marca} ${moto.modelo} (orden #${o.id}):\n\n${lineas}\n\nTotal: ${total}\n\n¿Lo aprobamos para empezar la reparación?`;
}
function pintarPresupuestoModificado(o, est) {
  const ref = presupuestoComunicadoDe(o);
  // primera vez que este dispositivo ve la orden aprobada: lo que hay es lo que el cliente aprobó
  if (!ref) { guardarPresupuestoComunicado(o, o.items); return; }
  if (ref.firma === firmaPresupuesto(o.items)) return;
  est.insertAdjacentHTML("beforeend", `<div class="presupuesto-aviso" id="presupuestoModificado">
      <b>✏️ El presupuesto cambió después de aprobarlo.</b> Antes ${money(ref.total)}, ahora ${money(totalPresupuesto(o.items))}.
      Mándale al cliente el presupuesto nuevo para que lo tenga.
      <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-top:0.6rem;">
        <button type="button" class="btn wa" id="btnEnviarPresupuestoNuevo">Enviar presupuesto actualizado por WhatsApp</button>
        <button type="button" class="btn ghost" id="btnPresupuestoYaAvisado">Ya se lo dije</button>
      </div></div>`);
  document.getElementById("btnEnviarPresupuestoNuevo").addEventListener("click", () => {
    const { o: ord, moto, cliente } = currentOrderCache;
    const texto = textoPresupuesto(ord, moto, cliente, ref);
    const listo = () => { guardarPresupuestoComunicado(ord, ord.items); document.getElementById("presupuestoModificado")?.remove(); };
    if (fotosPresupuestoNuevas(ord).length) { abrirProgresoFotos(ord, cliente, texto, fotosDelPresupuesto(ord), opcionesFotosPresupuesto(ord, listo)); return; }
    if (!navegarWA(abrirVentanaWA(), cliente.telefono, texto)) return;
    listo();
    toast(`WhatsApp abierto con el presupuesto actualizado para ${cliente.nombre} — falta pulsar enviar`);
  });
  document.getElementById("btnPresupuestoYaAvisado").addEventListener("click", () => {
    guardarPresupuestoComunicado(o, o.items);
    document.getElementById("presupuestoModificado")?.remove();
  });
}

/* 3.16.1 (cambio 10) · fotos del presupuesto (la pieza dañada, el repuesto nuevo…) para que el cliente las vea. Van aparte de las
   fotos del avance (o.fotosPresupuesto en este dispositivo; 3.17.1: o.fotosPresupuestoNube, en la nube) y se mandan con el presupuesto por el
   menú de compartir, sin repetir las ya enviadas (marca propia «presupuesto:<orden>»). */
const llaveFotosPresupuesto = (o) => "presupuesto:" + llaveFotosAvance(o);
const fotosDelPresupuesto = (o) => [...(o.fotosPresupuesto || []), ...rutasDeFotos(o, "presupuesto")];
const fotosPresupuestoNuevas = (o) => FotosAvance.pendientes(fotosDelPresupuesto(o), FotosAvance.enviadasDe(llaveFotosPresupuesto(o)));
function opcionesFotosPresupuesto(o, alEnviar) {
  return { llave: llaveFotosPresupuesto(o), titulo: "Presupuesto por WhatsApp", tituloCompartir: `Presupuesto de la orden #${o.id}`, archivo: `presupuesto-orden-${o.id}`, alEnviar };
}
function htmlFotosPresupuesto(o) {
  const fotos = o.fotosPresupuesto || [], nube = rutasDeFotos(o, "presupuesto");
  return `<div id="presupuestoFotos" style="margin-top:0.9rem;">
      <b style="display:block; margin-bottom:0.2rem;">Fotos del presupuesto</b>
      <p class="hint" style="margin:0 0 0.5rem;">La pieza dañada, el repuesto nuevo… Se mandan junto con el presupuesto por WhatsApp.</p>
      ${fotos.length || nube.length ? `<div class="prog-fotos">${fotos.map((src, i) => `<div class="prog-foto"><img src="${esc(src)}" alt="Foto ${i + 1} del presupuesto" data-ver-foto>
        <button type="button" class="btn ghost small danger" data-quitar-foto-presu="${i}" aria-label="Quitar la foto ${i + 1}" style="width:100%; border-radius:0;">Quitar</button></div>`).join("")}${nube.map((path, i) => `<div class="prog-foto"><img data-foto-ruta="${esc(path)}" alt="Foto ${fotos.length + i + 1} del presupuesto" data-ver-foto>
        ${estaSubiendo(path) ? `<span class="prog-foto-estado">Subiendo…</span>` : esAdmin() ? `<button type="button" class="btn ghost small danger" data-quitar-foto-nube="${esc(path)}" aria-label="Quitar la foto ${fotos.length + i + 1}" style="width:100%; border-radius:0;">Quitar</button>` : ""}</div>`).join("")}</div>` : ""}
      <label class="btn" for="inputFotosPresupuesto" style="cursor:pointer;">📷 Fotos para el presupuesto</label>
      <input type="file" id="inputFotosPresupuesto" accept="image/*" multiple style="display:none;">
    </div>`;
}
function conectarFotosPresupuesto(o) {
  const input = document.getElementById("inputFotosPresupuesto");
  if (!input) return;
  input.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    await agregarFotosTaller(o.id, files, "presupuesto");
    e.target.value = "";
    toast(files.length === 1 ? "Foto agregada al presupuesto" : `${files.length} fotos agregadas al presupuesto`);
    await repintarFotosOrden();
  });
  document.querySelectorAll("#presupuestoFotos img[data-foto-ruta]").forEach((img) => urlDeFoto(img.dataset.fotoRuta).then((u) => { if (u) img.src = u; }));
  document.querySelectorAll("#presupuestoFotos [data-quitar-foto-nube]").forEach((b) => b.addEventListener("click", () => quitarFotoNube(o, "presupuesto", b.dataset.quitarFotoNube)));
  document.querySelectorAll("#presupuestoFotos [data-quitar-foto-presu]").forEach((btn) => btn.addEventListener("click", async () => {
    if (!(await showConfirm("La foto se quita del presupuesto.", { titulo: "¿Quitar la foto?", textoOk: "Quitar" }))) return;
    const i = Number(btn.dataset.quitarFotoPresu);
    await updateOrder(o.id, (x) => { (x.fotosPresupuesto || []).splice(i, 1); });
    openOrder(o.id);
  }));
}

/* ---- autocompletado genérico: buscar cliente por nombre o placa ---- */
function wireAutocompleteCliente(inputEl, listEl, onPick) {
  let items = [];
  async function search(q) {
    if (!q) { listEl.classList.remove("open"); listEl.innerHTML = ""; return; }
    const [clientes, motos] = await Promise.all([DB.getAll("clientes"), DB.getAll("motos")]);
    const ql = q.toLowerCase();
    items = clientes
      .map(c => ({ cliente: c, moto: motos.find(m => m.clienteId === c.id) }))
      .filter(({ cliente, moto }) => cliente.nombre.toLowerCase().includes(ql) || (moto?.placa || "").toLowerCase().includes(ql))
      .slice(0, 8);
    listEl.innerHTML = items.length
      ? items.map((it, i) => `
        <div class="autocomplete-item" data-i="${i}">
          <b>${esc(it.cliente.nombre)}</b>
          <span class="sub">${it.moto ? esc(it.moto.placa || "sin placa") + " · " + esc(`${it.moto.marca} ${it.moto.modelo}`.trim()) : "sin moto registrada"}${it.cliente.telefono ? " · " + esc(it.cliente.telefono) : ""}</span>
        </div>`).join("")
      : `<div class="autocomplete-item empty">Sin coincidencias — se creará como cliente nuevo</div>`;
    listEl.classList.add("open");
    listEl.querySelectorAll(".autocomplete-item[data-i]").forEach(el => {
      el.addEventListener("mousedown", (e) => {
        e.preventDefault(); // evita que el blur del input cierre la lista antes del click
        const it = items[Number(el.dataset.i)];
        onPick(it.cliente, it.moto);
        listEl.classList.remove("open");
        inputEl.value = it.cliente.nombre;
      });
    });
  }
  inputEl.addEventListener("input", (e) => search(e.target.value.trim()));
  inputEl.addEventListener("focus", (e) => { if (e.target.value.trim()) search(e.target.value.trim()); });
  inputEl.addEventListener("blur", () => setTimeout(() => listEl.classList.remove("open"), 150));
}

/* ---- crear orden ---- */
let ordenClienteSel = null; // { clienteId, motoId|null } cuando se elige un cliente existente

function renderOrdenClienteChip() {
  const wrap = document.getElementById("ordenClienteChipWrap");
  wrap.innerHTML = ordenClienteSel
    ? `<span class="selected-chip">Cliente existente seleccionado <button type="button" id="btnQuitarOrdenClienteSel" title="Quitar selección" aria-label="Quitar cliente seleccionado">${icono("cerrar")}</button></span>`
    : "";
  document.getElementById("btnQuitarOrdenClienteSel")?.addEventListener("click", () => {
    ordenClienteSel = null;
    document.getElementById("ordenBuscarCliente").value = "";
    renderOrdenClienteChip();
  });
}

wireAutocompleteCliente(document.getElementById("ordenBuscarCliente"), document.getElementById("ordenBuscarClienteList"), (cliente, moto) => {
  ordenClienteSel = { clienteId: cliente.id, motoId: moto?.id || null };
  document.getElementById("ordenNombre").value = cliente.nombre;
  document.getElementById("ordenTelefono").value = cliente.telefono || "";
  document.getElementById("ordenPlaca").value = moto?.placa || "";
  document.getElementById("ordenMarca").value = moto?.marca || "";
  document.getElementById("ordenModelo").value = moto?.modelo || "";
  document.getElementById("ordenKm").value = moto?.km || 0;
  renderOrdenClienteChip();
});
document.getElementById("ordenBuscarCliente").addEventListener("input", () => { ordenClienteSel = null; renderOrdenClienteChip(); });

/* El cliente llegó a su cita: se le abre la orden de servicio con todo lo que
   ya sabíamos de la cita (cliente, su moto, el motivo y el mecánico con quien
   la apartó), y al crearla la cita se marca como atendida y sale del listado.
   La cita NO se borra: queda en el historial ligada a su orden, para poder
   saber después cuántas citas se cumplieron y cuáles no. */
let citaPendienteDeConvertir = null;

// "" = sin asignar. Los registros viejos con mecánico:"—" se tratan igual que
// "" en cualquier cálculo/agrupación (ver origenTrabajoDe y calcularProduccion).
/* ── identidad del mecánico ────────────────────────────────────────────────
   Un registro puede identificar a quien lo atiende de dos maneras:

     mecanicoId  uuid del perfil — estable, sobrevive a un cambio de nombre
     mecanico    el nombre visible — lo único que hay en los registros viejos,
                 en los creados sin conexión y en los trabajadores sin cuenta

   Las dos conviven a propósito y ninguna sustituye a la otra: el id sirve para
   agrupar y para que mañana RLS pueda decir «esto es tuyo»; el nombre es lo
   que se enseña, y es lo que queda cuando no hay id. Todo el resto del código
   pasa por estas tres funciones para no repetir la regla en quince sitios. */

/** Clave con la que se agrupa a una persona. Prefiere el id; si no hay, el nombre. */
function identidadMecanico(registro) {
  const id = registro?.mecanicoId || null;
  const nombre = (registro?.mecanico && registro.mecanico !== "—") ? registro.mecanico : "";
  return { id, nombre, clave: id || nombre || "(sin asignar)" };
}

/** Lo que hay que guardar cuando alguien elige un mecánico en un <select>. */
function asignacionDesdeSelect(selectId) {
  // Quien no asigna, crea sin asignar. No se rellena un nombre por defecto:
  // un trabajo sin dueño debe verse como lo que es, para que el administrador
  // lo asigne. Inventar un nombre aquí sería atribuir trabajo a alguien.
  if (!puedeAsignarMecanico()) return { mecanico: "", mecanicoId: null };
  const sel = document.getElementById(selectId);
  const op = sel?.selectedOptions?.[0];
  return { mecanico: sel?.value || "", mecanicoId: op?.dataset?.perfilId || null };
}

/** La asignación del usuario que está trabajando ahora mismo. */
function asignacionDelUsuarioActual() {
  return { mecanico: currentUser?.nombre || "", mecanicoId: currentUser?.perfilId || null };
}

/* SYNC-6: mecánicos reales (perfiles.rol=mecanico), no la lista TEAM local, cuando hay sesión de nube.
   null = sin nube (o no se pudo leer perfiles): se usa TEAM, exactamente como siempre — nunca se deja el
   selector vacío por un error de red pasajero. Array (posiblemente vacío): perfiles de verdad. */
async function mecanicosRealesDisponibles() {
  if (!(currentUser?.origen === "supabase") || !window.SupabaseCliente?.estado().activo) return null;
  try {
    const r = await SupabaseCliente.tabla("perfiles").leer("rol=eq.mecanico&select=id,nombre,activo&order=nombre.asc");
    return r.ok && Array.isArray(r.datos) ? r.datos : null;
  } catch (e) { return null; }
}

/* El <option> sigue valiendo el NOMBRE: los huecos de horario, el aviso de
   choque y "Mover" comparan por nombre y seguirían funcionando igual. El uuid
   viaja aparte en data-perfil-id.
   SYNC-6: con sesión de nube, las opciones vienen de `perfiles` (rol=mecanico,
   activo=true) — nunca por coincidencia de nombre, nunca un perfil inactivo
   como opción nueva. Sin nube, sigue la lista TEAM local de siempre. */
async function poblarSelectMecanico(selectId, seleccionado, seleccionadoId) {
  const sel = document.getElementById(selectId);
  if (sel && !puedeAsignarMecanico()) {
    // el <label> que lo acompaña se va con él; si no, queda un rótulo huérfano
    sel.style.display = "none";
    if (sel.previousElementSibling?.tagName === "LABEL") sel.previousElementSibling.style.display = "none";
    sel.innerHTML = '<option value="">Sin asignar</option>';
    sel.value = "";
    return;
  }
  const reales = await mecanicosRealesDisponibles();
  if (!reales) {
    sel.innerHTML = '<option value="">Sin asignar</option>' + TEAM.map(t =>
      `<option value="${esc(t.nombre)}"${t.perfilId ? ` data-perfil-id="${esc(t.perfilId)}"` : ""}>${esc(t.nombre)}</option>`).join("");
  } else {
    const activos = reales.filter(p => p.activo);
    let html = '<option value="">Sin asignar</option>' + activos.map(p =>
      `<option value="${esc(p.nombre)}" data-perfil-id="${esc(p.id)}">${esc(p.nombre)}</option>`).join("");
    // Ya estaba asignada a alguien que ahora es inactivo: se conserva a la vista (marcado), no se borra
    // la asignación por sí sola — pero no aparece como opción nueva para nadie más que la busque.
    if (seleccionadoId && !activos.some(p => p.id === seleccionadoId)) {
      const inactivo = reales.find(p => p.id === seleccionadoId);
      const nombreMostrado = inactivo ? inactivo.nombre : (seleccionado || "Mecánico");
      html += `<option value="${esc(nombreMostrado)}" data-perfil-id="${esc(seleccionadoId)}">${esc(nombreMostrado)} (inactivo)</option>`;
    }
    sel.innerHTML = html;
  }
  if (seleccionadoId) {
    const porId = [...sel.options].find(o => o.dataset.perfilId === seleccionadoId);
    if (porId) { sel.value = porId.value; return; }
  }
  sel.value = seleccionado && [...sel.options].some(o => o.value === seleccionado) ? seleccionado : "";
}

async function abrirOrdenDesdeCita(citaId) {
  const cita = await DB.get("citas", citaId);
  if (!cita) return;
  citaPendienteDeConvertir = cita;

  ordenClienteSel = null;
  ["ordenNombre", "ordenTelefono", "ordenPlaca", "ordenMarca", "ordenModelo", "ordenKm", "ordenFalla"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("ordenFoto").value = "";
  document.getElementById("ordenBuscarCliente").value = "";

  if (cita.clienteId) {
    const cliente = await DB.get("clientes", cita.clienteId);
    const motos = await DB.getAll("motos");
    const moto = motos.find(m => m.clienteId === cita.clienteId) || null;
    if (cliente) {
      ordenClienteSel = { clienteId: cliente.id, motoId: moto?.id || null };
      document.getElementById("ordenBuscarCliente").value = cliente.nombre;
      document.getElementById("ordenNombre").value = cliente.nombre;
      document.getElementById("ordenTelefono").value = cliente.telefono || "";
      document.getElementById("ordenPlaca").value = moto?.placa || "";
      document.getElementById("ordenMarca").value = moto?.marca || "";
      document.getElementById("ordenModelo").value = moto?.modelo || "";
      document.getElementById("ordenKm").value = moto?.km || 0;
    }
  } else {
    // cita de alguien que todavía no estaba registrado (típico de la web)
    document.getElementById("ordenNombre").value = cita.nombreTmp || "";
    document.getElementById("ordenTelefono").value = cita.telefonoTmp || "";
  }
  document.getElementById("ordenFalla").value = cita.motivo || "";
  renderOrdenClienteChip();
  await poblarSelectMecanico("ordenMecanico", cita.mecanico, cita.mecanicoId);
  document.getElementById("ordenOrigenTrabajo").value = "taller";

  document.getElementById("ordenDesdeCitaAviso").style.display = "block";
  document.getElementById("ordenDesdeCitaTexto").textContent =
    `Viene de la cita del ${FechaNegocio.dia(cita.fecha)} a las ${FechaNegocio.hora(citaWhenInfo(cita).dt)}${cita.mecanico ? ` con ${cita.mecanico}` : ""}.`;
  document.getElementById("modalOrden").classList.add("active");
}

document.getElementById("btnNuevaOrden").addEventListener("click", async () => {
  citaPendienteDeConvertir = null;
  document.getElementById("ordenDesdeCitaAviso").style.display = "none";
  ordenClienteSel = null;
  document.getElementById("ordenBuscarCliente").value = "";
  renderOrdenClienteChip();
  ["ordenNombre", "ordenTelefono", "ordenPlaca", "ordenMarca", "ordenModelo", "ordenKm", "ordenFalla"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("ordenFoto").value = "";
  await poblarSelectMecanico("ordenMecanico", currentUser?.nombre, currentUser?.perfilId);
  document.getElementById("ordenOrigenTrabajo").value = "taller";
  document.getElementById("modalOrden").classList.add("active");
});
document.getElementById("btnCancelarOrden").addEventListener("click", () => {
  citaPendienteDeConvertir = null;
  document.getElementById("modalOrden").classList.remove("active");
});

alHacerClicUnaVez(document.getElementById("btnCrearOrden"), async () => {
  if (!exigeGestion("Las órdenes las abre el administrador o el cajero")) return;
  let clienteId, motoId;

  if (ordenClienteSel?.clienteId) {
    clienteId = ordenClienteSel.clienteId;
    motoId = ordenClienteSel.motoId;
    const datosMoto = {
      marca: document.getElementById("ordenMarca").value.trim() || "—",
      modelo: document.getElementById("ordenModelo").value.trim() || "",
      placa: document.getElementById("ordenPlaca").value.trim(),
      km: leerKm("ordenKm"),
    };
    if (motoId) {
      // el cliente ya existía: aprovechamos para actualizar su km/datos con lo que se acaba de escribir
      const moto = await DB.get("motos", motoId);
      await DB.save("motos", { ...moto, ...datosMoto });
      markDirty();
    } else {
      motoId = await DB.save("motos", { clienteId, ...datosMoto });
      markDirty();
    }
  } else {
    const nombre = document.getElementById("ordenNombre").value.trim();
    const telefono = document.getElementById("ordenTelefono").value.trim();
    if (!nombre) { toast("Falta el nombre del cliente", "off"); return; }
    if (!(await checkDuplicateBeforeCreate(nombre, telefono))) return;
    clienteId = await DB.save("clientes", { nombre, telefono });
    markDirty();
    motoId = await DB.save("motos", {
      clienteId,
      marca: document.getElementById("ordenMarca").value.trim() || "—",
      modelo: document.getElementById("ordenModelo").value.trim() || "",
      placa: document.getElementById("ordenPlaca").value.trim(),
      km: leerKm("ordenKm"),
    });
    markDirty();
  }

  const fotoFile = document.getElementById("ordenFoto").files[0];
  const fotoNube = !!fotoFile && fotosTallerNube();   // 3.17.1: con nube, la foto entra a la cola cuando la orden ya tiene identidad
  const fotos = fotoFile && !fotoNube ? [await fotoLocal(fotoFile)] : [];

  const cita = citaPendienteDeConvertir;
  const id = await DB.save("ordenes", {
    clienteId, motoId, estado: "recibido",
    falla: document.getElementById("ordenFalla").value.trim(),
    items: [], fotos, aprobacion: null,
    diagnostico: null, reparacionNotas: "", calidadChecklist: null,
    // "" = sin asignar. El select ya viene precargado con el mecánico de la
    // cita (si aplica) o el usuario actual — esto solo lee lo que haya quedado.
    ...asignacionDesdeSelect("ordenMecanico"),
    origenTrabajo: document.getElementById("ordenOrigenTrabajo").value === "negocio" ? "negocio" : "taller",
    citaId: cita?.id || null,
    citaFechaISO: cita ? `${cita.fecha}T${cita.hora}` : null,
    creadoEn: Date.now(),
  });
  markDirty();
  if (fotoNube) await agregarFotosTaller(id, [fotoFile], "avance").catch((e) => toast("La orden se guardó, pero la foto no: " + (e?.message || e), "off"));

  if (cita) {
    await DB.save("citas", { ...cita, estado: "atendida", ordenId: id, cerradaEn: Date.now() });
    markDirty();
    citaPendienteDeConvertir = null;
    await renderCitasList();
  }

  document.getElementById("modalOrden").classList.remove("active");
  toast(cita ? `Orden #${id} creada desde la cita` : "Orden creada");
  await renderOrdersList();
  renderDashboard();
  openOrder(id);
});

document.getElementById("btnVolverOrdenes").addEventListener("click", async () => {
  await renderOrdersList();
  showView("ordenes");
});

/* ---- avanzar / retroceder etapa ---- */
/* Finalizar una orden mueve dinero, así que va con dos candados:

   1. alHacerClicUnaVez bloquea el botón mientras corre. Sin él, tres toques
      seguidos —un dedo que rebota en pantalla táctil— finalizaban la orden tres
      veces y metían TRES ingresos en caja por el mismo trabajo.
   2. la comprobación de o.finalizada frena también el camino que el botón no
      cubre: recargar la página y volver a tocar, o abrir la orden en otra
      pestaña. El estado guardado manda, no el estado de la pantalla.

   Y el orden importa: primero se crea el registro financiero y SOLO si sale
   bien se marca la orden como finalizada. Antes era al revés, así que si la
   creación del crédito fallaba la orden quedaba cerrada, el cliente debiendo, y
   ni un solo registro de esa deuda en el sistema. */
alHacerClicUnaVez(document.getElementById("btnAvanzar"), async () => {
  let o = await DB.get("ordenes", currentOrderId);
  const idx = STAGES.findIndex(s => s.key === o.estado);
  /* El mecánico va por su propio carril: un paso, el que le toca, y jamás
     hasta "entregado". Sale antes de llegar al bloque de cobro. */
  if (esMecanicoCuenta()) {
    const paso = AVANCE_MECANICO[o.estado];
    if (!paso?.siguiente) { bloquear("Entregar y cobrar es del administrador"); return; }
    await updateOrder(o.id, ord => { ord.estado = paso.siguiente; });
    toast(`Etapa: ${etiquetaEtapa(paso.siguiente)}`);
    openOrder(o.id);
    return;
  }
  if (idx >= STAGES.length - 1) {
    if (o.finalizada) {
      toast("Esta orden ya estaba finalizada — no se vuelve a cobrar", "off");
      openOrder(o.id);
      return;
    }
    /* 3.17.1 (pedido 12): el abono que se ve en pantalla es el que se cobra, aunque su «change» todavía no haya terminado de guardarse;
       y nada se cobra sin leer antes el monto. «Contado» es lo que sale elegido: jamás se registra por omisión. */
    const campoAbono = document.getElementById("entregaAbono");
    if (campoAbono && o.tipoCobro === "credito") {
      const abonoEscrito = Number(campoAbono.value) || 0;
      if (abonoEscrito < 0) { toast("El abono no puede ser negativo", "off"); return; }
      if (abonoEscrito !== (Number(o.abonoInicial) || 0)) o = await updateOrder(o.id, x => { x.abonoInicial = abonoEscrito; });
      const tope = (o.items || []).reduce((s, it) => s + it.cantidad * it.precio, 0);
      if (abonoEscrito > tope + 0.01) { toast(`El abono no puede ser mayor al total (${money(tope)})`, "off"); return; }
    }
    const t = textoFinalizar(o);
    if (!(await showConfirm(t.aviso, { titulo: "Registrar el cobro de la orden #" + o.id, textoOk: "Sí, registrar", textoCancelar: "Volver" }))) return;

    const total = (o.items || []).reduce((s, it) => s + it.cantidad * it.precio, 0);
    // costo sellado al agregar cada repuesto; el inventario solo se consulta
    // para los renglones viejos que todavía no lo traen (anteriores a la v6)
    let costo = 0;
    const inv = await DB.getAll("inventario");
    (o.items || []).forEach(it => {
      if (!it.origenInventarioId) return;
      costo += costoDelItem(it, inv) * it.cantidad;
    });
    const margen = total > 0 ? ((total - costo) / total) * 100 : null;

    let creditoIdCreado = null;
    let mensaje = "Trabajo finalizado y guardado como registro";

    try {
      if (finanzasNube()) {
        // SYNC-7B: UNA operación transaccional — caja o crédito(+entrada) y cierre de la orden, todo o nada
        const f = await finalizarOrdenNube(o, total);
        creditoIdCreado = f.creditoId;
        mensaje = f.estado === "pendiente"
          ? "Cobro guardado sin conexión: la orden se cierra en la nube al volver la red"
          : `Trabajo finalizado · total ${money(f.total)}${f.creditoUid ? " al crédito" : ""}`;
      } else if (total > 0 && o.tipoCobro === "credito") {
        // al crédito NO entra dinero a caja todavía: se crea la factura pendiente
        // y, si dejó algo de entrada, ese abono sí se registra como ingreso.
        const cliente = await DB.get("clientes", o.clienteId);
        const abono = Math.min(Number(o.abonoInicial) || 0, total);
        const { id: credId, credito } = await cobrarAlCredito({
          clienteId: o.clienteId,
          clienteNombre: cliente?.nombre || "Cliente",
          clienteTelefono: cliente?.telefono || "",
          // inventarioId en null a propósito: el repuesto ya salió del stock
          // cuando se agregó a la orden, volver a descontarlo lo restaría dos veces
          items: (o.items || []).map(it => ({ inventarioId: null, nombre: it.nombre, cantidad: it.cantidad, precio: it.precio, costoUnitario: it.costoUnitario })),
          abono, abonoMetodo: o.abonoMetodo || "efectivo",
          nota: `Orden de taller #${o.id}`, origen: "orden", ordenId: o.id,
        });
        creditoIdCreado = credId;
        mensaje = abono > 0
          ? `Crédito #${credId} creado — abonó ${money(abono)}, queda debiendo ${money(credito.saldo)}`
          : `Crédito #${credId} creado — queda debiendo ${money(credito.saldo)}`;
      } else if (total > 0) {
        await registrarIngresoTaller(o, total, o.metodoPago || "efectivo");
      }
    } catch (err) {
      // el registro financiero falló: la orden NO se cierra, para poder reintentar
      toast("No se finalizó: no se pudo registrar el cobro (" + err.message + "). La orden sigue abierta.", "off");
      openOrder(o.id);
      return;
    }

    const ord = await updateOrder(o.id, x => {
      x.finalizada = true;
      x.finalizadoEn = Date.now();
      x.margen = margen;
      if (creditoIdCreado) x.creditoId = creditoIdCreado;
      else delete x.creditoId;   // 3.17.0: una orden reabierta y cobrada de contado no conserva el crédito anulado
    });
    registrarAuditoria("finalizar", "ordenes", ord.id, `${money(total)} · ${o.tipoCobro === "credito" ? `crédito #${creditoIdCreado}` : "contado"}`);
    encolarSync("ordenes", ord.id, "finalizar", null);

    toast(mensaje);
    renderOrdersList();
    renderDashboard();
    openOrder(ord.id);
    return;
  }
  await updateOrder(o.id, ord => setStage(ord, STAGES[idx + 1].key));
  toast(`Etapa: ${STAGES[idx + 1].label}`);
  openOrder(o.id);
});
document.getElementById("btnRetroceder").addEventListener("click", async () => {
  if (esMecanicoCuenta()) { bloquear("Un mecánico no retrocede etapas"); return; }
  const o = await DB.get("ordenes", currentOrderId);
  const idx = STAGES.findIndex(s => s.key === o.estado);
  if (idx <= 0) return;
  await updateOrder(o.id, ord => { ord.estado = STAGES[idx - 1].key; });
  openOrder(o.id);
});

/* ---- km ---- */
document.getElementById("inputKm").addEventListener("change", async (e) => {
  const o = await DB.get("ordenes", currentOrderId);
  const valor = leerKm("inputKm");
  if (!valor) return;
  e.target.value = valor;
  /* El mecánico anota el kilometraje EN SU ORDEN (km_salida), no en la ficha
     de la moto. La ficha del cliente es administrativa y desde 4D el servidor
     ya le niega escribir en motos; si siguiéramos guardando ahí, el campo se
     rompería en cuanto sincronice. Administración conserva su comportamiento
     de siempre sobre motos.km. */
  if (esMecanicoCuenta()) {
    await updateOrder(o.id, ord => { ord.kmSalida = valor; });
    toast("Kilometraje anotado en la orden");
    return;
  }
  const moto = await DB.get("motos", o.motoId);
  moto.km = valor || moto.km;
  await DB.save("motos", moto);
  markDirty();
  toast("Kilometraje actualizado");
});

/* ---- fotos ----
   SYNC-6: en Mi Trabajo las fotos NUNCA viajan en base64 — se comprimen (máx. ~1600px, JPEG) y se suben a
   Storage; el PUT mismo es el chequeo de "¿sigue siendo mía esta orden?" (taller_sube_media, SYNC-2). Sin
   conexión se quedan en bd.blobs (encolar()) como Blob, nunca como texto, y se reintentan solas al volver la
   red (flushFotosPendientes, más arriba) o la próxima vez que se abra esta pantalla. El Taller (3.17.1) usa la misma
   cola: ver «FOTOS DEL TALLER EN LA NUBE». */
document.getElementById("inputFotos").addEventListener("change", async (e) => {
  const files = Array.from(e.target.files || []);
  if (!files.length) return;
  if (esMecanicoCuenta()) {
    const o = await DB.get("ordenes", currentOrderId);
    if (!esTrabajoPropio(o)) { e.target.value = ""; bloquear("Ese trabajo no está asignado a ti"); return; }
    if (o?.estado === "entregado") { e.target.value = ""; bloquear("Este trabajo ya fue entregado"); return; }
    e.target.value = "";
    if (!window.SyncFotos) { toast("No se pudo procesar la foto en este dispositivo", "off"); return; }
    toast(files.length === 1 ? "Subiendo foto…" : `Subiendo ${files.length} fotos…`);
    for (const file of files) {
      try {
        const { blob } = await SyncFotos.comprimir(file);
        await SyncFotos.encolar(syncBd, { ordenUid: o.uid, blob });
      } catch (err) { toast("No se pudo procesar una foto: " + (err?.message || err), "off"); }
    }
    await flushFotosPendientes();
    openOrder(currentOrderId);
    return;
  }
  const ordenId = currentOrderId;
  try { await agregarFotosTaller(ordenId, files, "avance"); } catch (err) { toast("No se pudo guardar la foto: " + (err?.message || err), "off"); }
  e.target.value = "";
  await repintarFotosOrden();
});

/* ==== 3.15 · Bloque 2 · renglones de presupuesto (cotización y orden): tipo, precio y secciones ====
   · Tipos: mano_obra (taller) · repuesto_inventario (producto real del negocio: su precio de lista entra solo y se puede cambiar
     SOLO para esta operación, sin PIN y sin tocar el precio maestro) · repuesto_manual (comprado fuera / no está en el inventario).
   · Un renglón viejo sin tipo se respeta como «sin clasificar»: jamás se adivina por el nombre; solo el vínculo real con un
     producto lo cuenta como repuesto del negocio.
   · El precio es obligatorio: un campo vacío NO es L 0.00; un repuesto del negocio a L 0.00 pide confirmación. */
const TIPOS_RENGLON = { mano_obra: "Mano de obra", repuesto_inventario: "Repuesto del negocio", repuesto_manual: "Repuesto manual" };
const SECCIONES_RENGLON = [
  { tipo: "mano_obra", titulo: "Taller · mano de obra" },
  { tipo: "repuesto_inventario", titulo: "Repuestos del negocio" },
  { tipo: "repuesto_manual", titulo: "Repuestos manuales (fuera del inventario)" },
  { tipo: null, titulo: "Sin clasificar (anteriores a 3.15)" },
];
function tipoRenglon(it) {
  if (it.tipo && TIPOS_RENGLON[it.tipo]) return it.tipo;
  return (it.inventarioId != null || it.origenInventarioId != null || it.inventarioUid) ? "repuesto_inventario" : null;
}
function seccionesRenglones(items) {
  return SECCIONES_RENGLON.map(sec => {
    const filas = (items || []).map((it, i) => ({ it, i })).filter(f => tipoRenglon(f.it) === sec.tipo);
    return { ...sec, filas, subtotal: filas.reduce((s, f) => s + f.it.cantidad * f.it.precio, 0) };
  }).filter(sec => sec.filas.length);
}
/* Filas de tabla agrupadas por sección: la cabecera de cada sección lleva su subtotal en la columna colSub. */
function filasTablaRenglones(items, fila, { cols = 4, colSub = 3 } = {}) {
  return seccionesRenglones(items).map(sec =>
    `<tr class="renglon-seccion" data-seccion="${sec.tipo || "sin_clasificar"}"><td colspan="${colSub}">${esc(sec.titulo)}</td><td class="num">${money(sec.subtotal)}</td>${"<td></td>".repeat(Math.max(0, cols - colSub - 1))}</tr>`
    + sec.filas.map(fila).join("")).join("");
}

/* Editor de un renglón (el mismo para la cotización y la orden). p = prefijo de los ids del modal ("cotItem" | "item"). */
function crearEditorRenglon(p, cfg) {
  const $ = (s) => document.getElementById(p + s);
  const modal = document.getElementById(cfg.modal);
  let catalogo = [], editando = null, contexto = null;
  const producto = () => catalogo.find(r => String(r.id) === $("InvSelect").value) || null;
  const esInv = () => $("Tipo").value === "repuesto_inventario";

  function pintarInfo() {
    const c = Number($("Cantidad").value), pr = $("Precio").value.trim();
    $("Subtotal").textContent = c > 0 && pr !== "" && Number(pr) >= 0 ? money(c * Number(pr)) : "—";
    const r = esInv() ? producto() : null;
    if (!esInv()) { $("PrecioNota").textContent = ""; return; }
    if (!r) { $("InvInfo").textContent = catalogo.length ? "Elige un producto de la lista." : "No hay productos en el inventario."; $("PrecioNota").textContent = ""; return; }
    $("InvInfo").textContent = `Precio de lista ${money(r.precioVenta || 0)} · ${r.cantidad} en stock`
      + (c > r.cantidad ? ` · no alcanza para ${c}: así no se podrá aprobar` : "") + `. ${cfg.hintInv}`;
    $("PrecioNota").textContent = pr !== "" && Number(pr) !== Number(r.precioVenta || 0)
      ? `Precio especial solo para esta operación (lista ${money(r.precioVenta || 0)}). El precio del inventario no cambia.`
      : "Precio de lista del inventario: puedes cambiarlo solo para esta operación.";
  }
  function pintarLista() {
    const q = $("Buscar").value.trim().toLowerCase(), actual = $("InvSelect").value;
    const lista = q ? catalogo.filter(r => r.nombre.toLowerCase().includes(q)) : catalogo;
    $("InvSelect").innerHTML = lista.length
      ? lista.slice(0, 300).map(r => `<option value="${r.id}">${esc(r.nombre)} — ${money(r.precioVenta || 0)} (${r.cantidad} en stock)</option>`).join("")
      : `<option value="" disabled>${catalogo.length ? "Ningún producto coincide" : "No hay productos en el inventario"}</option>`;
    if (actual && lista.some(r => String(r.id) === actual)) $("InvSelect").value = actual;
  }
  function alElegir() {
    const r = producto();
    if (!r) return;
    // precio automático desde el inventario; si se está editando un renglón del MISMO producto se conserva su precio (histórico)
    if (!(editando && String(editando.inventarioId) === String(r.id))) $("Precio").value = String(r.precioVenta || 0);
    pintarInfo();
  }
  function aplicarTipo() {
    const t = $("Tipo").value;
    $("ManualBox").style.display = esInv() ? "none" : "block";
    $("InvBox").style.display = esInv() ? "block" : "none";
    $("NombreLabel").textContent = t === "mano_obra" ? "Trabajo del taller" : t === "repuesto_manual" ? "Repuesto (no está en el inventario)" : "Descripción";
    $("Nombre").placeholder = t === "mano_obra" ? "Ej. Mano de obra de frenos" : "Ej. Pastillas delanteras compradas fuera";
    if (esInv() && producto() && $("Precio").value === "") alElegir();
    pintarInfo();
  }
  $("Tipo").addEventListener("change", aplicarTipo);
  $("Buscar").addEventListener("input", () => {
    pintarLista();
    const sel = $("InvSelect");
    if (!producto() && sel.options.length === 1 && sel.options[0].value) { sel.selectedIndex = 0; alElegir(); }
  });
  $("InvSelect").addEventListener("change", alElegir);
  $("Cantidad").addEventListener("input", pintarInfo);
  $("Precio").addEventListener("input", pintarInfo);
  const cerrar = () => { modal.classList.remove("active"); editando = null; contexto = null; };
  document.getElementById(cfg.cancelar).addEventListener("click", cerrar);

  async function abrir(renglon, ctx) {
    catalogo = (await DB.getAll("inventario")).filter(r => !r.deleted).sort((a, b) => a.nombre.localeCompare(b.nombre));
    editando = renglon ? { ...renglon } : null;
    contexto = ctx || renglon || null;
    const sel = $("Tipo");
    sel.querySelector('option[value=""]')?.remove();
    let tipo = renglon ? tipoRenglon(renglon) : (catalogo.length ? "repuesto_inventario" : "mano_obra");
    if (renglon && tipo === null) { sel.insertAdjacentHTML("beforeend", `<option value="">Sin clasificar (anterior a 3.15)</option>`); tipo = ""; }
    // un producto que ya no está en el inventario local se muestra igual para poder editar cantidad/precio del renglón
    if (renglon?.inventarioId != null && !catalogo.some(r => String(r.id) === String(renglon.inventarioId))) {
      catalogo.unshift({ id: renglon.inventarioId, nombre: renglon.nombre, precioVenta: renglon.precio, cantidad: 0 });
    }
    sel.value = tipo;
    $("Buscar").value = "";
    pintarLista();
    $("InvSelect").value = renglon?.inventarioId != null ? String(renglon.inventarioId) : "";
    $("Nombre").value = renglon && tipo !== "repuesto_inventario" ? renglon.nombre : "";
    $("Cantidad").value = renglon ? String(renglon.cantidad) : "1";
    $("Precio").value = renglon ? String(renglon.precio) : "";
    $("Titulo").textContent = renglon ? cfg.tituloEditar : cfg.tituloNuevo;
    document.getElementById(cfg.guardar).textContent = renglon ? "Guardar cambios" : "Agregar";
    aplicarTipo();
    modal.classList.add("active");
    (esInv() ? $("Buscar") : $("Nombre")).focus?.();
  }

  /* Lee y valida el formulario. null = no seguir (ya se avisó). */
  async function leer() {
    const falla = (m) => { toast(m, "off"); return null; };
    const tipo = $("Tipo").value || null;
    const cantidad = Number($("Cantidad").value);
    if (!(cantidad > 0)) return falla("La cantidad debe ser mayor a cero");
    const precioTxt = $("Precio").value.trim();
    if (precioTxt === "") return falla("Escribe el precio: un precio vacío no es L 0.00");
    const precio = SyncFinanzas.r2(Number(precioTxt));
    if (!(precio >= 0)) return falla("El precio no puede ser negativo");
    let nombre, inventarioId = null;
    if (tipo === "repuesto_inventario") {
      const r = producto();
      if (!r) return falla("Elige el producto del inventario");
      inventarioId = r.id; nombre = r.nombre;
      if (precio === 0 && !(await showConfirm(`«${r.nombre}» quedaría a L 0.00 en esta operación. ¿Va sin costo para el cliente?`,
        { titulo: "Repuesto sin precio", textoOk: "Sí, va sin costo" }))) return null;
    } else {
      nombre = $("Nombre").value.trim();
      if (!nombre) return falla(tipo === "mano_obra" ? "Describe el trabajo del taller" : "Falta la descripción del renglón");
    }
    return { tipo, nombre, cantidad, precio, inventarioId };
  }
  alHacerClicUnaVez(document.getElementById(cfg.guardar), async () => {
    const r = await leer();
    if (!r) return;
    if (await cfg.alGuardar(r, editando, contexto) !== false) cerrar();
  });
  return { abrir, cerrar };
}

/* La orden: agregar / editar por las RPC del servidor (modo nube) o como siempre en modo local. */
const editorRenglonOrden = crearEditorRenglon("item", {
  modal: "modalItem", cancelar: "btnCancelarItem", guardar: "btnGuardarItem",
  tituloNuevo: "Agregar al presupuesto", tituloEditar: "Editar renglón del presupuesto",
  hintInv: "Sale del inventario solo cuando el presupuesto esté aprobado.",
  alGuardar: guardarRenglonOrden,
});
async function guardarRenglonOrden(r, editando, ctx) {
  const ordenId = ctx?.ordenId ?? currentOrderId;
  const ord = await DB.get("ordenes", ordenId);
  if (!ord) return false;
  const texto = `${r.nombre} x${r.cantidad} a ${money(r.precio)}`;
  if (finanzasNube()) {
    const rep = r.inventarioId != null ? await DB.get("inventario", r.inventarioId) : null;
    if (editando && editando.uid) {
      let res;
      try { res = await actualizarItemOrdenNube(ord, { uid: editando.uid }, r); }
      catch (err) { toast("No se guardó: " + mensajeStock(err.message), "off"); return false; }
      await updateOrder(ordenId, x => {
        const it = (x.items || []).find(i => i.uid === editando.uid);
        if (!it) return;
        const cambiaProducto = String(it.origenInventarioId ?? "") !== String(r.inventarioId ?? "");
        Object.assign(it, { tipo: r.tipo, nombre: r.nombre, cantidad: r.cantidad, precio: r.precio, origenInventarioId: r.inventarioId });
        if (cambiaProducto) it.costoUnitario = rep?.costoCompra || 0;
      });
      // solo si el servidor movió stock (presupuesto aprobado) hace falta bajar existencias y lo aplicado; pendiente → nada que bajar
      if (res.estado === "ok") { if (Number(res.resultado?.stock_movido) > 0) await bajarNube(["ordenes", "inventario"]); }
      else toast("Cambio guardado sin conexión: se enviará al volver la red", "off");
      registrarAuditoria("editar-item", "ordenes", ordenId, texto);
    } else if (editando) {
      // renglón viejo que nunca llegó a la nube: se corrige aquí y sube con su tipo antes de aprobar o cobrar
      await updateOrder(ordenId, x => { const it = (x.items || [])[editando.idx]; if (it && !it.uid) Object.assign(it, { tipo: r.tipo, nombre: r.nombre, cantidad: r.cantidad, precio: r.precio, origenInventarioId: r.inventarioId }); });
    } else {
      let res;
      try { res = await agregarItemOrdenNube(ord, { ...r, costoUnitario: rep?.costoCompra || 0 }); }
      catch (err) {
        const msj = mensajeStock(err.message);
        toast("No se agregó: " + msj, "off", /depende de un registro/i.test(msj) ? abrirPorRevisar : null);
        return false;
      }
      await updateOrder(ordenId, x => { x.items = (x.items || []).concat([res.item]); });
      // solo si el servidor movió stock (presupuesto aprobado) hace falta bajar existencias y lo aplicado; pendiente → nada que bajar
      if (res.estado === "ok") { if (Number(res.resultado?.stock_movido) > 0) await bajarNube(["ordenes", "inventario"]); }
      else toast("Ítem guardado sin conexión: se enviará al volver la red", "off");
      registrarAuditoria("agregar-item", "ordenes", ordenId, texto);
    }
    openOrder(ordenId);
    return true;
  }

  // modo local (sin nube): como siempre, el repuesto sale del inventario al agregarlo; al editar se ajusta la diferencia
  const antes = editando ? (ord.items || [])[editando.idx] : null;
  const devolver = antes?.origenInventarioId != null ? { id: antes.origenInventarioId, cant: antes.cantidad } : null;
  const sacar = r.inventarioId != null ? { id: r.inventarioId, cant: r.cantidad } : null;
  const neto = new Map();
  if (devolver) neto.set(devolver.id, (neto.get(devolver.id) || 0) + devolver.cant);
  if (sacar) neto.set(sacar.id, (neto.get(sacar.id) || 0) - sacar.cant);
  for (const [id, delta] of neto) {
    const repu = await DB.get("inventario", id);
    if (!repu) { toast("El repuesto ya no existe en el inventario", "off"); return false; }
    if (repu.cantidad + delta < 0) { toast(`Solo quedan ${repu.cantidad} de «${repu.nombre}» en inventario`, "off"); return false; }
  }
  for (const [id, delta] of neto) {
    if (!delta) continue;
    const repu = await DB.get("inventario", id);
    repu.cantidad += delta;
    await DB.save("inventario", repu);
  }
  const repNuevo = r.inventarioId != null ? await DB.get("inventario", r.inventarioId) : null;
  const o = await updateOrder(ordenId, x => {
    const nuevo = { tipo: r.tipo, nombre: r.nombre, cantidad: r.cantidad, precio: r.precio, origenInventarioId: r.inventarioId };
    if (antes) {
      const it = (x.items || [])[editando.idx];
      const cambia = String(it.origenInventarioId ?? "") !== String(r.inventarioId ?? "");
      Object.assign(it, nuevo, cambia ? { costoUnitario: repNuevo?.costoCompra || 0, costoEstimado: false } : {});
    } else {
      // el costo se sella ahora: el de hoy es el de esta orden
      x.items = (x.items || []).concat([{ ...nuevo, costoUnitario: repNuevo?.costoCompra || 0, costoEstimado: false }]);
    }
  });
  markDirty();
  registrarAuditoria(antes ? "editar-item" : "agregar-item", "ordenes", ordenId, texto);
  openOrder(o.id);
  return true;
}

/* 3.16 (cambio 3) · Tablas largas como tarjetas en el teléfono. Las tablas marcadas con data-etiquetas="auto" (Clientes,
   Inventario, Finanzas, Créditos) copian a cada celda el texto de su columna como data-label, cada vez que se repintan: el CSS
   de .tabla-tarjetas lo usa en pantallas angostas. data-principal es la columna que hace de título de la tarjeta. Así ninguna de
   las funciones que pintan esas filas tiene que cambiar. Las filas con colspan («Ver más», «Sin datos») se dejan como están. */
function etiquetarTabla(tabla) {
  const titulos = [...tabla.querySelectorAll("thead th")].map((th) => th.textContent.trim());
  const principal = Number(tabla.dataset.principal || 0);
  tabla.querySelectorAll("tbody tr").forEach((tr) => {
    if (tr.querySelector("td[colspan]")) return;
    [...tr.children].forEach((td, i) => {
      if (i === principal) td.classList.add("celda-principal");
      else if (titulos[i] && !td.dataset.label) td.dataset.label = titulos[i];
    });
  });
}
document.querySelectorAll('table[data-etiquetas="auto"]').forEach((tabla) => {
  const tbody = tabla.querySelector("tbody");
  if (!tbody) return;
  etiquetarTabla(tabla);
  new MutationObserver(() => etiquetarTabla(tabla)).observe(tbody, { childList: true });
});

/* ---- enviar progreso de la reparación por WhatsApp ----
   3.16 (cambio 1): un enlace wa.me solo lleva texto, así que las fotos se quedaban en el sistema. Si la orden tiene fotos que
   todavía no se le mandaron al cliente, se abre una ventana con ellas marcadas y se comparten con el menú del teléfono (que ya
   trae WhatsApp), igual que la factura. Solo se marcan como enviadas cuando el menú de compartir termina bien: si se cancela o el
   navegador no comparte archivos, el próximo avance las vuelve a ofrecer. Sin fotos nuevas, el texto sale como siempre. */
function textoProgreso(o, moto, cliente) {
  const motoDesc = `${moto.marca} ${moto.modelo}`.trim();
  const cuerpo = (PROGRESO_MENSAJES[o.estado] || (() => `tu ${motoDesc} avanzó de etapa.`))(motoDesc);
  return `Hola ${cliente.nombre}, ${cuerpo} — ENTIMOTORS`;
}
function llaveFotosAvance(o) { return o.uid || "local:" + o.id; }
function fotosDeLaOrden(o) {
  // las del Taller (base64 en el dispositivo; en Mi Trabajo, rutas) + la evidencia de los mecánicos (rutas de Storage)
  return [...(o.fotos || []), ...rutasDeFotos(o, "avance")];
}

document.getElementById("btnEnviarProgresoWA").addEventListener("click", () => {
  const { o, moto, cliente } = currentOrderCache;
  const texto = textoProgreso(o, moto, cliente);
  const fotos = fotosDeLaOrden(o);
  if (!FotosAvance.pendientes(fotos, FotosAvance.enviadasDe(llaveFotosAvance(o))).length) {
    navegarWA(abrirVentanaWA(), cliente.telefono, texto);   // abrirVentanaWA sincrónico: el toque sigue vigente
    return;
  }
  abrirProgresoFotos(o, cliente, texto, fotos);
});

let progresoFotos = null;   // { o, cliente, texto, fotos: [{ src, clave, enviada, archivo, error }] }

/* 3.16.1: la misma ventana sirve para el presupuesto (cambio 10) con `opciones` = { llave, titulo, tituloCompartir, archivo, alEnviar }. */
function abrirProgresoFotos(o, cliente, texto, fotos, opciones = {}) {
  const llave = opciones.llave || llaveFotosAvance(o);
  const enviadas = FotosAvance.enviadasDe(llave);
  const ctx = { o, cliente, texto, llave, alEnviar: opciones.alEnviar || null, tituloCompartir: opciones.tituloCompartir || `Avance de la orden #${o.id}`,
    archivo: opciones.archivo || `avance-orden-${o.id}`,
    fotos: fotos.map((src) => ({ src, clave: FotosAvance.claveFoto(src), enviada: false, archivo: null, error: false })) };
  ctx.fotos.forEach((f) => { f.enviada = enviadas.includes(f.clave); });
  progresoFotos = ctx;
  document.getElementById("progFotosTitulo").textContent = opciones.titulo || "Avance por WhatsApp";
  document.getElementById("progFotosTexto").textContent = texto;
  const lista = document.getElementById("progFotosLista");
  lista.innerHTML = ctx.fotos.map((f, i) => `
    <label class="prog-foto">
      <input type="checkbox" data-i="${i}" ${f.enviada ? "" : "checked"}>
      <img data-i="${i}" alt="Foto ${i + 1} de la orden" ${/^data:/i.test(f.src) ? `src="${esc(f.src)}"` : ""}>
      <span class="prog-foto-estado">${f.enviada ? "Ya enviada" : "Nueva"}</span>
    </label>`).join("");
  lista.querySelectorAll("input[type=checkbox]").forEach((c) => c.addEventListener("change", pintarEstadoProgresoFotos));
  document.getElementById("modalProgresoFotos").classList.add("active");
  pintarEstadoProgresoFotos();
  prepararArchivosProgreso(ctx);
}

/* Los archivos se arman ANTES de tocar «Enviar»: navigator.share solo funciona mientras el toque sigue vigente. */
async function prepararArchivosProgreso(ctx) {
  await Promise.all(ctx.fotos.map(async (f, i) => {
    try {
      let blob;
      if (/^data:/i.test(f.src)) blob = FotosMigrar.dataUrlABlob(f.src);
      else {
        const url = await urlDeFoto(f.src);
        if (!url) throw new Error("sin URL");
        blob = await (await fetch(url)).blob();
        const img = document.querySelector(`#progFotosLista img[data-i="${i}"]`);
        if (img && progresoFotos === ctx) img.src = URL.createObjectURL(blob);
      }
      const ext = (blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg");
      f.archivo = new File([blob], `${ctx.archivo}-${i + 1}.${ext}`, { type: blob.type || "image/jpeg" });
    } catch (e) { f.error = true; }
  }));
  if (progresoFotos === ctx) pintarEstadoProgresoFotos();
}

function fotosElegidas(ctx) {
  return [...document.querySelectorAll("#progFotosLista input[type=checkbox]")].filter((c) => c.checked).map((c) => ctx.fotos[Number(c.dataset.i)]);
}

function pintarEstadoProgresoFotos() {
  const ctx = progresoFotos;
  if (!ctx) return;
  const elegidas = fotosElegidas(ctx);
  const faltan = elegidas.filter((f) => !f.archivo && !f.error).length;
  const fallaron = elegidas.filter((f) => f.error).length;
  const btn = document.getElementById("btnProgFotosEnviar");
  btn.disabled = !elegidas.length || faltan > 0 || fallaron === elegidas.length;
  btn.textContent = elegidas.length ? `Enviar ${elegidas.length} foto${elegidas.length === 1 ? "" : "s"} por WhatsApp` : "Elige al menos una foto";
  document.getElementById("progFotosEstado").textContent = faltan ? "Preparando las fotos…"
    : fallaron ? `${fallaron} foto${fallaron === 1 ? "" : "s"} no se pudo cargar (sin conexión o sin permiso) y no se enviará.` : "";
}

function cerrarProgresoFotos() {
  document.querySelectorAll("#progFotosLista img").forEach((img) => { if (img.src.startsWith("blob:")) URL.revokeObjectURL(img.src); });
  progresoFotos = null;
  document.getElementById("modalProgresoFotos").classList.remove("active");
}

document.getElementById("btnProgFotosEnviar").addEventListener("click", () => {
  const ctx = progresoFotos;
  if (!ctx) return;
  const elegidas = fotosElegidas(ctx).filter((f) => f.archivo);
  const files = elegidas.map((f) => f.archivo);
  if (!files.length) return;
  // ni un solo await antes de share(): el navegador solo lo permite mientras el toque sigue vigente
  if (navigator.canShare?.({ files })) {
    navigator.clipboard?.writeText(ctx.texto).catch(() => {});   // en iPhone WhatsApp a veces descarta el texto: queda para pegarlo
    navigator.share({ files, text: ctx.texto, title: ctx.tituloCompartir })
      .then(() => {
        FotosAvance.guardar(ctx.llave, FotosAvance.marcar(FotosAvance.enviadasDe(ctx.llave), elegidas.map((f) => f.src)));
        cerrarProgresoFotos();
        if (ctx.alEnviar) ctx.alEnviar();
        toast(`Enviado · ${files.length} foto${files.length === 1 ? "" : "s"} (el texto también quedó copiado)`);
      })
      .catch((err) => {
        if (err?.name === "AbortError") return;   // canceló el menú: no se marca nada
        toast("No se pudo abrir el menú de compartir", "off");
      });
    return;
  }
  // PC u otro navegador que no comparte archivos: se descargan para adjuntarlas a mano y NO se marcan como enviadas
  files.forEach((archivo) => {
    const url = URL.createObjectURL(archivo), a = document.createElement("a");
    a.href = url; a.download = archivo.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  toast("Este navegador no comparte fotos: se descargaron para que las adjuntes", "off");
});

document.getElementById("btnProgFotosSoloTexto").addEventListener("click", () => {
  const ctx = progresoFotos;
  if (!ctx) return;
  if (!navegarWA(abrirVentanaWA(), ctx.cliente.telefono, ctx.texto)) return;
  cerrarProgresoFotos();
  if (ctx.alEnviar) ctx.alEnviar();
});
document.getElementById("btnProgFotosCerrar").addEventListener("click", cerrarProgresoFotos);

/* ---- factura de la orden: imprimirla o mandarla como archivo ----
   Llenar la plantilla es lo mismo en los dos casos, así que va aparte y
   devuelve además cómo se debe llamar el archivo y qué texto lo acompaña. */
function llenarFacturaOrden() {
  // sincrónico a propósito: usa lo que openOrder() ya dejó en currentOrderCache
  // en vez de volver a leer con await — así el clic sigue "fresco" para que el
  // navegador permita el diálogo de impresión (ver nota en currentOrderCache).
  const { o, moto, cliente } = currentOrderCache;
  const items = o.items || [];
  const total = items.reduce((s, it) => s + it.cantidad * it.precio, 0);
  const motoDesc = `${moto.marca} ${moto.modelo}`.trim();

  document.getElementById("facOrdenId").textContent = o.id;
  document.getElementById("facFecha").textContent = FechaNegocio.fecha(Date.now());
  document.getElementById("facCliente").textContent = cliente.nombre;
  document.getElementById("facTelefono").textContent = cliente.telefono || "—";
  document.getElementById("facMoto").textContent = `${motoDesc} · placa ${moto.placa || "s/p"} · ${moto.km || 0} km`;
  document.getElementById("facItems").innerHTML = items.length
    ? items.map(it => `<tr><td>${esc(it.nombre)}</td><td class="num">${it.cantidad}</td><td class="num">${money(it.precio)}</td><td class="num">${money(it.cantidad * it.precio)}</td></tr>`).join("")
    : `<tr><td colspan="4">Sin ítems</td></tr>`;
  document.getElementById("facTotal").textContent = money(total);

  return {
    idPlantilla: "facturaPrint",
    nombreBase: `Factura-orden-${o.id}-${nombreArchivoLimpio(cliente.nombre)}`,
    titulo: `Factura de la orden #${o.id}`,
    texto: `Hola ${cliente.nombre}, aquí está la factura del trabajo en tu ${motoDesc} — ENTIMOTORS. Total ${money(total)}.`,
  };
}

document.getElementById("btnImprimirFactura").addEventListener("click", () => {
  const ventana = abrirVentanaImpresion(); // sincrónico, antes que nada
  llenarFacturaOrden();
  imprimirPlantilla("facturaPrint", null, ventana);
});

document.getElementById("btnEnviarFacturaWA").addEventListener("click", () => {
  abrirCompartirDoc(llenarFacturaOrden());
});

/* ================= COTIZACIONES =================
   Una cotización es el precio que se le pasa al cliente ANTES de tocar la moto.
   No mueve inventario ni caja: solo cuando el cliente acepta se convierte en
   orden de servicio y ahí sí empieza a contar como trabajo real.

   Lo que de verdad hace útil una cotización es la VIGENCIA. Los repuestos suben
   de precio, así que un presupuesto sin fecha de caducidad es una promesa que el
   taller no puede sostener. La ley española (que es la referencia más clara que
   existe sobre esto) obliga a que un presupuesto de taller valga mínimo 12 días
   hábiles; la práctica común del oficio recomienda entre 15 y 30 días. Por eso
   el sistema ofrece 7 / 15 / 30 y deja 15 como valor por defecto: es el punto
   donde el cliente tiene tiempo de decidir y conseguir el dinero, sin que al
   taller le coma el margen una subida de precios.

   El estado "vencida" NO se guarda: se calcula comparando la fecha de hoy con la
   de vencimiento. Así una cotización se vence sola aunque nadie abra el sistema
   ese día, y renovarle la vigencia la revive sin tener que tocar nada más. */

const VALIDEZ_OPCIONES = [7, 15, 30];
const VALIDEZ_POR_DEFECTO = 15;
const DIAS_AVISO_VENCIMIENTO = 3; // a partir de aquí se marca "por vencer"

const COT_ESTADO_LABEL = {
  pendiente: "Pendiente",
  aceptada: "Aceptada",
  rechazada: "No aceptó",
  vencida: "Vencida",
};

function totalCotizacion(cot) {
  return (cot.items || []).reduce((s, it) => s + it.cantidad * it.precio, 0);
}

function fechaVencimiento(fechaISO, dias) {
  // vale todo el último día EMPRESARIAL (hasta las 23:59:59.999 de Honduras), no hasta la hora exacta
  const ultimo = FechaNegocio.sumarDias(FechaNegocio.diaDe(fechaISO), Number(dias || VALIDEZ_POR_DEFECTO));
  return new Date(FechaNegocio.finDia(ultimo)).toISOString();
}

/* Se comparan días de calendario, no horas: si no, una cotización hecha a las
   11 de la noche con 15 días de vigencia decía "16 días más" por culpa de la
   hora suelta que sobraba en la resta. */
function diasParaVencer(cot) {
  return FechaNegocio.diferenciaDias(FechaNegocio.hoy(), FechaNegocio.diaDe(cot.venceISO));
}

/* El estado que se muestra: los guardados mandan, salvo "pendiente", que se
   vuelve "vencida" solo por el paso del tiempo. */
function estadoCotizacion(cot) {
  if (cot.estado !== "pendiente") return cot.estado;
  return new Date(cot.venceISO).getTime() < Date.now() ? "vencida" : "pendiente";
}

function textoVigencia(cot) {
  const estado = estadoCotizacion(cot);
  const fecha = FechaNegocio.fecha(cot.venceISO);
  if (estado === "aceptada") return { clase: "", texto: "Aceptada — pasó a la orden de servicio", fecha: cot.ordenId ? `#${cot.ordenId}` : "" };
  if (estado === "rechazada") return { clase: "fuera", texto: "El cliente no la aceptó", fecha: "" };
  if (estado === "vencida") return { clase: "fuera", texto: "Venció el", fecha };
  const dias = diasParaVencer(cot);
  if (dias <= DIAS_AVISO_VENCIMIENTO) {
    const cuando = dias <= 0 ? "Vence hoy" : dias === 1 ? "Vence mañana" : `Vence en ${dias} días`;
    return { clase: "urge", texto: `${cuando},`, fecha };
  }
  return { clase: "", texto: `Este precio se respeta ${dias} días más, hasta el`, fecha };
}

let cotizacionesCache = {};   // id -> cotización, para no releer la BD en cada clic
let cotizacionesFiltro = "pendientes";
let cotizacionDetalleId = null;

async function renderCotizaciones() {
  const todas = await DB.getAll("cotizaciones");
  cotizacionesCache = Object.fromEntries(todas.map(c => [c.id, c]));

  const conEstado = todas.map(c => ({ ...c, _estado: estadoCotizacion(c) }));
  const pendientes = conEstado.filter(c => c._estado === "pendiente");
  const porVencer = pendientes.filter(c => diasParaVencer(c) <= DIAS_AVISO_VENCIMIENTO);
  const aceptadas = conEstado.filter(c => c._estado === "aceptada");
  const vencidas = conEstado.filter(c => c._estado === "vencida");

  const fijarFiltro = (f) => () => { cotizacionesFiltro = cotizacionesFiltro === f ? "todas" : f; renderCotizaciones(); };
  renderWidgetRow("cotizacionesWidgetRow", [
    { ic: "cotizacion", val: pendientes.length, lbl: "Pendientes", active: cotizacionesFiltro === "pendientes", onClick: fijarFiltro("pendientes") },
    { ic: "espera", val: porVencer.length, lbl: "Por vencer", active: cotizacionesFiltro === "porvencer", onClick: fijarFiltro("porvencer") },
    { ic: "check", val: aceptadas.length, lbl: "Aceptadas", active: cotizacionesFiltro === "aceptadas", onClick: fijarFiltro("aceptadas") },
    { ic: "lista", val: todas.length, lbl: "Todas", active: cotizacionesFiltro === "todas", onClick: () => { cotizacionesFiltro = "todas"; renderCotizaciones(); } },
  ]);

  // el badge del menú avisa de lo único que corre prisa: lo que está por vencer
  const badge = document.getElementById("cotizacionesBadge");
  badge.textContent = porVencer.length;
  badge.style.display = porVencer.length ? "inline-flex" : "none";

  const porFiltro = {
    pendientes, aceptadas,
    porvencer: porVencer,
    vencidas,
    todas: conEstado,
  };
  let lista = porFiltro[cotizacionesFiltro] || conEstado;
  lista = [...lista].sort((a, b) => b.id - a.id);

  const cont = document.getElementById("cotizacionesLista");
  if (!lista.length) {
    cont.innerHTML = todas.length
      ? `<div class="empty">Ninguna cotización coincide con este filtro.</div>`
      : `<div class="empty">Todavía no hay cotizaciones.<br><button class="btn primary small" id="btnEmptyNuevaCot" style="margin-top:0.8rem;">+ Crear la primera</button></div>`;
    document.getElementById("btnEmptyNuevaCot")?.addEventListener("click", () => document.getElementById("btnNuevaCotizacion").click());
    return;
  }

  cont.innerHTML = lista.map(c => {
    const vig = textoVigencia(c);
    const dias = diasParaVencer(c);
    const claseVence = c._estado === "vencida" || c._estado === "rechazada" ? "fuera"
      : (c._estado === "pendiente" && dias <= DIAS_AVISO_VENCIMIENTO ? "urge" : "");
    const pill = c._estado === "pendiente" && dias <= DIAS_AVISO_VENCIMIENTO ? "por-vencer" : c._estado;
    const etiqueta = c._estado === "pendiente" && dias <= DIAS_AVISO_VENCIMIENTO ? "Por vencer" : COT_ESTADO_LABEL[c._estado];
    return `
      <div class="cot-row" data-id="${c.id}">
        <span class="pill ${pill}">${etiqueta}</span>
        <div class="cot-info">
          <div class="cot-quien">${esc(c.clienteNombre || "Cliente")}</div>
          <div class="cot-meta">cotización #${c.id} · ${esc(c.motoDesc || "sin moto")}${c.ordenId ? ` · orden #${c.ordenId}` : ""}</div>
          <div class="cot-vence ${claseVence}">${esc(vig.texto)} ${esc(vig.fecha)}</div>
        </div>
        <span class="cot-monto">${money(totalCotizacion(c))}</span>
      </div>`;
  }).join("");

  cont.querySelectorAll(".cot-row").forEach(row => {
    row.addEventListener("click", () => abrirCotizacionDetalle(Number(row.dataset.id)));
  });
}

/* ---- crear / editar ---- */
let cotClienteSel = null;   // { clienteId, motoId|null } si se eligió uno existente
let cotItems = [];          // los renglones que se están editando
let cotEditandoId = null;   // null = nueva

function renderCotClienteChip() {
  const wrap = document.getElementById("cotClienteChipWrap");
  wrap.innerHTML = cotClienteSel
    ? `<span class="selected-chip">Cliente existente seleccionado <button type="button" id="btnQuitarCotClienteSel" title="Quitar selección" aria-label="Quitar cliente seleccionado">${icono("cerrar")}</button></span>`
    : "";
  document.getElementById("btnQuitarCotClienteSel")?.addEventListener("click", () => {
    cotClienteSel = null;
    document.getElementById("cotBuscarCliente").value = "";
    renderCotClienteChip();
  });
}

wireAutocompleteCliente(document.getElementById("cotBuscarCliente"), document.getElementById("cotBuscarClienteList"), (cliente, moto) => {
  cotClienteSel = { clienteId: cliente.id, motoId: moto?.id || null };
  document.getElementById("cotNombre").value = cliente.nombre;
  document.getElementById("cotTelefono").value = cliente.telefono || "";
  document.getElementById("cotMarca").value = moto?.marca || "";
  document.getElementById("cotModelo").value = moto?.modelo || "";
  document.getElementById("cotPlaca").value = moto?.placa || "";
  renderCotClienteChip();
});
document.getElementById("cotBuscarCliente").addEventListener("input", () => { cotClienteSel = null; renderCotClienteChip(); });

function renderCotItemsEdit() {
  const cont = document.getElementById("cotItemsEdit");
  // 3.15 (Bloque 2): agrupados por tipo; cada renglón se puede editar (tipo, producto, cantidad, precio) o quitar
  cont.innerHTML = cotItems.length
    ? seccionesRenglones(cotItems).map(sec => `
      <div class="renglon-seccion" data-seccion="${sec.tipo || "sin_clasificar"}"><span>${esc(sec.titulo)}</span><span>${money(sec.subtotal)}</span></div>
      ${sec.filas.map(({ it, i }) => `
      <div class="cot-item-fila">
        <span class="nom">${esc(it.nombre)}<small>${it.cantidad} × ${money(it.precio)}</small></span>
        <span class="sub">${money(it.cantidad * it.precio)}</span>
        <span class="acciones-renglon"><button type="button" data-editar="${i}" title="Editar" aria-label="Editar ${esc(it.nombre)}">✎<span class="solo-telefono"> Editar</span></button>
        <button type="button" data-quitar="${i}" title="Quitar" aria-label="Quitar ${esc(it.nombre)}">🗑<span class="solo-telefono"> Quitar</span></button></span>
      </div>`).join("")}`).join("")
    : `<div class="cot-vacia">Sin renglones todavía — agrega la mano de obra y los repuestos.</div>`;

  cont.querySelectorAll("[data-quitar]").forEach(btn => {
    btn.addEventListener("click", () => {
      cotItems.splice(Number(btn.dataset.quitar), 1);
      renderCotItemsEdit();
    });
  });
  cont.querySelectorAll("[data-editar]").forEach(btn => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.editar);
      editorRenglonCot.abrir({ ...cotItems[idx], idx });
    });
  });

  document.getElementById("cotTotalesEdit").innerHTML = totalesPorTipoHtml(cotItems);
}

/* Totales de una cotización: uno por tipo presente y el total estimado. */
function totalesPorTipoHtml(items) {
  const secciones = seccionesRenglones(items);
  const total = (items || []).reduce((s, it) => s + it.cantidad * it.precio, 0);
  return `${secciones.length > 1 ? secciones.map(sec => `<div><span>${esc(sec.titulo)}</span><span>${money(sec.subtotal)}</span></div>`).join("") : ""}
    <div class="grande"><span>Total estimado</span><span>${money(total)}</span></div>`;
}

function actualizarAvisoVigencia() {
  const dias = Number(document.getElementById("cotValidez").value) || VALIDEZ_POR_DEFECTO;
  const hasta = new Date(fechaVencimiento(new Date().toISOString(), dias));
  document.getElementById("cotVenceAviso").textContent =
    `Se respeta hasta el ${FechaNegocio.fecha(hasta)}. Después de esa fecha hay que rehacerla porque los repuestos cambian de precio.`;
}
document.getElementById("cotValidez").addEventListener("change", actualizarAvisoVigencia);

function abrirModalCotizacion(cot) {
  cotEditandoId = cot?.id ?? null;
  cotItems = cot ? (cot.items || []).map(it => ({ ...it })) : [];
  cotClienteSel = cot?.clienteId ? { clienteId: cot.clienteId, motoId: cot.motoId || null } : null;

  document.getElementById("cotizacionModalTitulo").textContent = cot ? `Editar cotización #${cot.id}` : "Nueva cotización";
  document.getElementById("btnGuardarCotizacion").textContent = cot ? "Guardar cambios" : "Guardar cotización";
  document.getElementById("cotBuscarCliente").value = cot?.clienteNombre || "";
  document.getElementById("cotNombre").value = cot?.clienteNombre || "";
  document.getElementById("cotTelefono").value = cot?.clienteTelefono || "";
  document.getElementById("cotMarca").value = cot?.moto?.marca || "";
  document.getElementById("cotModelo").value = cot?.moto?.modelo || "";
  document.getElementById("cotPlaca").value = cot?.moto?.placa || "";
  document.getElementById("cotDiagnostico").value = cot?.diagnostico || "";
  document.getElementById("cotNotas").value = cot?.notas || "";
  document.getElementById("cotValidez").value = String(cot?.validezDias || VALIDEZ_POR_DEFECTO);

  renderCotClienteChip();
  renderCotItemsEdit();
  actualizarAvisoVigencia();
  document.getElementById("modalCotizacion").classList.add("active");
}

document.getElementById("btnNuevaCotizacion").addEventListener("click", () => abrirModalCotizacion(null));
document.getElementById("btnCancelarCotizacion").addEventListener("click", () => {
  document.getElementById("modalCotizacion").classList.remove("active");
  cotEditandoId = null;
});

/* ---- el modal de un renglón (3.15 · Bloque 2: mismo editor que la orden; cotizar nunca toca stock) ---- */
const editorRenglonCot = crearEditorRenglon("cotItem", {
  modal: "modalItemCot", cancelar: "btnCancelarItemCot", guardar: "btnGuardarItemCot",
  tituloNuevo: "Agregar a la cotización", tituloEditar: "Editar renglón de la cotización",
  hintInv: "Cotizar no descuenta stock: sale del inventario cuando el cliente la acepta.",
  alGuardar: (r, editando) => {
    // inventarioUid se limpia: el producto elegido aquí (inventarioId local) es el que manda al subir
    const renglon = { tipo: r.tipo, nombre: r.nombre, cantidad: r.cantidad, precio: r.precio, inventarioId: r.inventarioId, inventarioUid: null };
    if (editando) cotItems[editando.idx] = renglon; else cotItems.push(renglon);
    renderCotItemsEdit();
  },
});
document.getElementById("btnAgregarItemCot").addEventListener("click", () => editorRenglonCot.abrir(null));

/* ---- guardar ---- */
alHacerClicUnaVez(document.getElementById("btnGuardarCotizacion"), async () => {
  const nombre = document.getElementById("cotNombre").value.trim() || document.getElementById("cotBuscarCliente").value.trim();
  if (!nombre) { toast("Falta el nombre del cliente", "off"); return; }
  if (!cotItems.length) { toast("Agrega al menos un repuesto o la mano de obra", "off"); return; }

  const moto = {
    marca: document.getElementById("cotMarca").value.trim(),
    modelo: document.getElementById("cotModelo").value.trim(),
    placa: document.getElementById("cotPlaca").value.trim(),
  };
  const motoDesc = [`${moto.marca} ${moto.modelo}`.trim(), moto.placa ? `placa ${moto.placa}` : ""]
    .filter(Boolean).join(" · ");

  const validezDias = Number(document.getElementById("cotValidez").value) || VALIDEZ_POR_DEFECTO;
  const anterior = cotEditandoId ? await DB.get("cotizaciones", cotEditandoId) : null;
  // al editar se conserva la fecha original: cambiar el precio no debe regalarle
  // otros 15 días al cliente sin que el taller lo decida (para eso está Renovar)
  const fechaISO = anterior?.fechaISO || new Date().toISOString();

  const registro = {
    ...(anterior || {}),
    clienteId: cotClienteSel?.clienteId ?? null,
    clienteNombre: nombre,
    clienteTelefono: document.getElementById("cotTelefono").value.trim(),
    motoId: cotClienteSel?.motoId ?? null,
    moto, motoDesc,
    diagnostico: document.getElementById("cotDiagnostico").value.trim(),
    notas: document.getElementById("cotNotas").value.trim(),
    items: cotItems.map(it => ({ ...it })),
    validezDias,
    fechaISO,
    venceISO: fechaVencimiento(fechaISO, validezDias),
    estado: anterior?.estado || "pendiente",
    ordenId: anterior?.ordenId ?? null,
    creadoPor: anterior?.creadoPor || currentUser?.nombre || "—",
  };
  if (cotEditandoId) registro.id = cotEditandoId;

  let id;
  try { id = await DB.save("cotizaciones", registro); }
  catch (err) { toast("No se guardó la cotización: " + (err?.message || err), "off"); return; }
  markDirty();
  document.getElementById("modalCotizacion").classList.remove("active");
  toast(cotEditandoId ? "Cotización actualizada" : `Cotización #${id} creada`);
  cotEditandoId = null;
  await renderCotizaciones();
  renderDashboard();
  abrirCotizacionDetalle(id);
});

/* ---- detalle ---- */
async function abrirCotizacionDetalle(id) {
  const cot = await DB.get("cotizaciones", id);
  if (!cot) return;
  cotizacionDetalleId = id;
  cotizacionesCache[id] = cot;

  const estado = estadoCotizacion(cot);
  const total = totalCotizacion(cot);

  document.getElementById("cotDetTitulo").textContent = `Cotización #${cot.id}`;
  document.getElementById("cotDetSub").innerHTML =
    `${esc(cot.clienteNombre)}${cot.clienteTelefono ? " · " + esc(cot.clienteTelefono) : ""} · ${esc(cot.motoDesc || "sin moto")} · hecha el ${FechaNegocio.fecha(cot.fechaISO)} · <span class="pill ${estado}">${COT_ESTADO_LABEL[estado]}</span>`;

  const vig = textoVigencia(cot);
  const caja = document.getElementById("cotDetVigencia");
  caja.className = `cot-vigencia ${vig.clase}`;
  document.getElementById("cotDetVigenciaTexto").textContent = vig.texto;
  document.getElementById("cotDetVigenciaFecha").textContent = vig.fecha;

  const diagWrap = document.getElementById("cotDetDiagnosticoWrap");
  diagWrap.style.display = cot.diagnostico ? "block" : "none";
  document.getElementById("cotDetDiagnostico").textContent = cot.diagnostico || "";

  document.getElementById("cotDetItems").innerHTML = filasTablaRenglones(cot.items || [], ({ it }) => `
    <tr><td class="celda-principal">${esc(it.nombre)}</td><td class="num" data-label="Cantidad">${it.cantidad}</td><td class="num" data-label="Precio">${money(it.precio)}</td><td class="num" data-label="Subtotal">${money(it.cantidad * it.precio)}</td></tr>`);

  document.getElementById("cotDetTotales").innerHTML = totalesPorTipoHtml(cot.items || []);

  const notas = document.getElementById("cotDetNotas");
  notas.style.display = cot.notas ? "block" : "none";
  notas.textContent = cot.notas ? `Condiciones: ${cot.notas}` : "";

  const convertida = document.getElementById("cotDetConvertida");
  convertida.style.display = cot.ordenId ? "block" : "none";
  convertida.textContent = cot.ordenId ? `Ya se convirtió en la orden de servicio #${cot.ordenId}.` : "";

  // una cotización ya aceptada no se vuelve a aceptar ni a editar: lo que manda
  // a partir de ahí es la orden de servicio
  const yaCerrada = estado === "aceptada";
  document.getElementById("btnCotAceptar").style.display = yaCerrada ? "none" : "inline-flex";
  document.getElementById("btnCotAceptar").textContent = estado === "vencida" ? "✅ Aceptó — revisar precios y crear orden" : "✅ Aceptó — crear orden";
  document.getElementById("btnCotEditar").style.display = yaCerrada ? "none" : "inline-flex";
  document.getElementById("btnCotRechazar").style.display = (estado === "pendiente" || estado === "vencida") ? "inline-flex" : "none";
  document.getElementById("btnCotRenovar").style.display = (estado === "vencida" || estado === "rechazada") ? "inline-flex" : "none";
  document.getElementById("btnCotEnviarWA").style.display = yaCerrada ? "none" : "inline-flex";
  // 3.16: una aceptada no se borra (ya es una orden con su inventario): se corrige en la orden, a un toque
  document.getElementById("btnCotEliminar").style.display = yaCerrada || cot.ordenId ? "none" : "inline-flex";
  const abrirOrden = document.getElementById("btnCotAbrirOrden");
  abrirOrden.style.display = cot.ordenId ? "inline-flex" : "none";
  abrirOrden.textContent = cot.ordenId ? `Abrir la orden #${cot.ordenId} para corregir` : "";
  abrirOrden.dataset.orden = cot.ordenId || "";

  document.getElementById("modalCotDetalle").classList.add("active");
}

function cerrarCotDetalle() {
  document.getElementById("modalCotDetalle").classList.remove("active");
  cotizacionDetalleId = null;
}
document.getElementById("btnCerrarCotDetalle").addEventListener("click", cerrarCotDetalle);

document.getElementById("btnCotEditar").addEventListener("click", async () => {
  const cot = await DB.get("cotizaciones", cotizacionDetalleId);
  if (!cot) return;
  cerrarCotDetalle();
  abrirModalCotizacion(cot);
});

/* Renovar la vigencia: se le corre la fecha desde hoy con los mismos días. Es lo
   que se hace cuando el cliente vuelve tarde y los precios no cambiaron. */
document.getElementById("btnCotRenovar").addEventListener("click", async () => {
  const cot = await DB.get("cotizaciones", cotizacionDetalleId);
  if (!cot) return;
  const ok = await showConfirm(
    `Se le vuelven a dar ${cot.validezDias} días desde hoy. Revisa antes que los precios de los repuestos sigan igual.`,
    { titulo: "Renovar la vigencia", textoOk: "Renovar" }
  );
  if (!ok) return;
  cot.fechaISO = new Date().toISOString();
  cot.venceISO = fechaVencimiento(cot.fechaISO, cot.validezDias);
  cot.estado = "pendiente";
  await DB.save("cotizaciones", cot);
  markDirty();
  toast(`Vigente otra vez hasta el ${FechaNegocio.fecha(cot.venceISO)}`);
  await renderCotizaciones();
  abrirCotizacionDetalle(cot.id);
});

document.getElementById("btnCotRechazar").addEventListener("click", async () => {
  const cot = await DB.get("cotizaciones", cotizacionDetalleId);
  if (!cot) return;
  const ok = await showConfirm(
    "Queda guardada en el historial como no aceptada. Siempre podrás renovarla si el cliente cambia de opinión.",
    { titulo: "Marcar como no aceptada", textoOk: "Marcar" }
  );
  if (!ok) return;
  cot.estado = "rechazada";
  cot.cerradaEn = Date.now();
  await DB.save("cotizaciones", cot);
  markDirty();
  toast("Cotización marcada como no aceptada");
  await renderCotizaciones();
  abrirCotizacionDetalle(cot.id);
});

/* 3.16: antes pedía el código de administrador de config-local.js, que NO se publica: en producción ningún código servía y la
   cotización no se podía borrar. Una cotización sin aceptar no movió inventario ni caja, así que basta con confirmar. */
document.getElementById("btnCotEliminar").addEventListener("click", async () => {
  const id = cotizacionDetalleId;
  // primero al día con la nube (como aceptar): otro teléfono pudo haberla aceptado y esta copia todavía no lo sabe
  await alDiaParaDecidir();
  const cot = await DB.get("cotizaciones", id);
  if (!cot || cot.estado === "aceptada" || cot.ordenId) {
    toast(cot ? `La cotización #${cot.id} ya se aceptó: se corrige en su orden` : "Esa cotización ya no existe", "off");
    if (cot) abrirCotizacionDetalle(cot.id);
    return;
  }
  const ok = await showConfirm(`Se borra la cotización #${cot.id} de ${cot.clienteNombre || cot.nombre || "este cliente"}. No movió inventario ni caja.`,
    { titulo: "Eliminar cotización", textoOk: "Eliminar" });
  if (!ok) return;
  await DB.delete("cotizaciones", id);
  markDirty();
  registrarAuditoria("eliminar", "cotizaciones", id, `Cotización #${cot.id}`);
  toast("Cotización eliminada");
  cerrarCotDetalle();
  await renderCotizaciones();
  renderDashboard();
});

document.getElementById("btnCotAbrirOrden").addEventListener("click", (e) => {
  const ordenId = Number(e.currentTarget.dataset.orden);
  if (!ordenId) return;
  cerrarCotDetalle();
  openOrder(ordenId);
});

/* ---- 3.15 · Bloque 1A · aceptar en MODO NUBE = convertir_cotizacion ----
   · Una sola RPC transaccional e idempotente: la orden, sus renglones (con su repuesto de origen y el precio de la
     cotización) y la cotización aceptada entran juntos o no entra nada. Aceptar ES aprobar (Bloque 2): la orden nace con el
     presupuesto aprobado y los repuestos del negocio salen del inventario exactamente una vez en esa misma transacción; si
     falta existencia de cualquier producto no se crea nada y el mensaje nombra el producto.
   · El operation_id y el uuid de la orden se guardan en la base local ANTES de enviar: un doble clic, un corte de red con
     respuesta desconocida, un cierre de la app o una recarga repiten EXACTAMENTE la misma operación → el servidor devuelve
     el mismo resultado y nunca crea una segunda orden. Otro dispositivo que acepte a la vez recibe COTIZACION_YA_ACEPTADA.
   · Solo en línea: sin respuesta del servidor no se crea nada local (ni orden «provisional»). */
const MSJ_ACEPTAR_SIN_RED = "Aceptar una cotización necesita conexión: así se garantiza que salga una sola orden. No se hizo ningún cambio.";
async function aceptarCotizacionNube(cot) {
  if (!puedeGestionarTaller()) { bloquear("Las cotizaciones las acepta el administrador o el cajero"); return; }
  if (!isOnline()) { toast(MSJ_ACEPTAR_SIN_RED, "off"); return; }
  if (!cot.uid) { toast("Esta cotización todavía no llegó a la nube: espera unos segundos y vuelve a intentarlo.", "off"); return; }
  // lo pendiente de ESTA cotización (y de su cliente/moto) tiene que llegar antes a la nube
  await syncMotor.flush();
  const relacionados = [cot.uid, await uidDe("clientes", cot.clienteId), await uidDe("motos", cot.motoId)].filter(Boolean);
  const pendiente = (await syncBd.outbox.todos()).some((o) => ["pending", "syncing"].includes(o.estado) && relacionados.includes(o.uid));
  if (pendiente) { toast("La cotización todavía se está enviando a la nube. Vuelve a intentarlo en unos segundos.", "off"); return; }

  const clave = "aceptar_cot:" + cot.uid;
  let intento = await syncBd.meta.get(clave);
  if (!intento) { intento = { op: SyncDB.uuid(), orden: SyncDB.uuid(), en: Date.now() }; await syncBd.meta.set(clave, intento); }
  const params = { p_cotizacion_id: cot.uid, p_orden_id: intento.orden, p_mecanico_id: null, p_device: await syncBd.deviceId() };
  let r = await syncMotor.rpcInmediato("convertir_cotizacion", params, { op_id: intento.op });
  if (!r.ok && ["red", "servidor"].includes(r.clase)) r = await syncMotor.rpcInmediato("convertir_cotizacion", params, { op_id: intento.op });

  let ordenUid = null, yaEstaba = false;
  if (r.ok) ordenUid = r.datos?.orden_id || intento.orden;
  else if (/COTIZACION_YA_ACEPTADA/.test(r.mensaje || "")) { yaEstaba = true; ordenUid = r.detalle || null; }
  else if (["red", "servidor", "limite", "auth"].includes(r.clase)) {
    // respuesta desconocida: se conserva el intento para repetir la MISMA operación (no puede duplicar)
    toast("No se pudo confirmar con la nube. Vuelve a pulsar «Aceptó»: se repite la misma operación y no se duplica la orden.", "off");
    return;
  } else {
    // rechazo definitivo (p. ej. SIN_EXISTENCIA: nombra el producto): no se creó nada; la cotización queda intacta para corregirla
    await syncBd.meta.set(clave, null);
    toast("No se pudo aceptar: " + mensajeStock(r.mensaje || "error del servidor"), "off");
    return;
  }
  await syncBd.meta.set(clave, null);
  await bajarNube(["clientes", "motos", "cotizaciones", "ordenes", "inventario"]);
  const localId = ordenUid ? await syncBd.mapa.localDe(ordenUid) : null;
  markDirty();
  cerrarCotDetalle();
  toast(yaEstaba ? `Esta cotización ya se había convertido${localId ? ` en la orden #${localId}` : ""}: no se creó otra` : `Orden${localId ? ` #${localId}` : ""} creada desde la cotización`, yaEstaba ? "off" : undefined);
  await renderCotizaciones();
  await renderOrdersList();
  renderDashboard();
  if (localId != null) openOrder(localId);
}

/* ---- el cliente aceptó: se vuelve orden de servicio ----
   Los repuestos que salieron del inventario se descuentan AQUÍ, no al cotizar:
   cotizar no aparta nada, así que hasta este momento el stock nunca se tocó.
   · Modo nube (3.15 · Bloque 2): el servidor aprueba y descuenta todo o nada; sin existencia suficiente NO se crea la
     orden y se dice de qué producto falta (nunca stock negativo).
   · Modo local (heredado): si de algo ya no hay existencias, el renglón pasa a la orden como repuesto manual y se avisa. */
alHacerClicUnaVez(document.getElementById("btnCotAceptar"), async () => {
  await alDiaParaDecidir();   // 3.15 (Bloque 7): decide con lo guardado (¿ya es una orden?) → primero al día
  const cot = await DB.get("cotizaciones", cotizacionDetalleId);
  if (!cot) return;
  if (cot.ordenId) {
    // ya convertida (p. ej. en otro dispositivo, o antes de un corte): se muestra esa orden y se olvida cualquier intento guardado
    if (finanzasNube() && cot.uid) await syncBd.meta.set("aceptar_cot:" + cot.uid, null);
    toast(`Esta cotización ya es la orden #${cot.ordenId}: no se crea otra`, "off");
    cerrarCotDetalle();
    openOrder(cot.ordenId);
    return;
  }

  // aceptar una cotización vencida es válido, pero el taller tiene que confirmar
  // a mano que los precios no se movieron desde que la hizo
  if (estadoCotizacion(cot) === "vencida") {
    const seguir = await showConfirm(
      `Esta cotización venció el ${FechaNegocio.fecha(cot.venceISO)}. Revisa que los precios de los repuestos sigan igual antes de crear la orden.`,
      { titulo: "La cotización está vencida", textoOk: "Los precios siguen igual" }
    );
    if (!seguir) return;
    cot.fechaISO = new Date().toISOString();
    cot.venceISO = fechaVencimiento(cot.fechaISO, cot.validezDias);
  }

  // 3.15 (Bloque 1A): en modo nube la conversión es UNA operación del servidor (convertir_cotizacion). Aquí no se crea nada
  // local: ni cliente, ni moto, ni orden; todo baja de la nube cuando el servidor confirma.
  if (finanzasNube()) {
    if (!cot.clienteId && !(await checkDuplicateBeforeCreate(cot.clienteNombre, cot.clienteTelefono))) return;
    await aceptarCotizacionNube(cot);
    return;
  }

  let clienteId = cot.clienteId;
  let motoId = cot.motoId;

  if (!clienteId) {
    if (!(await checkDuplicateBeforeCreate(cot.clienteNombre, cot.clienteTelefono))) return;
    clienteId = await DB.save("clientes", { nombre: cot.clienteNombre, telefono: cot.clienteTelefono || "" });
    markDirty();
  }
  if (!motoId) {
    motoId = await DB.save("motos", {
      clienteId,
      marca: cot.moto?.marca || "—",
      modelo: cot.moto?.modelo || "",
      placa: cot.moto?.placa || "",
      km: 0,
    });
    markDirty();
  }

  const inventario = await DB.getAll("inventario");
  const items = [];
  const sinStock = [];
  let descontados = 0;

  for (const it of (cot.items || [])) {
    const rep = it.inventarioId ? inventario.find(r => r.id === it.inventarioId) : null;
    if (rep && rep.cantidad >= it.cantidad) {
      rep.cantidad -= it.cantidad;
      await DB.save("inventario", rep);
      descontados++;
      // el costo se sella al convertir, no al cotizar: entre una cosa y otra
      // pudo cambiar, y lo que cuenta para la ganancia es el de ahora
      items.push({ tipo: "repuesto_inventario", nombre: it.nombre, cantidad: it.cantidad, precio: it.precio, origenInventarioId: rep.id, costoUnitario: rep.costoCompra || 0, costoEstimado: false });
    } else {
      if (rep) sinStock.push(it.nombre);
      items.push({ tipo: rep || it.tipo === "repuesto_inventario" ? "repuesto_manual" : (it.tipo || null), nombre: it.nombre, cantidad: it.cantidad, precio: it.precio, origenInventarioId: null, costoUnitario: 0, costoEstimado: false });
    }
  }
  if (descontados) markDirty();

  const ordenId = await DB.save("ordenes", {
    clienteId, motoId, estado: "recibido",
    falla: cot.diagnostico || `Trabajo cotizado en la cotización #${cot.id}`,
    // aceptar la cotización ES aprobar el presupuesto (igual que en la nube)
    items, fotos: [], aprobacion: { via: "cotizacion", en: Date.now() }, presupuestoEstado: "aprobado",
    diagnostico: null, reparacionNotas: "", calidadChecklist: null,
    mecanico: currentUser?.nombre || "—",
    citaId: null, citaFechaISO: null,
    cotizacionId: cot.id,
    creadoEn: Date.now(),
  });
  markDirty();

  cot.estado = "aceptada";
  cot.ordenId = ordenId;
  cot.aceptadaEn = Date.now();
  await DB.save("cotizaciones", cot);
  markDirty();

  cerrarCotDetalle();
  toast(sinStock.length
    ? `Orden #${ordenId} creada · sin stock de: ${sinStock.join(", ")}`
    : `Orden #${ordenId} creada desde la cotización`, sinStock.length ? "off" : undefined);
  await renderCotizaciones();
  await renderOrdersList();
  renderDashboard();
  openOrder(ordenId);
});

/* ---- imprimir y enviar ---- */
function llenarCotizacionPrint(cot) {
  if (!cot) return null;
  const total = totalCotizacion(cot);
  const vence = new Date(cot.venceISO);

  document.getElementById("cotPrintId").textContent = cot.id;
  document.getElementById("cotPrintFecha").textContent = FechaNegocio.fecha(cot.fechaISO);
  document.getElementById("cotPrintCliente").textContent = cot.clienteNombre || "Cliente";
  document.getElementById("cotPrintTelefono").textContent = cot.clienteTelefono ? ` — ${cot.clienteTelefono}` : "";
  document.getElementById("cotPrintMotoBlock").style.display = cot.motoDesc ? "block" : "none";
  document.getElementById("cotPrintMoto").textContent = cot.motoDesc || "";
  document.getElementById("cotPrintDiagBlock").style.display = cot.diagnostico ? "block" : "none";
  document.getElementById("cotPrintDiagnostico").textContent = cot.diagnostico || "";
  document.getElementById("cotPrintItems").innerHTML = filasTablaRenglones(cot.items || [], ({ it }) => `
    <tr><td>${esc(it.nombre)}</td><td class="num">${it.cantidad}</td><td class="num">${money(it.precio)}</td><td class="num">${money(it.cantidad * it.precio)}</td></tr>`);
  document.getElementById("cotPrintTotal").textContent = money(total);
  document.getElementById("cotPrintVence").textContent = FechaNegocio.fecha(vence);
  document.getElementById("cotPrintValidezDias").textContent = `(${cot.validezDias} días desde que se hizo)`;
  const notas = document.getElementById("cotPrintNotas");
  notas.style.display = cot.notas ? "block" : "none";
  notas.textContent = cot.notas ? `Condiciones: ${cot.notas}` : "";

  return {
    idPlantilla: "cotizacionPrint",
    nombreBase: `Cotizacion-${cot.id}-${nombreArchivoLimpio(cot.clienteNombre)}`,
    titulo: `Cotización #${cot.id}`,
    texto: `Hola ${cot.clienteNombre}, aquí está la cotización de ENTIMOTORS por ${money(total)}. Este precio se respeta hasta el ${FechaNegocio.fecha(vence)}.`,
  };
}

document.getElementById("btnCotImprimir").addEventListener("click", () => {
  const ventana = abrirVentanaImpresion(); // sincrónico, antes que nada
  if (!llenarCotizacionPrint(cotizacionesCache[cotizacionDetalleId])) { ventana?.close(); return; }
  imprimirPlantilla("cotizacionPrint", "print-cotizacion", ventana);
});

document.getElementById("btnCotEnviarWA").addEventListener("click", () => {
  abrirCompartirDoc(llenarCotizacionPrint(cotizacionesCache[cotizacionDetalleId]));
});

/* ================= CITAS ================= */
function generarSlotsDelDia() {
  const [hIni, mIni] = HORARIO_TALLER.horaInicio.split(":").map(Number);
  const [hFin, mFin] = HORARIO_TALLER.horaFin.split(":").map(Number);
  const slots = [];
  let mins = hIni * 60 + mIni;
  const finMins = hFin * 60 + mFin;
  while (mins < finMins) {
    const h = String(Math.floor(mins / 60)).padStart(2, "0");
    const m = String(mins % 60).padStart(2, "0");
    slots.push(`${h}:${m}`);
    mins += HORARIO_TALLER.intervaloMin;
  }
  return slots;
}

// solo se ofrecen horas libres para ese mecánico ese día, así ya no se puede
// ni seleccionar un horario que otro cliente ya apartó.
async function slotsDisponibles(fecha, mecanico, excluirCitaId = null) {
  const todos = generarSlotsDelDia();
  if (!fecha || !mecanico) return todos;
  const citas = await DB.getAll("citas");
  const ocupadas = new Set(citas
    // al mover una cita, su propio horario actual no debe contar como ocupado;
    // y una cita ya cerrada (atendida o no asistida) tampoco bloquea el hueco.
    .filter(c => c.id !== excluirCitaId && !citaCerrada(c) && c.fecha === fecha && c.mecanico === mecanico)
    .map(c => c.hora));
  return todos.filter(h => !ocupadas.has(h));
}

async function refreshCitaHoraOptions() {
  const sel = document.getElementById("citaHora");
  const valorPrevio = sel.value;
  const fecha = document.getElementById("citaFecha").value;
  const mecanico = document.getElementById("citaMecanico").value;
  if (!fecha) {
    sel.innerHTML = `<option value="">Elige una fecha primero</option>`;
    return;
  }
  const libres = await slotsDisponibles(fecha, mecanico, citaEditandoId);
  sel.innerHTML = libres.length
    ? libres.map(h => `<option value="${h}">${h}</option>`).join("")
    : `<option value="">Sin horarios disponibles ese día — elige otra fecha</option>`;
  if (libres.includes(valorPrevio)) sel.value = valorPrevio;
}
document.getElementById("citaFecha").addEventListener("change", refreshCitaHoraOptions);
document.getElementById("citaMecanico").addEventListener("change", refreshCitaHoraOptions);

async function checkCitaConflicto(fecha, hora, mecanico, excluirCitaId = null) {
  if (!mecanico) return true;
  const citas = await DB.getAll("citas");
  // al editar una cita sin moverla de horario, ella misma no es un choque
  const choque = citas.find(c => c.id !== excluirCitaId && c.fecha === fecha && c.hora === hora && c.mecanico === mecanico);
  if (!choque) return true;
  return showConfirm(
    `${mecanico} ya tiene otra cita agendada el ${fecha} a las ${hora}. ¿Agendar esta de todas formas?`,
    { titulo: "Choque de horario", textoOk: "Agendar de todas formas" }
  );
}
/* ---- mover una cita a otro día ----
   Guarda el historial del cambio (de cuándo a cuándo y por qué) en vez de solo
   pisar la fecha: si un cliente reclama "pero si mi cita era el martes", ahí
   queda registrado que se movió y por qué motivo. */
let citaAMover = null;

async function refreshMoverHoraOptions() {
  const sel = document.getElementById("moverHora");
  const valorPrevio = sel.value;
  const fecha = document.getElementById("moverFecha").value;
  const mecanico = document.getElementById("moverMecanico").value;
  if (!fecha) { sel.innerHTML = `<option value="">Elige una fecha primero</option>`; return; }
  const libres = await slotsDisponibles(fecha, mecanico, citaAMover?.id ?? null);
  sel.innerHTML = libres.length
    ? libres.map(h => `<option value="${h}">${h}</option>`).join("")
    : `<option value="">Sin horarios disponibles ese día — elige otra fecha</option>`;
  if (libres.includes(valorPrevio)) sel.value = valorPrevio;
}

async function abrirModalMoverCita(citaId) {
  const cita = await DB.get("citas", citaId);
  if (!cita) return;
  citaAMover = cita;

  const cliente = cita.clienteId ? await DB.get("clientes", cita.clienteId) : null;
  const nombre = cita.nombreTmp || cliente?.nombre || "Cliente";
  // el teléfono de la cita manda sobre el de la ficha: si se corrigió a mano al
  // agendar, esa corrección vale para esta cita. Si no se tocó, telefonoTmp
  // queda vacío y se sigue usando el teléfono actual del cliente.
  const telefono = cita.telefonoTmp || cliente?.telefono || "";
  const { dt } = citaWhenInfo(cita);

  document.getElementById("moverCitaActualTexto").textContent =
    `${nombre} — ahora está para el ${FechaNegocio.dia(cita.fecha)} a las ${cita.hora} con ${cita.mecanico}.`;
  document.getElementById("moverAvisoSinTel").style.display = telefono ? "none" : "block";

  await poblarSelectMecanico("moverMecanico", cita.mecanico, cita.mecanicoId);
  document.getElementById("moverMotivo").value = "cliente";
  document.getElementById("moverFecha").value = cita.fecha;
  await refreshMoverHoraOptions();
  document.getElementById("moverHora").value = cita.hora;

  document.getElementById("modalMoverCita").classList.add("active");
}

document.getElementById("moverFecha").addEventListener("change", refreshMoverHoraOptions);
document.getElementById("moverMecanico").addEventListener("change", refreshMoverHoraOptions);
document.getElementById("btnCancelarMover").addEventListener("click", () => {
  citaAMover = null;
  document.getElementById("modalMoverCita").classList.remove("active");
});

const MOTIVO_MOVER_TEXTO = {
  cliente: "",  // fue el propio cliente quien pidió el cambio: no hace falta explicárselo
  mecanico: " El mecánico no estará disponible ese día.",
  taller: " Tuvimos que hacer un ajuste en la agenda del taller.",
};

alHacerClicUnaVez(document.getElementById("btnConfirmarMover"), async () => {
  const cita = citaAMover;
  if (!cita) return;

  const fecha = document.getElementById("moverFecha").value;
  const hora = document.getElementById("moverHora").value;
  const { mecanico, mecanicoId } = asignacionDesdeSelect("moverMecanico");
  const motivo = document.getElementById("moverMotivo").value;

  if (!fecha) { toast("Elige la nueva fecha", "off"); return; }
  if (!hora) { toast("Elige la nueva hora", "off"); return; }
  if (fecha === cita.fecha && hora === cita.hora && mecanico === cita.mecanico) {
    toast("No cambiaste nada: elige otra fecha, hora o mecánico", "off");
    return;
  }
  if (!(await checkCitaConflicto(fecha, hora, mecanico))) return;

  const cliente = cita.clienteId ? await DB.get("clientes", cita.clienteId) : null;
  const nombre = cita.nombreTmp || cliente?.nombre || "Cliente";
  // el teléfono de la cita manda sobre el de la ficha: si se corrigió a mano al
  // agendar, esa corrección vale para esta cita. Si no se tocó, telefonoTmp
  // queda vacío y se sigue usando el teléfono actual del cliente.
  const telefono = cita.telefonoTmp || cliente?.telefono || "";

  // la ventana de WhatsApp se abre desde el propio clic, antes de guardar: si
  // se abriera después del await, el celular la bloquearía por "gesto vencido".
  const ventanaWA = telefono ? abrirVentanaWA() : null;

  const antes = { fecha: cita.fecha, hora: cita.hora, mecanico: cita.mecanico };
  await DB.save("citas", {
    ...cita, fecha, hora, mecanico,
    // igual que al editar: sin cambio de mecánico, el id que ya tenía manda
    mecanicoId: mecanico === cita.mecanico ? (cita.mecanicoId ?? null) : mecanicoId,
    // si estaba marcada como no asistida, moverla la vuelve a poner en juego
    estado: cita.estado === "ausente" ? undefined : cita.estado,
    cerradaEn: cita.estado === "ausente" ? undefined : cita.cerradaEn,
    // se vuelve a avisar en la fecha nueva, así que el recordatorio se reinicia
    recordatorioEnviado: false,
    reprogramaciones: (cita.reprogramaciones || []).concat([{ de: antes, a: { fecha, hora, mecanico }, motivo, fechaISO: new Date().toISOString() }]),
  });
  markDirty();

  const texto = `Hola ${nombre}, tu cita en ENTIMOTORS del ${FechaNegocio.dia(antes.fecha)} a las ${antes.hora} fue movida para el ${FechaNegocio.dia(fecha)} a las ${hora}.${MOTIVO_MOVER_TEXTO[motivo] || ""} ¡Te esperamos!`;
  if (telefono) navegarWA(ventanaWA, telefono, texto);

  citaAMover = null;
  document.getElementById("modalMoverCita").classList.remove("active");
  toast(telefono ? "Cita movida y aviso abierto en WhatsApp" : "Cita movida");
  renderCitasList();
  renderDashboard();
});

/* 3.15 (Bloque 3): cita.fecha/cita.hora son fecha y hora LOCALES del taller. «Hoy/Mañana» se decide con el día empresarial de
   Honduras (antes: el del reloj del dispositivo), y dt es el instante real de la cita (para mostrar la hora en la zona del negocio). */
function citaWhenInfo(cita) {
  const valida = FechaNegocio.esDia(cita.fecha);
  const dt = new Date(valida ? FechaNegocio.instante(cita.fecha, cita.hora || "00:00") : NaN);
  const diffDays = valida ? FechaNegocio.diferenciaDias(FechaNegocio.hoy(), cita.fecha) : NaN;
  let label;
  if (diffDays < 0) label = "Pasada";
  else if (diffDays === 0) label = "Hoy";
  else if (diffDays === 1) label = "Mañana";
  else label = valida ? FechaNegocio.dia(cita.fecha) : "Sin fecha";
  return { diffDays, label, dt };
}

let citasFiltro = null; // null | "hoy" | "semana" | "sinRecordatorio" | "historial"

// Una cita se "cierra" cuando ya sabemos qué pasó con ella: o el cliente llegó
// (y se le abrió su orden de servicio) o no llegó. Mientras siga abierta se
// queda en la lista para que alguien decida — así el listado no se llena de
// citas viejas de las que nadie sabe en qué terminaron.
function citaCerrada(c) { return c.estado === "atendida" || c.estado === "ausente"; }

/* 3.17.1: nombre de quien agendó una cita desde Mi Trabajo. Se lee de perfiles en segundo plano (como mucho cada minuto) y se usa lo
   último que se supo: sin red sigue diciendo «un mecánico», nunca deja la lista esperando. */
const nombresPerfilesCita = new Map();
let nombresPerfilesCitaEn = 0;
function nombrePerfilCita(uid) {
  if (Date.now() - nombresPerfilesCitaEn > 60000 && syncRest) {
    nombresPerfilesCitaEn = Date.now();
    syncRest.seleccionar("perfiles", { select: "id,nombre", limite: 500 }).then((r) => {
      if (!r.ok || !Array.isArray(r.datos)) return;
      let nuevo = false;
      for (const p of r.datos) { if (nombresPerfilesCita.get(p.id) !== p.nombre) { nombresPerfilesCita.set(p.id, p.nombre); nuevo = true; } }
      if (nuevo && document.getElementById("view-citas")?.classList.contains("active")) renderCitasList();
    }).catch(() => {});
  }
  return (uid && nombresPerfilesCita.get(uid)) || "un mecánico";
}
async function renderCitasList() {
  const [citasAll, clientes] = await Promise.all([DB.getAll("citas"), DB.getAll("clientes")]);

  // 3.15 (Bloque 7): la fecha/etiqueta de cada cita se calcula UNA vez por pintada (antes ~6 veces: cada filtro y cada fila recalculaba «hoy»)
  const infoCita = new Map(citasAll.map(c => [c, citaWhenInfo(c)]));
  const info = (c) => infoCita.get(c) || citaWhenInfo(c);
  const abiertas = citasAll.filter(c => !citaCerrada(c));
  const cerradas = citasAll.filter(citaCerrada);
  const hoy = abiertas.filter(c => info(c).diffDays === 0);
  const semana = abiertas.filter(c => { const d = info(c).diffDays; return d >= 0 && d <= 6; });
  const sinRecordatorio = abiertas.filter(c => !c.recordatorioEnviado && info(c).diffDays >= 0);
  // citas cuya hora ya pasó y que nadie marcó: hay que cerrarlas
  const porCerrar = abiertas.filter(c => info(c).diffDays < 0);

  renderWidgetRow("citasWidgetRow", [
    { ic: "cita", val: hoy.length, lbl: "Hoy", active: citasFiltro === "hoy", onClick: () => { citasFiltro = citasFiltro === "hoy" ? null : "hoy"; renderCitasList(); } },
    { ic: "calendario", val: semana.length, lbl: "Esta semana", active: citasFiltro === "semana", onClick: () => { citasFiltro = citasFiltro === "semana" ? null : "semana"; renderCitasList(); } },
    { ic: "mensaje", val: sinRecordatorio.length, lbl: "Sin recordatorio", active: citasFiltro === "sinRecordatorio", onClick: () => { citasFiltro = citasFiltro === "sinRecordatorio" ? null : "sinRecordatorio"; renderCitasList(); } },
    { ic: "espera", val: porCerrar.length, lbl: "Por cerrar", active: citasFiltro === "porCerrar", onClick: () => { citasFiltro = citasFiltro === "porCerrar" ? null : "porCerrar"; renderCitasList(); } },
    { ic: "carpeta", val: cerradas.length, lbl: "Historial", active: citasFiltro === "historial", onClick: () => { citasFiltro = citasFiltro === "historial" ? null : "historial"; renderCitasList(); } },
  ]);

  // por defecto la lista muestra solo las citas abiertas: las ya atendidas
  // pasaron a ser órdenes de servicio y viven allá, no aquí.
  let citas = abiertas;
  if (citasFiltro === "hoy") citas = hoy;
  else if (citasFiltro === "semana") citas = semana;
  else if (citasFiltro === "sinRecordatorio") citas = sinRecordatorio;
  else if (citasFiltro === "porCerrar") citas = porCerrar;
  else if (citasFiltro === "historial") citas = cerradas;

  const list = document.getElementById("citasList");
  if (!citas.length) {
    list.innerHTML = citasAll.length
      ? `<div class="empty">${citasFiltro === "historial" ? "Todavía no hay citas cerradas." : citasFiltro ? "Ninguna cita coincide con este filtro." : "No hay citas pendientes. Las ya atendidas están en el historial."}</div>`
      : `<div class="empty">Sin citas todavía.<br><button class="btn primary small" id="btnEmptyNuevaCita" style="margin-top:0.8rem;">+ Crear la primera</button></div>`;
    document.getElementById("btnEmptyNuevaCita")?.addEventListener("click", () => document.getElementById("btnNuevaCita").click());
    updateCitasBadge(0);
    return;
  }
  citas = [...citas].sort((a, b) => `${a.fecha}${a.hora}`.localeCompare(`${b.fecha}${b.hora}`));
  const clientePorId = indicePor(clientes);
  list.innerHTML = citas.map(c => {
    const cliente = clientePorId.get(c.clienteId);
    const nombre = c.nombreTmp || cliente?.nombre || "Cliente";
    const telefono = c.telefonoTmp || cliente?.telefono || "";
    const { label, dt } = info(c);
    const { diffDays } = info(c);
    // los botones cambian según en qué momento está la cita: no tiene sentido
    // preguntar "¿llegó?" por una cita de la próxima semana, ni ofrecer
    // recordatorio de una que ya se atendió.
    let acciones;
    if (c.estado === "atendida") {
      acciones = `<button type="button" class="btn ghost small" data-action="ver-orden" data-orden="${c.ordenId}">Ver orden #${c.ordenId} →</button>`;
    } else if (c.estado === "ausente") {
      acciones = `<button type="button" class="btn ghost small" data-action="reabrir" data-id="${c.id}">Reabrir</button>
        <button type="button" class="btn ghost small" data-action="editar" data-id="${c.id}">✏️ Editar</button>
        <button type="button" class="btn ghost small" data-action="mover" data-id="${c.id}">📅 Mover</button>
        <button type="button" class="btn ghost small danger" data-action="eliminar" data-id="${c.id}" data-tel="" data-nombre="${esc(nombre)}" title="Eliminar cita" aria-label="Eliminar cita">🗑</button>`;
    } else if (diffDays <= 0) {
      // ya llegó el día (o ya pasó): toca decidir si vino o no
      acciones = `<button class="btn primary small" data-action="llego" data-id="${c.id}">✅ Llegó</button>
        <button type="button" class="btn ghost small" data-action="ausente" data-id="${c.id}">🚫 No llegó</button>
        <button type="button" class="btn ghost small" data-action="editar" data-id="${c.id}">✏️ Editar</button>
        <button type="button" class="btn ghost small" data-action="mover" data-id="${c.id}">📅 Mover</button>
        <button type="button" class="btn ghost small danger" data-action="eliminar" data-id="${c.id}" data-tel="${esc(telefono)}" data-nombre="${esc(nombre)}" title="Eliminar cita" aria-label="Eliminar cita">🗑</button>`;
    } else {
      acciones = `<button class="btn wa small" data-action="recordar" data-id="${c.id}" data-tel="${esc(telefono)}" data-nombre="${esc(nombre)}">${c.recordatorioEnviado ? "Recordatorio enviado ✓" : "Enviar recordatorio"}</button>
        <button type="button" class="btn ghost small" data-action="editar" data-id="${c.id}">✏️ Editar</button>
        <button type="button" class="btn ghost small" data-action="mover" data-id="${c.id}">📅 Mover</button>
        <button type="button" class="btn ghost small danger" data-action="eliminar" data-id="${c.id}" data-tel="${esc(telefono)}" data-nombre="${esc(nombre)}" title="Eliminar cita" aria-label="Eliminar cita">🗑</button>`;
    }

    let etiqueta = "";
    if (c.estado === "atendida") etiqueta = '<span class="mant-badge ok">Atendida</span>';
    else if (c.estado === "ausente") etiqueta = '<span class="mant-badge due">No llegó</span>';
    else if (diffDays < 0) etiqueta = '<span class="mant-badge due">Ya pasó — ciérrala</span>';
    const veces = (c.reprogramaciones || []).length;
    if (veces) {
      etiqueta += ` <span class="mant-badge soon" title="Movida desde el ${FechaNegocio.dia(c.reprogramaciones[0].de.fecha)} a las ${c.reprogramaciones[0].de.hora}">🔁 Movida${veces > 1 ? ` ${veces}×` : ""}</span>`;
    }
    // estado del aviso de confirmación al cliente — "abierto" nunca "enviado":
    // no hay forma de confirmar que el mensaje de verdad salió (ver PASO 7)
    if (c.avisoClienteWA?.estado === "abierto") etiqueta += ' <span class="mant-badge ok" title="Se abrió WhatsApp con el mensaje de confirmación">📲 Confirmación abierta</span>';
    else if (c.avisoClienteWA?.estado === "no-disponible") etiqueta += ' <span class="mant-badge due" title="El cliente no tiene un teléfono válido guardado">📲 Sin teléfono del cliente</span>';

    return `
      <div class="cita-row${citaCerrada(c) ? " cita-cerrada" : ""}" data-id="${c.id}">
        <div class="cita-when"><div class="d">${label}</div><div class="t">${FechaNegocio.hora(dt)}</div></div>
        <div class="cita-info">
          <div class="who">${esc(nombre)} ${c.origen === "web" ? '<span class="mant-badge soon">Desde la web</span>' : ""}${c.origen === "mecanico" ? ` <span class="mant-badge soon" data-agendada-por>Agendada por ${esc(nombrePerfilCita(c.creadoPorUid))}</span>` : ""} ${etiqueta}</div>
          <div class="meta">${esc(c.motivo || "Sin motivo especificado")} · mecánico: ${esc(c.mecanico)}</div>
        </div>
        <div class="cita-acciones">${acciones}</div>
      </div>`;
  }).join("");

  // "Llegó": abre la orden de servicio ya llena con los datos de la cita
  list.querySelectorAll('[data-action="llego"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      if (!exigeGestion("Solo el administrador o el cajero registran la llegada")) return;
      e.stopPropagation();
      await alDiaParaDecidir();   // 3.15 (Bloque 7): ¿esta cita ya tiene su orden? se decide con datos al día
      await abrirOrdenDesdeCita(Number(btn.dataset.id));
    });
  });

  list.querySelectorAll('[data-action="editar"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      if (!exigeGestion("Solo el administrador o el cajero editan una cita")) return;
      e.stopPropagation();
      await abrirModalEditarCita(Number(btn.dataset.id));
    });
  });

  list.querySelectorAll('[data-action="mover"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      if (!exigeGestion("Solo el administrador o el cajero mueven una cita")) return;
      e.stopPropagation();
      await abrirModalMoverCita(Number(btn.dataset.id));
    });
  });

  list.querySelectorAll('[data-action="ausente"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      if (!exigeGestion("Solo el administrador o el cajero marcan una ausencia")) return;
      e.stopPropagation();
      const c = await DB.get("citas", Number(btn.dataset.id));
      await DB.save("citas", { ...c, estado: "ausente", cerradaEn: Date.now() });
      markDirty();
      toast("Cita marcada como no asistida");
      renderCitasList();
      renderDashboard();
    });
  });

  list.querySelectorAll('[data-action="reabrir"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      if (!exigeGestion("Solo el administrador o el cajero reabren una cita")) return;
      e.stopPropagation();
      const c = await DB.get("citas", Number(btn.dataset.id));
      delete c.estado; delete c.cerradaEn;
      await DB.save("citas", c);
      markDirty();
      toast("Cita reabierta");
      renderCitasList();
      renderDashboard();
    });
  });

  list.querySelectorAll('[data-action="ver-orden"]').forEach(btn => {
    btn.addEventListener("click", (e) => { e.stopPropagation(); openOrder(Number(btn.dataset.orden)); });
  });

  list.querySelectorAll('[data-action="recordar"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      if (!exigeGestion("Los recordatorios los envía el administrador o el cajero")) return;
      e.stopPropagation();
      const ventanaWA = abrirVentanaWA();
      const id = Number(btn.dataset.id);
      const c = await DB.get("citas", id);
      const { label, dt } = info(c);
      const texto = `Hola ${btn.dataset.nombre}, te recordamos tu cita en ENTIMOTORS el ${label === "Hoy" || label === "Mañana" ? label.toLowerCase() : label} a las ${FechaNegocio.hora(dt)}. ¡Te esperamos!`;
      const sent = navegarWA(ventanaWA, btn.dataset.tel, texto);
      if (!sent) return;
      await DB.save("citas", { ...c, recordatorioEnviado: true });
      markDirty();
      renderCitasList();
    });
  });

  list.querySelectorAll('[data-action="eliminar"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      // solo el administrador borra: lo dice el aviso y la politica citas_admin_borra; exigeGestion() dejaba pasar tambien al cajero
      if (!esAdmin()) { bloquear("Solo el administrador elimina una cita"); return; }
      e.stopPropagation();
      const ventanaWA = btn.dataset.tel ? abrirVentanaWA() : null;
      const id = Number(btn.dataset.id);
      const c = await DB.get("citas", id);
      const { label, dt } = info(c);
      const texto = `Hola ${btn.dataset.nombre}, tu cita en ENTIMOTORS del ${label === "Hoy" || label === "Mañana" ? label.toLowerCase() : label} a las ${FechaNegocio.hora(dt)} fue cancelada. Escríbenos para reprogramarla.`;
      if (btn.dataset.tel) navegarWA(ventanaWA, btn.dataset.tel, texto);
      await DB.delete("citas", id);
      markDirty();
      toast("Cita eliminada" + (btn.dataset.tel ? " y aviso de cancelación abierto en WhatsApp" : ""));
      renderCitasList();
    });
  });

  const dueSoon = abiertas.filter(c => !c.recordatorioEnviado && info(c).diffDays <= 1 && info(c).diffDays >= 0).length;
  updateCitasBadge(dueSoon);
}

function updateCitasBadge(n) {
  const b = document.getElementById("citasBadge");
  if (n > 0) { b.style.display = "inline-block"; b.textContent = n; } else { b.style.display = "none"; }
}

let citaClienteSel = null; // clienteId cuando se elige un cliente existente
let citaEditandoId = null; // id de la cita cuando el modal está editando una existente (null = cita nueva)

/* El mismo modal sirve para crear y para editar; lo único que cambia son los
   rótulos, para que quede claro cuál de las dos cosas se está haciendo.
   "Mover" sigue existiendo aparte para el cambio rápido de fecha/hora. */
function ponerModoCita(editando) {
  document.getElementById("citaModalTitulo").textContent = editando ? "Editar cita" : "Nueva cita";
  document.getElementById("citaNombreLabel").textContent = editando ? "Nombre para esta cita" : "Nombre (si es nuevo)";
  document.getElementById("btnGuardarCita").textContent = editando ? "Guardar cambios y avisar" : "Guardar y avisar";
}

async function abrirModalEditarCita(citaId) {
  const cita = await DB.get("citas", citaId);
  if (!cita) return;
  citaEditandoId = citaId; // antes de refrescar horas: libera el hueco propio
  await refreshCitaClienteSelect();

  const cliente = cita.clienteId ? await DB.get("clientes", cita.clienteId) : null;
  citaClienteSel = cita.clienteId || null;
  document.getElementById("citaBuscarCliente").value = cliente?.nombre || "";
  renderCitaClienteChip();

  // se muestra lo que vale para ESTA cita: su propio nombre/teléfono si los
  // tiene, y si no los de la ficha del cliente.
  document.getElementById("citaNombre").value = cita.nombreTmp || cliente?.nombre || "";
  document.getElementById("citaTelefono").value = cita.telefonoTmp || cliente?.telefono || "";
  document.getElementById("citaMotivo").value = cita.motivo || "";

  // una cita vieja puede estar en el pasado; el min de "nueva cita" impediría
  // abrirla siquiera, así que aquí el mínimo es su propia fecha.
  const hoy = FechaNegocio.hoy();
  const campoFecha = document.getElementById("citaFecha");
  campoFecha.min = cita.fecha < hoy ? cita.fecha : hoy;
  campoFecha.value = cita.fecha;

  await poblarSelectMecanico("citaMecanico", cita.mecanico, cita.mecanicoId);
  await refreshCitaHoraOptions();
  const selHora = document.getElementById("citaHora");
  // si la hora actual no es uno de los huecos estándar (típico de las citas que
  // entran por la web), se agrega para no perderla al abrir el modal.
  if (cita.hora && ![...selHora.options].some(o => o.value === cita.hora)) {
    selHora.insertAdjacentHTML("afterbegin", `<option value="${esc(cita.hora)}">${esc(cita.hora)} (actual)</option>`);
  }
  selHora.value = cita.hora;

  ponerModoCita(true);
  document.getElementById("modalCita").classList.add("active");
}

function renderCitaClienteChip() {
  const wrap = document.getElementById("citaClienteChipWrap");
  wrap.innerHTML = citaClienteSel
    ? `<span class="selected-chip">Cliente existente seleccionado <button type="button" id="btnQuitarCitaClienteSel" title="Quitar selección" aria-label="Quitar cliente seleccionado">${icono("cerrar")}</button></span>`
    : "";
  document.getElementById("btnQuitarCitaClienteSel")?.addEventListener("click", () => {
    citaClienteSel = null;
    document.getElementById("citaBuscarCliente").value = "";
    renderCitaClienteChip();
  });
}

wireAutocompleteCliente(document.getElementById("citaBuscarCliente"), document.getElementById("citaBuscarClienteList"), (cliente) => {
  citaClienteSel = cliente.id;
  document.getElementById("citaNombre").value = cliente.nombre;
  document.getElementById("citaTelefono").value = cliente.telefono || "";
  renderCitaClienteChip();
});
document.getElementById("citaBuscarCliente").addEventListener("input", () => { citaClienteSel = null; renderCitaClienteChip(); });

async function refreshCitaClienteSelect() {
  await poblarSelectMecanico("citaMecanico");
}

document.getElementById("btnNuevaCita").addEventListener("click", async () => {
  await refreshCitaClienteSelect();
  citaEditandoId = null;
  ponerModoCita(false);
  citaClienteSel = null;
  document.getElementById("citaBuscarCliente").value = "";
  renderCitaClienteChip();
  ["citaNombre", "citaTelefono", "citaFecha", "citaMotivo"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("citaFecha").min = FechaNegocio.hoy(); // evita agendar por error en una fecha ya pasada
  await refreshCitaHoraOptions();
  document.getElementById("modalCita").classList.add("active");
});
document.getElementById("btnCancelarCita").addEventListener("click", () => {
  citaEditandoId = null;
  ponerModoCita(false);
  document.getElementById("modalCita").classList.remove("active");
});

alHacerClicUnaVez(document.getElementById("btnGuardarCita"), async () => {
  const fecha = document.getElementById("citaFecha").value;
  const hora = document.getElementById("citaHora").value;
  const motivo = document.getElementById("citaMotivo").value.trim();
  const { mecanico, mecanicoId } = asignacionDesdeSelect("citaMecanico");
  if (!fecha) { toast("Elige una fecha", "off"); return; }
  if (!hora) { toast("Elige una hora disponible", "off"); return; }

  /* El nombre y el teléfono que se usan son SIEMPRE los que quedaron escritos
     en el formulario. El autocompletado los rellena, pero editarlos no
     deselecciona al cliente (y no debe: la cita tiene que seguir ligada a él),
     así que lo visible es lo que manda. */
  const nombreEscrito = document.getElementById("citaNombre").value.trim();
  const telefonoEscrito = document.getElementById("citaTelefono").value.trim();
  const clienteId = citaClienteSel || null;
  if (!clienteId && !nombreEscrito) { toast("Falta el nombre del cliente", "off"); return; }

  /* UNA sola ventana de WhatsApp por gesto, y va al CLIENTE.

     Antes se abrían dos (mecánico primero, cliente después). En iPhone el
     navegador solo concede una ventana por gesto: la del mecánico se quedaba
     con el único cupo y la del cliente se bloqueaba en silencio, así que el
     taller terminaba viendo el WhatsApp del propio mecánico en lugar del
     número de la cita. El aviso al mecánico sale del flujo de citas; se hará
     dentro de la app cuando existan perfiles y notificaciones. */
  const ventanaWACliente = (toWaDigits(telefonoEscrito) || clienteId) ? abrirVentanaWA() : null;

  const editandoId = citaEditandoId;
  if (!(await checkCitaConflicto(fecha, hora, mecanico, editandoId))) { ventanaWACliente?.close(); return; }

  const clienteGuardado = clienteId ? await DB.get("clientes", clienteId) : null;
  const nombreCliente = nombreEscrito || clienteGuardado?.nombre || "Cliente";
  const telefonoCliente = telefonoEscrito || (clienteGuardado?.telefono || "");

  /* nombreTmp y telefonoTmp guardan el dato SOLO cuando difiere del de la
     ficha. Así una cita sin corregir sigue al dato actual del cliente (si
     mañana cambia de número, el recordatorio va al nuevo), y una cita
     corregida a mano conserva el suyo — sin tocar la ficha del cliente, que
     nunca se escribe desde aquí. */
  const telefonoTmp = (clienteGuardado && telefonoEscrito === (clienteGuardado.telefono || "").trim())
    ? "" : telefonoEscrito;
  const nombreTmp = (clienteGuardado && nombreEscrito === (clienteGuardado.nombre || "").trim())
    ? "" : nombreEscrito;

  let id = editandoId;
  const citaPrevia = editandoId ? await DB.get("citas", editandoId) : null;
  if (citaPrevia) {
    // se conserva todo lo que este modal no edita: estado, origen, creadoEn,
    // reprogramaciones, el vínculo con la orden, el aviso ya registrado...
    const cambioDeHorario = citaPrevia.fecha !== fecha || citaPrevia.hora !== hora;
    await DB.save("citas", {
      ...citaPrevia, clienteId, nombreTmp, telefonoTmp, fecha, hora, motivo, mecanico,
      /* Si el mecánico no cambió, se respeta el id que ya tuviera: editar el
         motivo de una cita no puede desasignarla ni inventarle un uuid. */
      mecanicoId: mecanico === citaPrevia.mecanico ? (citaPrevia.mecanicoId ?? null) : mecanicoId,
      // si se corrió la cita, el recordatorio anterior ya no sirve
      recordatorioEnviado: cambioDeHorario ? false : citaPrevia.recordatorioEnviado,
    });
  } else {
    id = await DB.save("citas", { clienteId, nombreTmp, telefonoTmp, fecha, hora, motivo, mecanico, mecanicoId, origen: "interna", recordatorioEnviado: false, creadoEn: Date.now() });
  }
  markDirty();
  document.getElementById("modalCita").classList.remove("active");
  citaEditandoId = null;
  ponerModoCita(false);
  toast(citaPrevia ? "Cita actualizada" : "Cita guardada");

  /* Aviso al cliente. El envío 100% automático (sin que nadie toque "enviar"
     dentro de WhatsApp) requiere WhatsApp Business API con un backend propio —
     ENTIMOTORS no lo tiene todavía (ver comentario al inicio del archivo).
     Esto abre WhatsApp con el mensaje ya escrito, así que el estado que se
     guarda es "abierto", nunca "enviado". */
  const fechaLegible = FechaNegocio.dia(fecha, { day: "numeric", month: "long" });
  const textoCliente = citaPrevia
    ? `Hola ${nombreCliente}, actualizamos tu cita en ENTIMOTORS: queda para el ${fechaLegible} a las ${hora}. ¡Te esperamos!`
    : `Hola ${nombreCliente}, tu cita en ENTIMOTORS quedó registrada para el ${fechaLegible} a las ${hora}. ¡Te esperamos!`;
  let avisoClienteWA;
  if (toWaDigits(telefonoCliente)) {
    navegarWA(ventanaWACliente, telefonoCliente, textoCliente);
    avisoClienteWA = { estado: "abierto", en: Date.now() };
  } else {
    ventanaWACliente?.close();
    avisoClienteWA = { estado: "no-disponible", en: null };
    toast("El cliente no tiene un teléfono válido — no se pudo abrir la confirmación por WhatsApp", "off");
  }
  await DB.save("citas", { ...(await DB.get("citas", id)), avisoClienteWA });
  markDirty();

  renderCitasList();
});

/* ================= CLIENTES ================= */
function mantStatus(moto) {
  if (!moto?.mantenimiento?.fecha) return { cls: "none", label: "Sin programar" };
  const fecha = moto.mantenimiento.fecha;
  if (!FechaNegocio.esDia(fecha)) return { cls: "none", label: "Sin programar" };
  const diffDays = FechaNegocio.diferenciaDias(FechaNegocio.hoy(), fecha);
  if (diffDays < 0) return { cls: "due", label: `Venció (${FechaNegocio.dia(fecha)})` };
  if (diffDays === 0) return { cls: "due", label: "Hoy" };
  if (diffDays <= 7) return { cls: "soon", label: `En ${diffDays}d` };
  return { cls: "ok", label: FechaNegocio.dia(fecha) };
}

/* ---- clientes duplicados: mismo nombre + mismo teléfono ---- */
function dupKey(nombre, telefono) {
  return `${(nombre || "").trim().toLowerCase()}|${(telefono || "").replace(/\D/g, "")}`;
}
function findDuplicateGroups(clientes) {
  const groups = {};
  for (const c of clientes) {
    const k = dupKey(c.nombre, c.telefono);
    if (!k.replace("|", "")) continue;
    (groups[k] = groups[k] || []).push(c);
  }
  return Object.values(groups).filter(g => g.length > 1).map(g => g.sort((a, b) => a.id - b.id));
}
async function checkDuplicateBeforeCreate(nombre, telefono) {
  if (!telefono) return true;
  const clientes = await DB.getAll("clientes");
  const key = dupKey(nombre, telefono);
  const match = clientes.find(c => dupKey(c.nombre, c.telefono) === key);
  if (!match) return true;
  // 3.15 (Checkpoint 8A): botones con su significado literal (antes «Cancelar para elegir el existente» no elegía nada)
  return showConfirm(`Ya existe un cliente "${match.nombre}" con ese mismo nombre y teléfono. ¿Crear otro registro igual de todas formas?\n\nSi es la misma persona, elige «No crear» y búscalo en la lista.`, { titulo: "Posible cliente duplicado", textoOk: "Crear de todas formas", textoCancelar: "No crear" });
}

/* 3.15 (Checkpoint 8A) · ¿Ese nombre (y teléfono) ya es un cliente? Coincidencias para que la PERSONA decida — nunca se une ni se crea
   solo, y un nombre igual NO prueba que sea la misma persona (homónimos). Orden: mismo teléfono › mismo nombre › nombre parecido. */
const normalizarNombre = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9ñ ]/g, " ").replace(/\s+/g, " ").trim();
const soloDigitos = (t) => String(t || "").replace(/\D/g, "");
function distanciaEdicion(a, b) {
  if (Math.abs(a.length - b.length) > 2) return 3;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
async function buscarCoincidencias(nombre, telefono) {
  const n = normalizarNombre(nombre), tel = soloDigitos(telefono);
  if (!n && tel.length < 7) return [];
  const out = [];
  for (const c of await DB.getAll("clientes")) {
    if (c.deletedAt || c.deleted_at) continue;
    const cn = normalizarNombre(c.nombre), ct = soloDigitos(c.telefono);
    let razon = null, peso = 0;
    if (tel.length >= 7 && ct === tel) { razon = "mismo teléfono"; peso = 3; }
    else if (n && cn === n) { razon = "mismo nombre"; peso = 2; }
    else if (n && cn && n.length >= 4 && (cn.startsWith(n + " ") || n.startsWith(cn + " ") || (n.length >= 5 && distanciaEdicion(n, cn) <= 2))) { razon = "nombre parecido"; peso = 1; }
    if (razon) out.push({ cliente: c, razon, peso });
  }
  return out.sort((a, b) => b.peso - a.peso || String(a.cliente.nombre).localeCompare(String(b.cliente.nombre))).slice(0, 8);
}
/* Pregunta y resuelve: {accion:"existente", cliente} | {accion:"nuevo"} | {accion:"sin-registrar"} | {accion:"cancelar"}.
   preguntarSiNoHay=false: sin coincidencias no molesta (p. ej. el formulario de crédito ya es «cliente nuevo»).
   permitirSinRegistrar: ofrece seguir solo con el nombre (venta rápida / crédito desde la venta). Cancelar NO toca el formulario. */
async function decidirCliente({ nombre, telefono = "", permitirSinRegistrar = false, preguntarSiNoHay = false, contexto = "" }) {
  const coincidencias = await buscarCoincidencias(nombre, telefono);
  if (!coincidencias.length && !preguntarSiNoHay) return { accion: "nuevo" };
  return new Promise((resolve) => {
    const modal = document.getElementById("modalCoincidencias"), lista = document.getElementById("coincLista");
    document.getElementById("coincTitulo").textContent = coincidencias.length ? "¿Es un cliente que ya tienes?" : `«${nombre}» no está registrado`;
    document.getElementById("coincMensaje").textContent = coincidencias.length
      ? `Para «${nombre}»${telefono ? ` (${telefono})` : ""} hay ${coincidencias.length === 1 ? "un cliente parecido" : coincidencias.length + " clientes parecidos"}. Si es la misma persona, úsalo; un nombre igual no siempre es la misma persona.`
      : (contexto || "Puedes registrarlo como cliente o seguir solo con el nombre.");
    lista.innerHTML = "";
    const fin = (r) => { modal.classList.remove("active"); ["btnCoincCancelar", "btnCoincSinRegistrar", "btnCoincNuevo"].forEach((id) => { const b = document.getElementById(id); b.replaceWith(b.cloneNode(true)); }); resolve(r); };
    for (const k of coincidencias) {
      const b = document.createElement("button"); b.type = "button"; b.className = "btn ghost"; b.style.textAlign = "left"; b.dataset.clienteId = k.cliente.id;
      b.textContent = `Usar este cliente: ${k.cliente.nombre}${k.cliente.telefono ? " · " + k.cliente.telefono : ""} (${k.razon})`;
      b.addEventListener("click", () => fin({ accion: "existente", cliente: k.cliente }));
      lista.appendChild(b);
    }
    document.getElementById("btnCoincSinRegistrar").style.display = permitirSinRegistrar ? "" : "none";
    document.getElementById("btnCoincNuevo").textContent = `Crear cliente nuevo «${nombre}»`;
    document.getElementById("btnCoincCancelar").addEventListener("click", () => fin({ accion: "cancelar" }));
    document.getElementById("btnCoincSinRegistrar").addEventListener("click", () => fin({ accion: "sin-registrar" }));
    document.getElementById("btnCoincNuevo").addEventListener("click", () => fin({ accion: "nuevo" }));
    modal.classList.add("active");
  });
}
async function mergeClientes(duplicateId, keepId) {
  const [motos, ordenes, citas] = await Promise.all([DB.getAll("motos"), DB.getAll("ordenes"), DB.getAll("citas")]);
  for (const m of motos.filter(x => x.clienteId === duplicateId)) { m.clienteId = keepId; await DB.save("motos", m); }
  for (const o of ordenes.filter(x => x.clienteId === duplicateId)) { o.clienteId = keepId; await DB.save("ordenes", o); }
  for (const c of citas.filter(x => x.clienteId === duplicateId)) { c.clienteId = keepId; await DB.save("citas", c); }
  await DB.delete("clientes", duplicateId);
  markDirty();
}

let clientesFiltro = null; // null | "motos" | "mantenimiento"

async function renderClientes() {
  const [clientesAll, motos] = await Promise.all([DB.getAll("clientes"), DB.getAll("motos")]);
  const dupGroups = findDuplicateGroups(clientesAll);
  const dupOf = {}; // clienteId -> id del registro que se conserva
  dupGroups.forEach(g => g.slice(1).forEach(c => { dupOf[c.id] = g[0].id; }));

  const primeraMotoDe = indicePor(motos, "clienteId");
  const conMantPorCliente = new Set(motos.filter(m => m.clienteId != null && ["due", "soon"].includes(mantStatus(m).cls)).map(m => m.clienteId));
  const conMoto = clientesAll.filter(c => primeraMotoDe.has(c.id));
  const conMantenimiento = clientesAll.filter(c => conMantPorCliente.has(c.id));

  renderWidgetRow("clientesWidgetRow", [
    { ic: "usuarios", val: clientesAll.length, lbl: "Clientes", active: clientesFiltro === null, onClick: () => { clientesFiltro = null; renderClientes(); } },
    { ic: "moto", val: motos.length, lbl: "Motos", active: clientesFiltro === "motos", onClick: () => { clientesFiltro = clientesFiltro === "motos" ? null : "motos"; renderClientes(); } },
    { ic: "mantenimiento", val: countMantenimientos(motos), lbl: "Mantenimiento próximo", active: clientesFiltro === "mantenimiento", onClick: () => { clientesFiltro = clientesFiltro === "mantenimiento" ? null : "mantenimiento"; renderClientes(); } },
  ]);

  let clientes = clientesAll;
  if (clientesFiltro === "motos") clientes = conMoto;
  else if (clientesFiltro === "mantenimiento") clientes = conMantenimiento;

  const body = document.getElementById("clientesBody");
  document.getElementById("clientesEmpty").style.display = clientesAll.length ? "none" : "block";
  if (clientesFiltro && !clientes.length) {
    body.innerHTML = `<tr><td colspan="8" style="color:var(--text-faint); text-align:center; padding:1.5rem 0;">Ningún cliente coincide con este filtro.</td></tr>`;
    return;
  }
  const totalClientes = clientes.length;
  body.innerHTML = clientes.slice(0, limiteLista("clientes")).map(c => {   // 3.15 (Bloque 7): por tramos (ver verMasLista)
    const m = primeraMotoDe.get(c.id);
    const st = mantStatus(m);
    const isDup = dupOf[c.id] != null;
    return `<tr class="cliente-row" data-id="${c.id}" style="cursor:pointer;">
      <td>${m?.foto ? `<img class="thumb-sm" src="${m.foto}" loading="lazy" decoding="async" alt="">` : ""}</td>
      <td>${esc(c.nombre)} ${isDup ? '<span class="mant-badge due">Posible duplicado</span>' : ""}</td>
      <td>${esc(c.telefono || "—")}</td>
      <td>${m && (m.marca || m.modelo) ? esc((m.marca + " " + m.modelo).trim()) : "—"}</td>
      <td>${esc(m?.placa || "—")}</td>
      <td class="num">${m?.km ?? "—"}</td>
      <td><span class="mant-badge ${st.cls}">${st.label}${m?.mantenimiento?.tipo ? ` · ${esc(m.mantenimiento.tipo)}` : ""}</span></td>
      <td style="display:flex; gap:0.35rem; flex-wrap:wrap;">
        ${m?.mantenimiento?.fecha ? `<button class="btn wa small" data-action="recordar-mant" data-moto="${m.id}" data-cliente="${c.id}">${m.mantenimiento.recordatorioEnviado ? "Enviado ✓" : "Recordar"}</button>` : ""}
        ${isDup ? `<button class="btn small" data-action="unir" data-id="${c.id}" data-keep="${dupOf[c.id]}">Unir</button>` : ""}
        <button type="button" class="btn ghost small danger" data-action="eliminar-cliente" data-id="${c.id}" title="Eliminar cliente" aria-label="Eliminar cliente">🗑</button>
      </td>
    </tr>`;
  }).join("") + verMasLista("clientes", totalClientes, { columnas: 8 });
  conectarVerMas(body, "clientes", renderClientes);

  body.querySelectorAll('[data-action="recordar-mant"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const ventanaWA = abrirVentanaWA();
      const moto = await DB.get("motos", Number(btn.dataset.moto));
      const cliente = await DB.get("clientes", Number(btn.dataset.cliente));
      const fecha = FechaNegocio.dia(moto.mantenimiento.fecha);
      const texto = `Hola ${cliente.nombre}, tu ${moto.marca} ${moto.modelo} tiene programado "${moto.mantenimiento.tipo || "mantenimiento"}" para el ${fecha}. ¿Agendamos tu cita?`;
      const sent = navegarWA(ventanaWA, cliente.telefono, texto);
      if (!sent) return;
      moto.mantenimiento.recordatorioEnviado = true;
      await DB.save("motos", moto);
      markDirty();
      renderClientes();
    });
  });

  body.querySelectorAll('[data-action="unir"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      await mergeClientes(Number(btn.dataset.id), Number(btn.dataset.keep));
      toast("Clientes unidos");
      renderClientes();
    });
  });

  body.querySelectorAll('[data-action="eliminar-cliente"]').forEach(btn => {
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const id = Number(btn.dataset.id);
      const tieneOrdenes = (await DB.getAll("ordenes")).some(o => o.clienteId === id);
      const aviso = tieneOrdenes ? "Este cliente tiene órdenes registradas — se conservarán, pero quedarán sin cliente asociado. " : "";
      if (!(await showConfirm(`${aviso}¿Eliminar este cliente y sus motos?`, { titulo: "Eliminar cliente", textoOk: "Eliminar" }))) return;
      const motosDelCliente = (await DB.getAll("motos")).filter(m => m.clienteId === id);
      for (const m of motosDelCliente) await DB.delete("motos", m.id);
      await DB.delete("clientes", id);
      markDirty();
      toast("Cliente eliminado");
      renderClientes();
    });
  });

  body.querySelectorAll(".cliente-row").forEach(row => {
    row.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      openClienteDetalle(Number(row.dataset.id));
    });
  });
}

let clienteDetalleId = null; // cliente cuya ficha está abierta, para saber a quién editar

async function openClienteDetalle(id) {
  if (esMecanicoCuenta()) { bloquear("La ficha del cliente es del administrador"); return; }
  const cliente = await DB.get("clientes", id);
  if (!cliente) return;
  clienteDetalleId = id;
  const [motos, ordenes, citas] = await Promise.all([DB.getAll("motos"), DB.getAll("ordenes"), DB.getAll("citas")]);
  const susMotos = motos.filter(m => m.clienteId === id);
  const susOrdenes = ordenes.filter(o => o.clienteId === id).sort((a, b) => b.id - a.id);
  const susCitas = citas.filter(c => c.clienteId === id);

  document.getElementById("clienteDetalleTitulo").textContent = cliente.nombre;
  document.getElementById("clienteDetalleSub").textContent = cliente.telefono || "Sin teléfono registrado";

  document.getElementById("clienteDetalleMotos").innerHTML = susMotos.length ? susMotos.map(m => `
    <div class="card" style="margin-bottom:0.6rem; display:flex; gap:0.8rem; align-items:center; flex-wrap:wrap;">
      ${m.foto ? `<img class="thumb-sm" src="${m.foto}" style="width:44px;height:44px;" loading="lazy" decoding="async" alt="">` : ""}
      <div style="flex:1 1 160px;">
        <b>${esc(m.marca)} ${esc(m.modelo)}</b> · placa ${esc(m.placa || "s/p")} · ${m.km || 0} km
        <div class="mant-badge ${mantStatus(m).cls}" style="display:inline-block; margin-top:0.3rem;">${mantStatus(m).label}</div>
      </div>
      <button type="button" class="btn small seguir-mant-btn" data-moto-id="${m.id}">Dar seguimiento</button>
      <button type="button" class="btn ghost small editar-moto-btn" data-moto-id="${m.id}" title="Editar datos de la moto">✏️</button>
    </div>`).join("") : `<p class="hint" style="margin:0;">Sin motos registradas.</p>`;
  document.querySelectorAll("#clienteDetalleMotos .seguir-mant-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      const moto = susMotos.find(m => m.id === Number(btn.dataset.motoId));
      abrirNuevaOrdenParaMoto(cliente, moto);
    });
  });
  document.querySelectorAll("#clienteDetalleMotos .editar-moto-btn").forEach(btn => {
    btn.addEventListener("click", () => abrirModalEditarMoto(Number(btn.dataset.motoId)));
  });

  document.getElementById("clienteDetalleOrdenes").innerHTML = susOrdenes.length ? susOrdenes.map(o => {
    const total = (o.items || []).reduce((s, it) => s + it.cantidad * it.precio, 0);
    return `<div class="order-row" data-id="${o.id}" style="cursor:pointer;">
      <span class="pill ${o.estado}">${STAGES.find(s => s.key === o.estado)?.label ?? o.estado}</span>
      <div class="order-info"><div class="moto">Orden #${o.id}</div><div class="meta">${FechaNegocio.fecha(o.creadoEn)}</div></div>
      <span class="amount">${money(total)}</span>
    </div>`;
  }).join("") : `<p class="hint" style="margin:0;">Sin órdenes todavía.</p>`;
  document.querySelectorAll("#clienteDetalleOrdenes .order-row").forEach(row => {
    row.addEventListener("click", () => {
      document.getElementById("modalClienteDetalle").classList.remove("active");
      openOrder(Number(row.dataset.id));
      showView("detalle");
    });
  });

  document.getElementById("clienteDetalleCitas").innerHTML = susCitas.length
    ? susCitas.map(c => `<div class="hint cita-mini-row" data-id="${c.id}" style="margin:0 0 0.3rem; cursor:pointer; text-decoration:underline; text-underline-offset:2px;">${c.fecha} ${c.hora} — ${esc(c.motivo || "sin motivo")}</div>`).join("")
    : `<p class="hint" style="margin:0;">Sin citas registradas.</p>`;
  document.querySelectorAll("#clienteDetalleCitas .cita-mini-row").forEach(row => {
    row.addEventListener("click", () => irACitaDesdeClienteDetalle(Number(row.dataset.id)));
  });

  document.getElementById("modalClienteDetalle").classList.add("active");
}

/* ---- editar un cliente ya registrado ----
   El nombre y el teléfono del cliente están copiados dentro de cada crédito y
   de cada venta (para que la factura y el ticket se puedan imprimir sin volver
   a consultar la base). Si solo cambiáramos la ficha del cliente, esos
   documentos seguirían con el dato viejo — y peor: el recordatorio de cobro por
   WhatsApp de un crédito seguiría marcando al teléfono anterior. Por eso al
   guardar se actualizan también esas copias. */
let clienteEnEdicion = null;

async function propagarCambioCliente(clienteId, nombre, telefono) {
  // SYNC-7B: en modo nube ventas y créditos son registros financieros inmutables (el nombre queda como se facturó)
  if (finanzasNube()) return 0;
  let tocados = 0;
  for (const cred of (await DB.getAll("creditos")).filter(c => c.clienteId === clienteId)) {
    if (cred.clienteNombre === nombre && cred.clienteTelefono === telefono) continue;
    cred.clienteNombre = nombre;
    cred.clienteTelefono = telefono;
    await DB.save("creditos", cred);
    tocados++;
  }
  for (const v of (await DB.getAll("ventas_rapidas")).filter(x => x.clienteId === clienteId)) {
    if (v.clienteNombre === nombre) continue;
    v.clienteNombre = nombre;
    await DB.save("ventas_rapidas", v);
    tocados++;
  }
  return tocados;
}

async function abrirModalEditarCliente(clienteId) {
  const cliente = await DB.get("clientes", clienteId);
  if (!cliente) return;
  clienteEnEdicion = cliente;
  document.getElementById("editClienteNombre").value = cliente.nombre || "";
  document.getElementById("editClienteTelefono").value = cliente.telefono || "";

  const creditosAbiertos = (await DB.getAll("creditos")).filter(c => c.clienteId === clienteId && !c.anulado && c.saldo > 0.01).length;
  const aviso = document.getElementById("editClienteAviso");
  if (creditosAbiertos) {
    aviso.textContent = `Este cliente tiene ${creditosAbiertos} crédito${creditosAbiertos === 1 ? "" : "s"} pendiente${creditosAbiertos === 1 ? "" : "s"}: el cambio también se aplicará a esa${creditosAbiertos === 1 ? "" : "s"} factura${creditosAbiertos === 1 ? "" : "s"}.`;
    aviso.style.display = "block";
  } else aviso.style.display = "none";

  document.getElementById("modalEditarCliente").classList.add("active");
  setTimeout(() => document.getElementById("editClienteNombre").focus(), 50);
}

document.getElementById("btnEditarCliente").addEventListener("click", () => {
  if (clienteDetalleId) abrirModalEditarCliente(clienteDetalleId);
});
document.getElementById("btnCancelarEditarCliente").addEventListener("click", () => {
  clienteEnEdicion = null;
  document.getElementById("modalEditarCliente").classList.remove("active");
});

alHacerClicUnaVez(document.getElementById("btnGuardarEditarCliente"), async () => {
  const cliente = clienteEnEdicion;
  if (!cliente) return;
  const nombre = document.getElementById("editClienteNombre").value.trim();
  const telefono = document.getElementById("editClienteTelefono").value.trim();
  if (!nombre) { toast("El nombre no puede quedar vacío", "off"); return; }

  await DB.save("clientes", { ...cliente, nombre, telefono });
  const tocados = await propagarCambioCliente(cliente.id, nombre, telefono);
  markDirty();

  clienteEnEdicion = null;
  document.getElementById("modalEditarCliente").classList.remove("active");
  toast(tocados ? `Datos actualizados (también en ${tocados} documento${tocados === 1 ? "" : "s"})` : "Datos actualizados");
  await renderClientes();
  await openClienteDetalle(cliente.id);
});

/* ---- editar una moto ya registrada ---- */
let motoEnEdicion = null;

async function abrirModalEditarMoto(motoId) {
  const moto = await DB.get("motos", motoId);
  if (!moto) return;
  motoEnEdicion = moto;
  document.getElementById("editMotoMarca").value = moto.marca || "";
  document.getElementById("editMotoModelo").value = moto.modelo || "";
  document.getElementById("editMotoCilindraje").value = moto.cilindraje || "";
  document.getElementById("editMotoPlaca").value = moto.placa || "";
  document.getElementById("editMotoKm").value = moto.km ?? 0;
  document.getElementById("editMotoFoto").value = "";
  document.getElementById("editMotoMantFecha").value = moto.mantenimiento?.fecha || "";
  document.getElementById("editMotoMantTipo").value = moto.mantenimiento?.tipo || "";
  document.getElementById("modalEditarMoto").classList.add("active");
}

document.getElementById("btnCancelarEditarMoto").addEventListener("click", () => {
  motoEnEdicion = null;
  document.getElementById("modalEditarMoto").classList.remove("active");
});

alHacerClicUnaVez(document.getElementById("btnGuardarEditarMoto"), async () => {
  const moto = motoEnEdicion;
  if (!moto) return;
  const fotoFile = document.getElementById("editMotoFoto").files[0];
  const mantFecha = document.getElementById("editMotoMantFecha").value;
  const mantTipo = document.getElementById("editMotoMantTipo").value.trim();

  const actualizada = {
    ...moto,
    marca: document.getElementById("editMotoMarca").value.trim(),
    modelo: document.getElementById("editMotoModelo").value.trim(),
    cilindraje: document.getElementById("editMotoCilindraje").value.trim(),
    placa: document.getElementById("editMotoPlaca").value.trim(),
    km: leerKm("editMotoKm"),
    // solo se reemplaza la foto si se eligió una nueva
    foto: fotoFile ? await fotoLocal(fotoFile) : moto.foto,
    mantenimiento: mantFecha
      // si se cambia la fecha del mantenimiento hay que volver a avisar, así que
      // el recordatorio se reinicia; si la fecha es la misma, se respeta.
      ? { fecha: mantFecha, tipo: mantTipo, recordatorioEnviado: mantFecha === moto.mantenimiento?.fecha ? !!moto.mantenimiento?.recordatorioEnviado : false }
      : null,
  };
  await DB.save("motos", actualizada);
  markDirty();

  motoEnEdicion = null;
  document.getElementById("modalEditarMoto").classList.remove("active");
  toast("Moto actualizada");
  await renderClientes();
  renderDashboard();
  await openClienteDetalle(moto.clienteId);
});

function abrirNuevaOrdenParaMoto(cliente, moto) {
  document.getElementById("modalClienteDetalle").classList.remove("active");
  document.getElementById("btnNuevaOrden").click();
  ordenClienteSel = { clienteId: cliente.id, motoId: moto?.id || null };
  document.getElementById("ordenBuscarCliente").value = cliente.nombre;
  document.getElementById("ordenNombre").value = cliente.nombre;
  document.getElementById("ordenTelefono").value = cliente.telefono || "";
  document.getElementById("ordenPlaca").value = moto?.placa || "";
  document.getElementById("ordenMarca").value = moto?.marca || "";
  document.getElementById("ordenModelo").value = moto?.modelo || "";
  document.getElementById("ordenKm").value = moto?.km || 0;
  renderOrdenClienteChip();
}

async function irACitaDesdeClienteDetalle(citaId) {
  document.getElementById("modalClienteDetalle").classList.remove("active");
  citasFiltro = null;
  showView("citas");
  await renderCitasList();
  const row = document.querySelector(`.cita-row[data-id="${citaId}"]`);
  if (!row) { toast("Esa cita ya no existe", "off"); return; }
  row.scrollIntoView({ behavior: "smooth", block: "center" });
  row.classList.add("flash-highlight");
  setTimeout(() => row.classList.remove("flash-highlight"), 1800);
}

document.getElementById("btnNuevoCliente").addEventListener("click", () => {
  ["clienteNombre", "clienteTelefono", "clienteMarca", "clienteModelo", "clienteCilindraje", "clientePlaca", "clienteKm", "clienteMantFecha", "clienteMantTipo"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("clienteFoto").value = "";
  document.getElementById("modalCliente").classList.add("active");
});
document.getElementById("btnEmptyNuevoCliente").addEventListener("click", () => document.getElementById("btnNuevoCliente").click());
document.getElementById("btnCancelarCliente").addEventListener("click", () => document.getElementById("modalCliente").classList.remove("active"));
document.getElementById("btnCerrarClienteDetalle").addEventListener("click", () => document.getElementById("modalClienteDetalle").classList.remove("active"));
alHacerClicUnaVez(document.getElementById("btnGuardarCliente"), async () => {
  const nombre = document.getElementById("clienteNombre").value.trim();
  const telefono = document.getElementById("clienteTelefono").value.trim();
  if (!nombre) { toast("Falta el nombre", "off"); return; }
  if (!(await checkDuplicateBeforeCreate(nombre, telefono))) return;
  const clienteId = await DB.save("clientes", { nombre, telefono });
  markDirty();

  const fotoFile = document.getElementById("clienteFoto").files[0];
  const foto = fotoFile ? await fotoLocal(fotoFile) : null;
  const mantFecha = document.getElementById("clienteMantFecha").value;

  await DB.save("motos", {
    clienteId,
    marca: document.getElementById("clienteMarca").value.trim(),
    modelo: document.getElementById("clienteModelo").value.trim(),
    cilindraje: document.getElementById("clienteCilindraje").value.trim(),
    placa: document.getElementById("clientePlaca").value.trim(),
    km: leerKm("clienteKm"),
    foto,
    mantenimiento: mantFecha ? { fecha: mantFecha, tipo: document.getElementById("clienteMantTipo").value.trim(), recordatorioEnviado: false } : null,
  });
  markDirty();
  document.getElementById("modalCliente").classList.remove("active");
  toast("Cliente y moto guardados");
  renderClientes();
});

/* ================= INVENTARIO ================= */
let inventarioFiltro = null; // null | "stockBajo"

/* 3.17 · entradas de mercancía que esperan la señal. La existencia local es SIEMPRE la de la nube (aquí nunca se suma), pero lo que
   llegó y ya está en la cola se ve como «+N pendiente» y el TPV lo cuenta como disponible: la venta sin conexión ya la acepta la nube
   (a lo sumo queda en revisión). Clave: uid del repuesto en la nube. Lo rechazado no cuenta. */
async function entradasPendientes() {
  const m = new Map();
  if (!finanzasNube() || !syncBd) return m;
  let ops = [];
  try { ops = await syncBd.outbox.todos(); } catch (e) { return m; }
  for (const o of ops) {
    if (o.rpc !== "registrar_entrada_stock" || o.estado === "rejected" || !o.params?.p_inventario_id) continue;
    const n = Number(o.params.p_cantidad) || 0;
    if (n > 0) m.set(o.params.p_inventario_id, (m.get(o.params.p_inventario_id) || 0) + n);
  }
  return m;
}
const pendienteDe = (pend, r) => (r && r.uid && pend.get(r.uid)) || 0;
function marcaEntradaPendiente(n) { return n > 0 ? ` <span class="entrada-pend" data-entrada-pendiente title="Entrada guardada sin señal: se sube sola">+${n} pendiente</span>` : ""; }
async function renderInventario() {
  const [invAll, pend] = await Promise.all([DB.getAll("inventario"), entradasPendientes()]);
  const stockBajo = invAll.filter(r => r.cantidad <= (r.stockMinimo ?? 3));
  const valorTotal = invAll.reduce((s, r) => s + r.cantidad * r.precio, 0);

  renderWidgetRow("inventarioWidgetRow", [
    { ic: "inventario", val: invAll.length, lbl: "Repuestos", active: inventarioFiltro === null, onClick: () => { inventarioFiltro = null; renderInventario(); } },
    { ic: "stock-bajo", val: stockBajo.length, lbl: "Stock bajo", active: inventarioFiltro === "stockBajo", onClick: () => { inventarioFiltro = inventarioFiltro === "stockBajo" ? null : "stockBajo"; renderInventario(); } },
    { ic: "billete", val: money(valorTotal), lbl: "Valor en inventario" },
  ]);

  const inv = inventarioFiltro === "stockBajo" ? stockBajo : invAll;

  const body = document.getElementById("inventarioBody");
  document.getElementById("inventarioEmpty").style.display = invAll.length ? "none" : "block";
  if (inventarioFiltro && !inv.length) {
    body.innerHTML = `<tr><td colspan="6" style="color:var(--text-faint); text-align:center; padding:1.5rem 0;">Ningún repuesto coincide con este filtro.</td></tr>`;
    return;
  }
  body.innerHTML = inv.map(r => `
    <tr class="rep-row" data-id="${r.id}">
      <td style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">${r.foto ? `<img class="thumb-sm" src="${r.foto}" loading="lazy" decoding="async" alt="">` : ""}${esc(r.nombre)}</td>
      <td style="cursor:pointer;">${esc(r.modelo || "Todos")}</td>
      <td class="num" style="cursor:pointer;">${r.cantidad}${r.requiereRevision ? ` <span title="Stock negativo por una venta sin conexión: revisar">⚠</span>` : ""}${marcaEntradaPendiente(pendienteDe(pend, r))}</td>
      <td class="num" style="cursor:pointer;">${money(r.precio)}</td>
      <td class="no-abrir"><label style="display:flex; align-items:center; gap:0.4rem; cursor:pointer; margin:0;"><input type="checkbox" class="chk-publicar" data-id="${r.id}" ${r.publicarEnWeb ? "checked" : ""} style="width:1.05rem; height:1.05rem; margin:0; accent-color:var(--red);"></label></td>
      <td class="no-abrir">${puedeDarEntrada() ? `<div class="acciones-renglon"><button type="button" class="btn small btn-entrada" data-id="${r.id}">＋ Entrada</button></div>` : ""}</td>
    </tr>`).join("");

  body.querySelectorAll(".rep-row td:not(.no-abrir)").forEach(td => {
    td.addEventListener("click", () => openRepuestoDetalle(Number(td.closest("tr").dataset.id)));
  });
  body.querySelectorAll(".btn-entrada").forEach(btn => btn.addEventListener("click", () => abrirEntrada(Number(btn.dataset.id))));
  body.querySelectorAll(".chk-publicar").forEach(chk => {
    chk.addEventListener("click", (e) => e.stopPropagation());
    chk.addEventListener("change", async () => {
      const r = await DB.get("inventario", Number(chk.dataset.id));
      r.publicarEnWeb = chk.checked;
      await DB.save("inventario", r);
      markDirty();
      toast(chk.checked ? `"${r.nombre}" ahora se muestra en la web` : `"${r.nombre}" ya no se muestra en la web`);
    });
  });
}

async function refreshCategoriaSelect(selected) {
  const cats = await DB.getAll("categorias_inv");
  const sel = document.getElementById("repuestoCategoria");
  sel.innerHTML = `<option value="">Sin categoría</option>` + cats.map(c => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
  sel.value = selected ?? "";
}

let repDetalleActualId = null;
async function openRepuestoDetalle(id) {
  const r = await DB.get("inventario", id);
  if (!r) return;
  repDetalleActualId = id;
  document.getElementById("repDetalleNombre").textContent = r.nombre;
  document.getElementById("repDetalleModelo").textContent = `Modelo compatible: ${r.modelo || "Todos"}`;
  const pendDetalle = pendienteDe(await entradasPendientes(), r);
  document.getElementById("repDetalleCantidad").innerHTML = esc(String(r.cantidad) + (r.requiereRevision ? " ⚠ revisar" : "")) + marcaEntradaPendiente(pendDetalle);
  // SYNC-7B: ajuste manual por ledger (ajustar_stock). Admin directo, cajero con PIN; el mecánico no lo ve.
  document.getElementById("btnAjustarStock").style.display = finanzasNube() && ["admin", "cajero"].includes(currentUser?.rol) ? "" : "none";
  document.getElementById("btnEntradaStock").style.display = puedeDarEntrada() ? "" : "none";
  document.getElementById("repDetallePrecio").textContent = money(r.precio);
  document.getElementById("repDetalleFotoWrap").innerHTML = r.foto ? `<img src="${r.foto}" style="width:100%; max-height:220px; object-fit:cover; border-radius:0.6rem; border:1px solid var(--border);">` : "";
  document.getElementById("modalRepuestoDetalle").classList.add("active");
  pintarComprasRepuesto(r);
}
/* Compras de este repuesto: a quién, cuánto y a qué costo, con la más barata señalada. Solo admin y caja (RLS) y con conexión. */
async function pintarComprasRepuesto(r) {
  const el = document.getElementById("repDetalleCompras");
  el.innerHTML = "";
  if (!finanzasNube() || !puedeDarEntrada() || !r.uid) return;
  const titulo = `<b>Compras</b>`;
  if (!isOnline() || !syncRest) { el.innerHTML = `${titulo}<p class="hint" style="margin:0.2rem 0 0;">El historial de compras se ve con conexión.</p>`; return; }
  const q = await syncRest.seleccionar("inventario_compras", { select: "proveedor_nombre,cantidad,costo,costo_anterior,nota,occurred_at", filtros: [["inventario_id", "eq", r.uid]], orden: "occurred_at.desc", limite: 30 });
  if (repDetalleActualId !== r.id) return;   // ya abrió otro repuesto
  if (!q.ok || !Array.isArray(q.datos)) { el.innerHTML = `${titulo}<p class="hint" style="margin:0.2rem 0 0;">No se pudo traer el historial ahora.</p>`; return; }
  const costos = q.datos.filter((c) => c.costo !== null).map((c) => Number(c.costo)), menor = costos.length > 1 && Math.min(...costos) < Math.max(...costos) ? Math.min(...costos) : null;
  el.innerHTML = titulo + (q.datos.length ? q.datos.map((c) => `<div data-compra style="display:flex; justify-content:space-between; gap:0.8rem; padding:0.35rem 0; border-top:1px solid var(--line); font-size:0.88rem;">
      <span>${esc(c.proveedor_nombre || "Sin proveedor")}<br><small class="meta">${FechaNegocio.fecha(c.occurred_at)} · ${esc(Number(c.cantidad))} unidad${Number(c.cantidad) === 1 ? "" : "es"}${c.nota ? " · " + esc(c.nota) : ""}</small></span>
      <span style="text-align:right; white-space:nowrap;">${c.costo === null ? "sin costo" : money(Number(c.costo))}${menor !== null && Number(c.costo) === menor && c.costo !== null ? `<br><span class="mant-badge ok" data-mas-barata>Más barata</span>` : ""}</span></div>`).join("")
    : `<p class="hint" style="margin:0.2rem 0 0;">Todavía no hay compras anotadas. Se guardan al usar «＋ Entrada».</p>`);
}
document.getElementById("btnCerrarRepuestoDetalle").addEventListener("click", () => document.getElementById("modalRepuestoDetalle").classList.remove("active"));
document.getElementById("btnAjustarStock").addEventListener("click", async () => {
  const r = await DB.get("inventario", repDetalleActualId);
  if (!r || !finanzasNube()) return;
  const txt = await showPrompt(`Hay ${r.cantidad}. Diferencia: positiva entra, negativa sale (p. ej. -2)`, { titulo: "Ajustar stock de " + r.nombre });
  if (txt === null || txt === undefined || String(txt).trim() === "") return;
  const delta = Number(String(txt).replace(",", "."));
  if (!Number.isFinite(delta) || delta === 0) { toast("La diferencia debe ser un número distinto de cero", "off"); return; }
  const motivo = await pedirMotivo("Motivo del ajuste");
  if (!motivo) return;
  if (await accionAutorizada((d) => syncFin.construir.ajusteStock(d), { inventarioUid: r.uid, delta, motivo }, ["inventario"], "Stock ajustado")) {
    openRepuestoDetalle(r.id);
    renderInventario();
  }
});
/* 3.16 (cambio 8) · entrada de mercancía. Recibir lo que llegó es lo más común del inventario y antes solo se podía con
   «Ajustar stock» (pensado para corregir errores) o cambiando la cantidad en Editar, y los dos pedían un motivo. Aquí no:
   el motivo lo escribe el sistema. En modo nube (3.17) viaja por registrar_entrada_stock: sin PIN para el cajero, en la cola si no
   hay señal, y el costo lo cambia la misma RPC; sin nube suma directo y lo anota en la auditoría. */
function puedeDarEntrada() { return ["admin", "cajero"].includes(currentUser?.rol); }
let entradaRepuestoId = null;
async function trasEntradaEnviada() {
  await bajarNube(["inventario"]);
  if (document.getElementById("view-inventario")?.classList.contains("active")) await renderInventario();
  if (document.getElementById("view-pos")?.classList.contains("active")) await renderPOS();
  if (document.getElementById("modalRepuestoDetalle")?.classList.contains("active") && repDetalleActualId != null) await openRepuestoDetalle(repDetalleActualId);
}
function cantidadEntrada() { return Number(String(document.getElementById("entradaCantidad").value).replace(",", ".")); }
async function pintarEntrada() {
  const r = await DB.get("inventario", entradaRepuestoId);
  if (!r) return;
  const n = cantidadEntrada();
  const pend = pendienteDe(await entradasPendientes(), r);
  const hay = Number(r.cantidad) + pend;
  const nota = pend > 0 ? ` (${r.cantidad} + ${pend} pendiente)` : "";
  document.getElementById("entradaResultado").textContent = Number.isFinite(n) && n > 0
    ? `Hay ${hay}${nota} → quedarán ${hay + n}` : `Hay ${hay}${nota}`;
}
async function abrirEntrada(id, cantidad = 1) {
  const r = await DB.get("inventario", id);
  if (!r) return;
  entradaRepuestoId = id;
  document.getElementById("entradaRepuesto").textContent = r.nombre + (r.modelo ? " · " + r.modelo : "");
  document.getElementById("entradaCantidad").value = cantidad;
  document.getElementById("entradaCosto").value = r.costoCompra || "";
  entradaAntes = { costo: Number(r.costoCompra) || 0, precio: Number(r.precio) || 0 };
  pintarAvisoCosto();
  document.getElementById("entradaNota").value = "";
  document.getElementById("entradaTotal").value = "";
  document.getElementById("entradaProveedor").value = "";
  document.getElementById("entradaProveedorBox").style.display = finanzasNube() ? "" : "none";
  cargarProveedores();
  document.getElementById("entradaError").textContent = "";
  await pintarEntrada();
  document.getElementById("modalRepuestoDetalle").classList.remove("active");
  document.getElementById("modalEntrada").classList.add("active");
}
/* 3.17.1 (pedidos 15 y 16) · proveedor y aviso de costo. Los nombres ya usados se guardan en este dispositivo para sugerirlos sin señal;
   el proveedor se escribe por su nombre y la nube lo busca o lo crea (registrar_entrada_stock, sync-17c). */
const PROVEEDORES_LOCAL = "enti_proveedores";
function pintarProveedores(nombres) {
  document.getElementById("entradaProveedores").innerHTML = nombres.map((n) => `<option value="${esc(n)}"></option>`).join("");
}
async function cargarProveedores() {
  let guardados = [];
  try { guardados = JSON.parse(localStorage.getItem(PROVEEDORES_LOCAL) || "[]"); } catch (e) { /* sin sugerencias */ }
  pintarProveedores(Array.isArray(guardados) ? guardados : []);
  if (!finanzasNube() || !isOnline() || !syncRest) return;
  const r = await syncRest.seleccionar("proveedores", { select: "nombre", orden: "nombre.asc", limite: 500 });
  if (!r.ok || !Array.isArray(r.datos)) return;
  const nombres = r.datos.map((p) => p.nombre);
  pintarProveedores(nombres);
  try { localStorage.setItem(PROVEEDORES_LOCAL, JSON.stringify(nombres)); } catch (e) { /* sin espacio: solo se pierde la sugerencia */ }
}
let entradaAntes = { costo: 0, precio: 0 };
function pintarAvisoCosto() {
  const el = document.getElementById("entradaAvisoCosto"), txt = String(document.getElementById("entradaCosto").value).trim();
  if (!txt || !(Number(txt) >= 0)) { el.textContent = ""; return; }
  const ahora = Number(txt), c = FinanzasCalc.cambioCosto(entradaAntes.costo, ahora, entradaAntes.precio);
  const cambio = c.sentido === "subio" ? `⚠ Subió ${money(c.diferencia)} (${c.porcentaje} %): antes ${money(entradaAntes.costo)}, ahora ${money(ahora)}.`
    : c.sentido === "bajo" ? `✓ Bajó ${money(c.diferencia)} (${c.porcentaje} %): antes ${money(entradaAntes.costo)}, ahora ${money(ahora)}.`
      : c.sentido === "igual" ? "Mismo costo que la última vez." : "";
  const gana = !(entradaAntes.precio > 0) ? "" : c.pierde ? ` Lo vendes a ${money(entradaAntes.precio)}: pierdes ${money(-c.ganancia)} en cada uno.` : ` Lo vendes a ${money(entradaAntes.precio)}: ganas ${money(c.ganancia)} en cada uno.`;
  el.textContent = cambio + gana;
  el.style.color = c.sentido === "subio" || c.pierde ? "var(--amber)" : c.sentido === "bajo" ? "var(--green)" : "var(--text-muted)";
  el.dataset.sentido = c.sentido;
}
function costoDesdeTotal() {
  const txt = String(document.getElementById("entradaTotal").value).trim();
  if (txt) { const u = FinanzasCalc.costoUnitario(Number(txt), cantidadEntrada()); if (u !== null) document.getElementById("entradaCosto").value = u; }
  pintarAvisoCosto();
}
document.getElementById("entradaTotal").addEventListener("input", costoDesdeTotal);
document.getElementById("entradaCosto").addEventListener("input", () => { document.getElementById("entradaTotal").value = ""; pintarAvisoCosto(); });
document.getElementById("entradaCantidad").addEventListener("input", () => { pintarEntrada(); costoDesdeTotal(); });
[["btnEntradaMas", 1], ["btnEntradaMenos", -1]].forEach(([idBtn, paso]) => document.getElementById(idBtn).addEventListener("click", () => {
  const n = cantidadEntrada();
  document.getElementById("entradaCantidad").value = Math.max(1, (Number.isFinite(n) ? Math.round(n) : 0) + paso);
  pintarEntrada(); costoDesdeTotal();
}));
document.getElementById("btnCancelarEntrada").addEventListener("click", () => document.getElementById("modalEntrada").classList.remove("active"));
document.getElementById("btnEntradaStock").addEventListener("click", () => abrirEntrada(repDetalleActualId));
alHacerClicUnaVez(document.getElementById("btnGuardarEntrada"), async () => {
  const error = document.getElementById("entradaError");
  error.textContent = "";
  const r = await DB.get("inventario", entradaRepuestoId);
  if (!r) return;
  const n = cantidadEntrada();
  if (!Number.isFinite(n) || n <= 0) { error.textContent = "Escribe cuántos llegaron (1 o más)."; return; }
  const textoCosto = String(document.getElementById("entradaCosto").value).trim();
  const costo = textoCosto === "" ? null : Number(textoCosto.replace(",", "."));
  if (costo !== null && (!Number.isFinite(costo) || costo < 0)) { error.textContent = "El costo no puede ser negativo."; return; }
  const nota = document.getElementById("entradaNota").value.trim();
  const antes = Number(r.cantidad) || 0;
  if (finanzasNube()) {
    // 3.17: la nube suma la entrada y, si el costo cambió, también el costo del producto; el cajero ya no necesita el PIN y,
    // sin señal, queda en la cola y sube sola. Lo que se ve es siempre la existencia de la nube (nunca se suma aquí).
    let res;
    try {
      const op = syncFin.construir.entradaStock({ inventarioUid: r.uid, cantidad: n, costo, nota, proveedor: document.getElementById("entradaProveedor").value, ocurrioEn: new Date().toISOString(), deviceId: await syncBd.deviceId() });
      res = await ejecutarFinanciera(op, "registrar la entrada");
    } catch (e) { error.textContent = e.message; return; }
    if (res.estado === "ok") {
      await bajarNube(["inventario"]);
      const nuevo = await DB.get("inventario", r.id);
      toast(`Entrada registrada: quedan ${nuevo ? nuevo.cantidad : antes + n}`);
    } else toast("Entrada guardada: se sube cuando vuelva la señal", "off");
  } else {
    await DB.save("inventario", { ...r, cantidad: antes + n });
    if (costo !== null && costo !== Number(r.costoCompra || 0)) await DB.save("inventario", { ...(await DB.get("inventario", r.id)), costoCompra: costo });
    await registrarAuditoria("entrada_stock", "inventario", r.id, `${r.nombre}: +${n} (${antes} → ${antes + n})${nota ? " · " + nota : ""}`);
    toast(`Entrada registrada: quedan ${antes + n}`);
  }
  markDirty();
  document.getElementById("modalEntrada").classList.remove("active");
  renderInventario();
});

document.getElementById("btnEditarRepuesto").addEventListener("click", async () => {
  const r = await DB.get("inventario", repDetalleActualId);
  if (!r) return;
  repuestoEditId = r.id;
  document.getElementById("repuestoTitulo").textContent = "Editar repuesto";
  document.getElementById("repuestoNombre").value = r.nombre || "";
  document.getElementById("repuestoModelo").value = r.modelo || "";
  document.getElementById("repuestoCantidad").value = r.cantidad || 0;
  marcarCantidadEditable(!finanzasNube());
  document.getElementById("repuestoPrecio").value = r.precio || 0;
  document.getElementById("repuestoCosto").value = r.costoCompra || 0;
  // 3.17.2 (pedido 23, opción A): el cajero crea productos, pero el precio y el costo de uno que ya existe son del administrador
  marcarPrecioEditable(esAdmin() || !finanzasNube());
  document.getElementById("repuestoStockMinimo").value = r.stockMinimo ?? 3;
  document.getElementById("repuestoCodigoBarras").value = r.codigoBarras || "";
  document.getElementById("repuestoPublicarWeb").checked = !!r.publicarEnWeb;
  document.getElementById("repuestoFoto").value = "";
  await refreshCategoriaSelect(r.categoriaId);
  document.getElementById("modalRepuestoDetalle").classList.remove("active");
  document.getElementById("modalRepuesto").classList.add("active");
});

let repuestoEditId = null;
// en modo nube la cantidad de un repuesto que ya existe solo cambia con «＋ Entrada» o «Ajustar stock» (los dos van al ledger)
function marcarCantidadEditable(si) {
  document.getElementById("repuestoCantidad").readOnly = !si;
  document.getElementById("repuestoCantidadNota").style.display = si ? "none" : "";
}
function marcarPrecioEditable(si) {
  document.getElementById("repuestoPrecio").readOnly = !si;
  document.getElementById("repuestoCosto").readOnly = !si;
  document.getElementById("repuestoPrecioNota").style.display = si ? "none" : "";
}
document.getElementById("btnNuevoRepuesto").addEventListener("click", async () => {
  repuestoEditId = null;
  document.getElementById("repuestoTitulo").textContent = "Nuevo repuesto";
  ["repuestoNombre", "repuestoModelo", "repuestoPrecio", "repuestoCodigoBarras"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("repuestoCantidad").value = 1;
  marcarCantidadEditable(true);
  marcarPrecioEditable(true);
  document.getElementById("repuestoCosto").value = 0;
  document.getElementById("repuestoStockMinimo").value = 3;
  document.getElementById("repuestoPublicarWeb").checked = false;
  document.getElementById("repuestoFoto").value = "";
  await refreshCategoriaSelect();
  document.getElementById("modalRepuesto").classList.add("active");
});
document.getElementById("btnEmptyNuevoRepuesto").addEventListener("click", () => document.getElementById("btnNuevoRepuesto").click());
document.getElementById("btnCancelarRepuesto").addEventListener("click", () => document.getElementById("modalRepuesto").classList.remove("active"));

document.getElementById("btnNuevaCategoriaInv").addEventListener("click", async () => {
  const nombre = await showPrompt("Nombre de la categoría", { titulo: "Nueva categoría" });
  if (!nombre) return;
  const id = await DB.save("categorias_inv", { nombre });
  markDirty();
  await refreshCategoriaSelect(id);
});

alHacerClicUnaVez(document.getElementById("btnGuardarRepuesto"), async () => {
  const nombre = document.getElementById("repuestoNombre").value.trim();
  if (!nombre) { toast("Falta el nombre del repuesto", "off"); return; }
  const fotoFile = document.getElementById("repuestoFoto").files[0];
  const foto = fotoFile ? await fotoLocal(fotoFile) : (repuestoEditId ? (await DB.get("inventario", repuestoEditId))?.foto : null);
  const precio = Number(document.getElementById("repuestoPrecio").value) || 0;
  const cantidad = Number(document.getElementById("repuestoCantidad").value) || 0;
  if (!repuestoEditId) {
    // 3.16 (cambio 8): si ya está registrado (mismo nombre y modelo, o mismo código de barras), sumar en vez de duplicar
    const codigo = document.getElementById("repuestoCodigoBarras").value.trim();
    const modelo = normalizarNombre(document.getElementById("repuestoModelo").value);
    const existente = (await DB.getAll("inventario")).find((x) => (codigo && x.codigoBarras === codigo)
      || (normalizarNombre(x.nombre) === normalizarNombre(nombre) && normalizarNombre(x.modelo) === modelo));
    if (existente) {
      const sumar = await showConfirm(`Ya tienes «${existente.nombre}»${existente.modelo ? " (" + existente.modelo + ")" : ""} con ${existente.cantidad}. ¿Sumarle lo que llegó en lugar de crear otro igual?`,
        { titulo: "Este repuesto ya existe", textoOk: "Sumar al que existe", textoCancelar: "Volver" });
      if (sumar) {
        document.getElementById("modalRepuesto").classList.remove("active");
        await abrirEntrada(existente.id, cantidad > 0 ? cantidad : 1);
      }
      return;
    }
  }
  const costoCompra = Number(document.getElementById("repuestoCosto").value) || 0;
  const stockMinimo = Number(document.getElementById("repuestoStockMinimo").value) || 0;
  if (precio < 0 || cantidad < 0 || costoCompra < 0 || stockMinimo < 0) {
    toast("El precio, la cantidad, el costo y el stock mínimo no pueden ser negativos", "off");
    return;
  }
  const registro = {
    nombre,
    modelo: document.getElementById("repuestoModelo").value.trim(),
    cantidad,
    precio,
    precioVenta: precio,
    costoCompra,
    stockMinimo,
    codigoBarras: document.getElementById("repuestoCodigoBarras").value.trim(),
    categoriaId: document.getElementById("repuestoCategoria").value ? Number(document.getElementById("repuestoCategoria").value) : null,
    publicarEnWeb: document.getElementById("repuestoPublicarWeb").checked,
    foto,
  };
  if (repuestoEditId) registro.id = repuestoEditId;
  // SYNC-7B: en modo nube la cantidad de un repuesto EXISTENTE nunca se escribe: si cambió, es un conteo que va
  // por ajustar_stock (ledger, con motivo). El alta sigue entrando por registrar_stock_inicial (SYNC-7A).
  let conteoNuevo = null, previoNube = null;
  if (finanzasNube() && repuestoEditId) {
    previoNube = await DB.get("inventario", repuestoEditId);
    if (previoNube && Number(previoNube.cantidad) !== cantidad) conteoNuevo = cantidad;
    registro.cantidad = previoNube ? previoNube.cantidad : cantidad;
    // 3.17.2 (sync-17e): la nube rechaza que el cajero cambie precio o costo; se guarda lo que ya tenía
    if (previoNube && !esAdmin()) {
      registro.precio = registro.precioVenta = previoNube.precio;
      registro.costoCompra = previoNube.costoCompra;
    }
  }
  await DB.save("inventario", registro);
  if (conteoNuevo !== null) {
    const motivo = await pedirMotivo(`Conteo: de ${previoNube.cantidad} a ${conteoNuevo}`);
    if (motivo) await accionAutorizada((d) => syncFin.construir.ajusteStock(d), { inventarioUid: previoNube.uid, conteo: conteoNuevo, motivo }, ["inventario"], "Stock ajustado al conteo");
    else toast("Los datos se guardaron; la cantidad NO cambió (falta el motivo del ajuste)", "off");
  }
  markDirty();
  document.getElementById("modalRepuesto").classList.remove("active");
  toast(repuestoEditId ? "Repuesto actualizado" : "Repuesto agregado");
  repuestoEditId = null;
  renderInventario();
});

document.getElementById("btnExportarCSV").addEventListener("click", async () => {
  const inv = await DB.getAll("inventario");
  if (!inv.length) { toast("El inventario está vacío", "off"); return; }
  const csv = ["nombre,cantidad,precio,modelo", ...inv.map(r => [r.nombre, r.cantidad, r.precio, r.modelo || ""].map(v => `"${String(v).replace(/"/g, '""')}"`).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `inventario_entimotors_${FechaNegocio.hoy()}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast("CSV exportado");
});

document.getElementById("csvInput").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  const rows = text.split(/\r?\n/).map(r => r.trim()).filter(Boolean);
  let count = 0;
  for (const row of rows) {
    const [nombre, cantidad, precio, modelo] = row.split(",").map(s => (s || "").trim());
    if (!nombre || nombre.toLowerCase() === "nombre") continue;
    // precio y precioVenta van juntos a propósito: el TPV y el inventario leen
    // "precio", pero el selector de repuestos de órdenes y cotizaciones lee
    // "precioVenta" — guardar solo uno dejaba lo importado ofreciéndose a L. 0.00.
    const precioNum = Number(precio) || 0;
    await DB.save("inventario", {
      nombre, modelo: modelo || "", cantidad: Number(cantidad) || 0,
      precio: precioNum, precioVenta: precioNum,
      costoCompra: 0, stockMinimo: 3, codigoBarras: "", categoriaId: null, publicarEnWeb: false,
    });
    count++;
  }
  markDirty();
  e.target.value = "";
  toast(`${count} repuestos importados del CSV`);
  renderInventario();
});

/* ================= VENTA RÁPIDA (TPV) ================= */
let posCarrito = []; // { inventarioId|null, nombre, cantidad, precio, stockDisponible }
let posCategoriaFiltro = null;
let posBusqueda = "";

async function refreshPosClienteSelect() {
  const clientes = await DB.getAll("clientes");
  const sel = document.getElementById("posCliente");
  const actual = sel.value;
  sel.innerHTML = `<option value="">Cliente de mostrador</option>` + clientes.map(c => `<option value="${c.id}">${esc(c.nombre)}</option>`).join("");
  sel.value = actual;
}

async function renderPOS() {
  const [inv, cats, pend] = await Promise.all([DB.getAll("inventario"), DB.getAll("categorias_inv"), entradasPendientes()]);
  await refreshPosClienteSelect();

  document.getElementById("posCategorias").innerHTML = [{ id: null, nombre: "Todas" }, ...cats].map(c => `
    <button type="button" class="cat-chip ${posCategoriaFiltro === c.id ? "active" : ""}" data-cat="${c.id ?? ""}">${esc(c.nombre)}</button>
  `).join("");
  document.getElementById("posCategorias").querySelectorAll(".cat-chip").forEach(btn => {
    btn.addEventListener("click", () => {
      posCategoriaFiltro = btn.dataset.cat === "" ? null : Number(btn.dataset.cat);
      renderPOS();
    });
  });

  const q = posBusqueda.trim().toLowerCase();
  const productos = inv.filter(r => {
    if (posCategoriaFiltro !== null && r.categoriaId !== posCategoriaFiltro) return false;
    if (!q) return true;
    return r.nombre.toLowerCase().includes(q) || (r.codigoBarras || "").toLowerCase().includes(q);
  });

  const grid = document.getElementById("posGrid");
  grid.innerHTML = productos.length ? productos.map(r => { const p = pendienteDe(pend, r), disp = Number(r.cantidad) + p; return `
    <button type="button" class="pos-prod" data-id="${r.id}" ${disp <= 0 ? "disabled" : ""}>
      ${r.foto ? `<img src="${r.foto}">` : `<div style="height:70px; display:flex; align-items:center; justify-content:center; background:var(--panel-strong); border-radius:0.4rem; font-size:1.6rem;">🔧</div>`}
      <span class="nom">${esc(r.nombre)}</span>
      <span class="pr">${money(r.precio)}</span>
      <span class="st">${p > 0 ? `${r.cantidad} en stock` : disp > 0 ? `${disp} en stock` : "Sin stock"}${marcaEntradaPendiente(p)}</span>
    </button>`; }).join("") : `<div class="empty">Ningún repuesto coincide con la búsqueda.</div>`;

  grid.querySelectorAll(".pos-prod").forEach(btn => {
    btn.addEventListener("click", () => agregarAlCarritoPOS(Number(btn.dataset.id)));
  });

  renderPosCarrito();
}

async function agregarAlCarritoPOS(inventarioId) {
  const r = await DB.get("inventario", inventarioId);
  // lo disponible = la existencia de la nube + las entradas de este dispositivo que esperan la señal
  const disponible = r ? Number(r.cantidad) + pendienteDe(await entradasPendientes(), r) : 0;
  if (!r || disponible <= 0) return;
  const existente = posCarrito.find(it => it.inventarioId === inventarioId);
  const enCarrito = existente ? existente.cantidad : 0;
  if (enCarrito + 1 > disponible) { toast(`Solo hay ${disponible} en stock de "${r.nombre}"`, "off"); return; }
  if (existente) { existente.cantidad++; existente.stockDisponible = disponible; }
  else posCarrito.push({ inventarioId, nombre: r.nombre, cantidad: 1, precio: r.precio, stockDisponible: disponible });
  renderPosCarrito();
}

function renderPosCarrito() {
  const el = document.getElementById("posCarrito");
  if (!posCarrito.length) {
    el.innerHTML = `<div class="empty" style="padding:1rem 0;">Toca un producto para agregarlo</div>`;
  } else {
    el.innerHTML = posCarrito.map((it, i) => `
      <div class="pos-cart-item">
        <span class="nom">${esc(it.nombre)}${!it.inventarioId && it.mecanico?.id && finanzasNube() ? `<span class="pos-cart-mec" data-carrito-mecanico> · ${esc(it.mecanico.nombre || "Mecánico")}</span>` : ""}</span>
        <div class="pos-qty">
          <button type="button" data-menos="${i}" aria-label="Restar cantidad">−</button>
          <span>${it.cantidad}</span>
          <button type="button" data-mas="${i}" aria-label="Sumar cantidad">+</button>
        </div>
        <span style="width:70px; text-align:right;">${money(it.cantidad * it.precio)}</span>
        <button type="button" class="btn ghost small danger" data-quitar="${i}" title="Quitar" aria-label="Quitar del carrito">🗑</button>
      </div>`).join("");
    el.querySelectorAll("[data-mas]").forEach(b => b.addEventListener("click", () => {
      const it = posCarrito[Number(b.dataset.mas)];
      if (it.inventarioId && it.cantidad + 1 > it.stockDisponible) { toast(`Solo hay ${it.stockDisponible} en stock`, "off"); return; }
      it.cantidad++; renderPosCarrito();
    }));
    el.querySelectorAll("[data-menos]").forEach(b => b.addEventListener("click", () => {
      const it = posCarrito[Number(b.dataset.menos)];
      it.cantidad--; if (it.cantidad <= 0) posCarrito.splice(Number(b.dataset.menos), 1);
      renderPosCarrito();
    }));
    el.querySelectorAll("[data-quitar]").forEach(b => b.addEventListener("click", () => {
      posCarrito.splice(Number(b.dataset.quitar), 1); renderPosCarrito();
    }));
  }

  const aviso = avisoMecanicoCarritoPOS();
  if (aviso) el.insertAdjacentHTML("beforeend", `<p class="hint" data-carrito-mecanico-aviso style="margin:0.5rem 0 0;">${esc(aviso)}</p>`);
  const total = posCarrito.reduce((s, it) => s + it.cantidad * it.precio, 0);
  document.getElementById("posTotal").textContent = money(total);
  actualizarCambioPOS();
  if (posTipoCobro === "credito") actualizarCajaCreditoPOS();
}

function actualizarCambioPOS() {
  const total = posCarrito.reduce((s, it) => s + it.cantidad * it.precio, 0);
  const metodo = document.getElementById("posMetodo").value;
  document.getElementById("posEfectivoBox").style.display = metodo === "efectivo" ? "block" : "none";
  const recibido = Number(document.getElementById("posEfectivoRecibido").value) || 0;
  document.getElementById("posCambio").textContent = money(Math.max(0, recibido - total));
}

// nombre libre del cliente (para facturas a clientes no registrados) — se llena
// desde el modal "Cobrar servicio" y se usa al cobrar mientras no se elija un
// cliente registrado del <select>.
let posClienteLibre = "";

function abrirModalServicioPOS() {
  document.getElementById("servicioPOSNombre").value = "";
  elegirClaseServicioPOS("mano_obra");
  document.getElementById("servicioPOSCantidad").value = "1";
  document.getElementById("servicioPOSPrecio").value = "";
  document.getElementById("servicioPOSCliente").value = posClienteLibre;
  document.getElementById("servicioPOSMetodo").value = "efectivo";
  document.getElementById("servicioPOSEfectivoRecibido").value = "";
  document.getElementById("servicioPOSAbono").value = "";
  servicioPOSTipo = "contado";
  document.getElementById("servicioPOSTipoCobro").querySelectorAll(".seg-opt")
    .forEach(b => b.classList.toggle("active", b.dataset.tipo === "contado"));
  aplicarTipoCobroServicioPOS();
  poblarMecanicoServicioPOS();
  document.getElementById("modalServicioPOS").classList.add("active");
  actualizarCambioServicioPOS();
  setTimeout(() => document.getElementById("servicioPOSNombre").focus(), 50);
}
/* 3.17.1 (pedido 14): qué se cobra. Solo la mano de obra cuenta como trabajo de un mecánico. */
let servicioPOSClase = "mano_obra";
function elegirClaseServicioPOS(clase) {
  servicioPOSClase = clase;
  const producto = clase === "repuesto_manual";
  document.querySelectorAll("#servicioPOSClase [data-clase]").forEach((b) => b.classList.toggle("active", b.dataset.clase === clase));
  document.getElementById("servicioPOSNombreLabel").textContent = producto ? "Nombre del producto" : "Nombre del servicio";
  document.getElementById("servicioPOSNombre").placeholder = producto ? "Ej. Espejo, casco…" : "Ej. Cambio de aceite, revisión general…";
  document.getElementById("servicioPOSMecanicoBox").style.display = !producto && mecanicoCobroDisponible() ? "" : "none";
}
document.querySelectorAll("#servicioPOSClase [data-clase]").forEach((b) => b.addEventListener("click", () => elegirClaseServicioPOS(b.dataset.clase)));
function cerrarModalServicioPOS() { document.getElementById("modalServicioPOS").classList.remove("active"); }

/* 3.17.0 (Parte B) · «Mecánico» en «Cobrar servicio» (solo nube): quien hizo el trabajo; con «Cobrar ahora» la venta va a su nombre y
   cuenta en «Trabajos rápidos por mecánico». «Sin mecánico» (por defecto) manda null: la nube la deja a nombre de quien cobra. */
async function mecanicosParaCobro() {
  // el admin lee `perfiles`; el cajero no puede (RLS): para él, los mecánicos que ya conoce este dispositivo (órdenes y trabajos rápidos)
  const activos = (await mecanicosParaMensajes()).filter((p) => p.activo && p.id);
  if (activos.length) return activos.map((p) => ({ id: p.id, nombre: p.nombre || "Mecánico" }));
  const vistos = new Map();
  for (const o of await DB.getAll("ordenes")) if (o.mecanicoId && !vistos.has(o.mecanicoId)) vistos.set(o.mecanicoId, o.mecanico || "Mecánico");
  for (const t of await trabajosRapidosLocales()) if (t.mecanicoUid && !vistos.has(t.mecanicoUid)) vistos.set(t.mecanicoUid, t.mecanicoNombre || "Mecánico");
  return [...vistos].map(([id, nombre]) => ({ id, nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre));
}
function mecanicoCobroDisponible() { return finanzasNube() && (esAdmin() || esCajero()); }
async function poblarMecanicoServicioPOS() {
  const box = document.getElementById("servicioPOSMecanicoBox"), sel = document.getElementById("servicioPOSMecanico");
  sel.innerHTML = `<option value="">Sin mecánico</option>`;
  sel.value = "";
  box.style.display = servicioPOSClase === "mano_obra" && mecanicoCobroDisponible() ? "" : "none";
  document.getElementById("servicioPOSMecanicoCreditoHint").style.display = mecanicoCobroDisponible() ? "" : "none";
  if (box.style.display === "none") return;
  let lista = [];
  try { lista = await mecanicosParaCobro(); } catch (e) { /* sin lista: queda «Sin mecánico» */ }
  if (sel.value) return;   // ya eligió mientras cargaba (no se le cambia)
  sel.innerHTML = `<option value="">Sin mecánico</option>` + lista.map((p) => `<option value="${esc(p.id)}">${esc(p.nombre)}</option>`).join("");
  sel.value = "";
}
function mecanicoElegidoServicioPOS() {
  const sel = document.getElementById("servicioPOSMecanico");
  // al crédito no se registra el mecánico (registrar_credito no lo recibe): el selector ni se ve
  if (!finanzasNube() || servicioPOSTipo === "credito" || servicioPOSClase !== "mano_obra" || !sel.value) return null;
  return { id: sel.value, nombre: sel.options[sel.selectedIndex]?.textContent || "" };
}
/* El carrito puede mezclar renglones: la venta lleva mecánico solo si todos sus servicios tienen el mismo (SyncFinanzas.mecanicoDeVenta). */
function mecanicoDelCarritoPOS() {
  if (!finanzasNube() || !window.SyncFinanzas) return { mecanico: null, mezcla: false };
  return SyncFinanzas.mecanicoDeVenta(posCarrito);
}
function avisoMecanicoCarritoPOS() {
  if (!finanzasNube()) return "";
  const conMecanico = posCarrito.some((it) => !it.inventarioId && it.mecanico?.id);
  if (!conMecanico) return "";
  if (posTipoCobro === "credito") return "En crédito no se registra el mecánico.";
  const { mecanico, mezcla } = mecanicoDelCarritoPOS();
  if (mecanico) return `Esta venta cuenta para ${mecanico.nombre || "el mecánico"} en «Trabajos rápidos por mecánico».`;
  return mezcla ? "Los servicios tienen mecánicos distintos: la venta queda sin mecánico. Cóbralos por separado para que cuenten a cada uno." : "";
}

document.getElementById("btnAgregarServicioPOS").addEventListener("click", abrirModalServicioPOS);
document.getElementById("btnCancelarServicioPOS").addEventListener("click", cerrarModalServicioPOS);

function actualizarCambioServicioPOS() {
  const cantidad = Number(document.getElementById("servicioPOSCantidad").value) || 0;
  const precio = Number(document.getElementById("servicioPOSPrecio").value) || 0;
  const total = posCarrito.reduce((s, it) => s + it.cantidad * it.precio, 0) + cantidad * precio;
  const metodo = document.getElementById("servicioPOSMetodo").value;
  document.getElementById("servicioPOSEfectivoBox").style.display = metodo === "efectivo" ? "block" : "none";
  const recibido = Number(document.getElementById("servicioPOSEfectivoRecibido").value) || 0;
  document.getElementById("servicioPOSCambio").textContent = money(Math.max(0, recibido - total));
}
["servicioPOSMetodo", "servicioPOSEfectivoRecibido", "servicioPOSCantidad", "servicioPOSPrecio"].forEach(id => {
  document.getElementById(id).addEventListener("input", actualizarCambioServicioPOS);
  document.getElementById(id).addEventListener("change", actualizarCambioServicioPOS);
});

/* ---- Contado vs Crédito dentro del modal "Cobrar servicio" ---- */
let servicioPOSTipo = "contado";

// total = lo que ya hay en el carrito + el servicio que se está escribiendo
function totalServicioPOS() {
  const cantidad = Number(document.getElementById("servicioPOSCantidad").value) || 0;
  const precio = Number(document.getElementById("servicioPOSPrecio").value) || 0;
  return totalPosCarrito() + cantidad * precio;
}

function actualizarSaldoServicioPOS() {
  const abono = Number(document.getElementById("servicioPOSAbono").value) || 0;
  document.getElementById("servicioPOSSaldo").textContent = money(Math.max(0, totalServicioPOS() - abono));
  document.getElementById("servicioPOSAbonoMetodoBox").style.display = abono > 0 ? "block" : "none";
}

function aplicarTipoCobroServicioPOS() {
  const credito = servicioPOSTipo === "credito";
  document.getElementById("servicioPOSContadoBox").style.display = credito ? "none" : "block";
  document.getElementById("servicioPOSCreditoBox").style.display = credito ? "block" : "none";
  document.getElementById("btnCobrarServicioPOS").textContent = credito ? "💳 Registrar crédito" : "💵 Cobrar ahora";
  if (credito) actualizarSaldoServicioPOS();
}

document.getElementById("servicioPOSTipoCobro").querySelectorAll(".seg-opt").forEach(btn => {
  btn.addEventListener("click", () => {
    servicioPOSTipo = btn.dataset.tipo;
    document.getElementById("servicioPOSTipoCobro").querySelectorAll(".seg-opt").forEach(b => b.classList.toggle("active", b === btn));
    aplicarTipoCobroServicioPOS();
  });
});
["servicioPOSAbono", "servicioPOSCantidad", "servicioPOSPrecio"].forEach(id => {
  document.getElementById(id).addEventListener("input", () => { if (servicioPOSTipo === "credito") actualizarSaldoServicioPOS(); });
});

/* El nombre escrito en el modal es una decisión explícita para ESTA factura,
   así que gana sobre el cliente que hubiera quedado elegido en la lista de una
   venta anterior — si no, el crédito se le cargaba al cliente equivocado. */
function tomarClienteDelModalServicio() {
  const escrito = document.getElementById("servicioPOSCliente").value.trim();
  posClienteLibre = escrito;
  if (escrito) document.getElementById("posCliente").value = "";
  document.getElementById("posClienteNombre").value = escrito;   // 3.15 (8A): el mismo nombre en la pantalla principal
  pintarAgregarClientePOS();
}

function validarServicioPOS() {
  const nombre = document.getElementById("servicioPOSNombre").value.trim();
  const cantidad = Number(document.getElementById("servicioPOSCantidad").value) || 1;
  const precio = Number(document.getElementById("servicioPOSPrecio").value);
  if (!nombre) { toast(servicioPOSClase === "repuesto_manual" ? "Escribe el nombre del producto" : "Escribe el nombre del servicio", "off"); return null; }
  if (cantidad <= 0) { toast("La cantidad debe ser mayor a 0", "off"); return null; }
  if (!(precio >= 0)) { toast("El precio no puede ser negativo", "off"); return null; }
  return { nombre, cantidad, precio, tipo: servicioPOSClase };
}

alHacerClicUnaVez(document.getElementById("btnGuardarServicioPOS"), async () => {
  const item = validarServicioPOS();
  if (!item) return;
  // inventarioId: null → registrarVentaRapida lo trata como ítem manual sin tocar stock; el mecánico elegido viaja con el renglón
  const mecanico = mecanicoElegidoServicioPOS();
  posCarrito.push({ inventarioId: null, ...item, ...(mecanico ? { mecanico } : {}) });
  tomarClienteDelModalServicio();
  cerrarModalServicioPOS();
  renderPosCarrito();
  toast(`"${item.nombre}" agregado al carrito`);
  if (mecanicoDelCarritoPOS().mezcla) toast("Ojo: los servicios del carrito tienen mecánicos distintos, la venta queda sin mecánico", "off");
});

alHacerClicUnaVez(document.getElementById("btnCobrarServicioPOS"), async () => {
  const item = validarServicioPOS();
  if (!item) return;

  if (servicioPOSTipo === "credito") {
    tomarClienteDelModalServicio();
    const sel = document.getElementById("posCliente");
    if (!sel.value && !posClienteLibre) { toast("Escribe el nombre del cliente para el crédito", "off"); return; }
    const abono = Number(document.getElementById("servicioPOSAbono").value) || 0;
    if (abono > totalServicioPOS() + 0.01) { toast("El abono no puede ser mayor al total", "off"); return; }
    // se agrega al carrito solo después de validar, para que un reintento no lo duplique
    posCarrito.push({ inventarioId: null, ...item });
    document.getElementById("posAbonoInicial").value = abono || "";
    document.getElementById("posAbonoMetodo").value = document.getElementById("servicioPOSAbonoMetodo").value;
    const ok = await cobrarCreditoPOS();
    if (ok) cerrarModalServicioPOS();
    else posCarrito.pop(); // no se registró: devolvemos el carrito como estaba
    return;
  }

  const metodoPago = document.getElementById("servicioPOSMetodo").value;
  const efectivoRecibido = Number(document.getElementById("servicioPOSEfectivoRecibido").value) || 0;
  const totalConServicio = posCarrito.reduce((s, it) => s + it.cantidad * it.precio, 0) + item.cantidad * item.precio;
  if (metodoPago === "efectivo" && efectivoRecibido < totalConServicio) { toast("El efectivo recibido es menor que el total", "off"); return; }
  const mecanico = mecanicoElegidoServicioPOS();
  posCarrito.push({ inventarioId: null, ...item, ...(mecanico ? { mecanico } : {}) });
  tomarClienteDelModalServicio();
  // la misma regla que el botón «Cobrar» del carrito: si otro servicio del carrito es de otro mecánico, la venta va sin mecánico
  const ok = await cobrarVentaPOS(metodoPago, efectivoRecibido, mecanicoDelCarritoPOS().mecanico);
  if (ok) cerrarModalServicioPOS();
});

/* ---- Contado vs Crédito en el TPV ---- */
let posTipoCobro = "contado";

function totalPosCarrito() { return posCarrito.reduce((s, it) => s + it.cantidad * it.precio, 0); }

function actualizarCajaCreditoPOS() {
  const total = totalPosCarrito();
  const abono = Number(document.getElementById("posAbonoInicial").value) || 0;
  document.getElementById("posSaldoCredito").textContent = money(Math.max(0, total - abono));
  document.getElementById("posAbonoMetodoBox").style.display = abono > 0 ? "block" : "none";
}

function aplicarTipoCobroPOS() {
  const credito = posTipoCobro === "credito";
  document.getElementById("posContadoBox").style.display = credito ? "none" : "block";
  document.getElementById("posCreditoBox").style.display = credito ? "block" : "none";
  // al crédito hay que saber a quién cobrarle, así que el cliente deja de ser opcional
  document.getElementById("posClienteLabel").textContent = credito ? "Cliente (obligatorio para crédito)" : "Cliente (opcional)";
  document.getElementById("btnCobrar").textContent = credito ? "Registrar crédito" : "Cobrar";
  if (credito) actualizarCajaCreditoPOS();
}

document.getElementById("posTipoCobro").querySelectorAll(".seg-opt").forEach(btn => {
  btn.addEventListener("click", () => {
    posTipoCobro = btn.dataset.tipo;
    document.getElementById("posTipoCobro").querySelectorAll(".seg-opt").forEach(b => b.classList.toggle("active", b === btn));
    aplicarTipoCobroPOS();
    renderPosCarrito();   // el aviso del mecánico cambia entre contado y crédito
  });
});
document.getElementById("posAbonoInicial").addEventListener("input", actualizarCajaCreditoPOS);

document.getElementById("posBuscar").addEventListener("input", (e) => { posBusqueda = e.target.value; renderPOS(); });
document.getElementById("posCliente").addEventListener("change", (e) => {
  if (e.target.value) { posClienteLibre = ""; document.getElementById("posClienteNombre").value = ""; }
  pintarAgregarClientePOS();
});
/* 3.15 (Checkpoint 8A) · Venta rápida: cliente de la lista O un nombre escrito para ESTA venta. El nombre escrito queda en la factura tal
   cual (instantánea: no cambia aunque luego se edite un cliente). «Agregar como cliente» es opcional: muestra coincidencias y la persona
   decide (usar el existente, crear uno nuevo o nada). Nunca se crea ni se une un cliente solo por el nombre. */
function pintarAgregarClientePOS() {
  const escrito = document.getElementById("posClienteNombre").value.trim();
  document.getElementById("btnPosAgregarCliente").style.display = escrito && !document.getElementById("posCliente").value ? "" : "none";
}
document.getElementById("posClienteNombre").addEventListener("input", (e) => {
  posClienteLibre = e.target.value.trim();
  if (posClienteLibre) document.getElementById("posCliente").value = "";
  pintarAgregarClientePOS();
});
alHacerClicUnaVez(document.getElementById("btnPosAgregarCliente"), async () => {
  const nombre = document.getElementById("posClienteNombre").value.trim();
  if (!nombre) return;
  const d = await decidirCliente({ nombre, preguntarSiNoHay: true, contexto: "Registrarlo guarda su historial. No es obligatorio: la venta vale igual solo con el nombre." });
  if (d.accion === "cancelar" || d.accion === "sin-registrar") return;
  const id = d.accion === "existente" ? d.cliente.id : await DB.save("clientes", { nombre, telefono: "" });
  if (d.accion === "nuevo") { markDirty(); toast(`«${nombre}» quedó registrado como cliente`); }
  await refreshPosClienteSelect();
  document.getElementById("posCliente").value = String(id);
  posClienteLibre = ""; document.getElementById("posClienteNombre").value = "";
  pintarAgregarClientePOS();
});
document.getElementById("posMetodo").addEventListener("change", actualizarCambioPOS);
document.getElementById("posEfectivoRecibido").addEventListener("input", actualizarCambioPOS);

// lógica compartida por el botón "Cobrar" del carrito y "Cobrar ahora" del modal
// de servicio — cobra TODO lo que haya en posCarrito en ese momento.
// cobra el carrito al crédito: crea la factura pendiente en Créditos con lo
// abonado y lo que resta, en vez de registrar una venta cobrada.
async function cobrarCreditoPOS() {
  if (!posCarrito.length) { toast("El carrito está vacío", "off"); return false; }
  const total = totalPosCarrito();
  const abono = Number(document.getElementById("posAbonoInicial").value) || 0;
  if (abono < 0) { toast("El abono no puede ser negativo", "off"); return false; }
  if (abono > total + 0.01) { toast(`El abono no puede ser mayor al total (${money(total)})`, "off"); return false; }

  const sel = document.getElementById("posCliente");
  const cli = await resolverClienteCredito(sel.value ? Number(sel.value) : null, posClienteLibre);
  if (!cli) { if (!sel.value && !posClienteLibre) toast("Para vender al crédito elige un cliente o escribe su nombre", "off"); return false; }   // cancelado: el carrito y el nombre quedan

  try {
    const { id, credito } = await cobrarAlCredito({
      ...cli,
      items: posCarrito.map(it => ({ inventarioId: it.inventarioId, nombre: it.nombre, cantidad: it.cantidad, precio: it.precio, ...(it.tipo ? { tipo: it.tipo } : {}) })),
      abono, abonoMetodo: document.getElementById("posAbonoMetodo").value,
      nota: "Venta al crédito desde el TPV", origen: "pos",
    });
    ultimoCreditoPOS = credito;
    if (finanzasNube() && credito?._pend) toast("Crédito guardado sin conexión: se enviará al volver la red", "off");
    imprimirFacturaCredito(credito, abrirVentanaImpresion());
    toast(abono > 0
      ? `Crédito #${id} registrado — abonó ${money(abono)}, queda debiendo ${money(credito.saldo)}`
      : `Crédito #${id} registrado — queda debiendo ${money(credito.saldo)}`);
    posCarrito = [];
    posClienteLibre = ""; document.getElementById("posClienteNombre").value = ""; pintarAgregarClientePOS();
    document.getElementById("posAbonoInicial").value = "";
    renderPOS();
    renderDashboard();
    aplicarTipoCobroPOS();
    return true;
  } catch (err) {
    toast("No se pudo registrar el crédito: " + err.message, "off");
    return false;
  }
}
let ultimoCreditoPOS = null;

async function cobrarVentaPOS(metodoPago, efectivoRecibido, mecanico) {
  if (!posCarrito.length) { toast("El carrito está vacío", "off"); return false; }
  const total = posCarrito.reduce((s, it) => s + it.cantidad * it.precio, 0);
  if (metodoPago === "efectivo" && efectivoRecibido < total) { toast("El efectivo recibido es menor que el total", "off"); return false; }
  const posClienteSelect = document.getElementById("posCliente");
  const clienteId = posClienteSelect.value ? Number(posClienteSelect.value) : null;
  // el nombre se resuelve aquí (del <select> ya cargado o del nombre libre capturado
  // en el modal "Cobrar servicio") y se guarda tal cual en la venta, para que el
  // ticket lo muestre sin tener que consultar la BD de nuevo en imprimirTicketPOS
  // — eso mantendría el segundo clic 100% sincrónico.
  const clienteNombre = clienteId
    ? posClienteSelect.options[posClienteSelect.selectedIndex].textContent
    : (posClienteLibre || null);

  try {
    const { id, venta, faltantes, estado, stockNegativo } = await registrarVentaRapida({
      items: posCarrito.map(it => ({ inventarioId: it.inventarioId, nombre: it.nombre, cantidad: it.cantidad, precio: it.precio, ...(it.tipo ? { tipo: it.tipo } : {}) })),
      clienteId, clienteNombre, metodoPago, efectivoRecibido, mecanico: mecanico || null,
    });
    if (estado === "pendiente") toast("Venta guardada sin conexión: se enviará sola al volver la red", "off");
    if (stockNegativo?.length) toast("Ojo: la venta dejó stock negativo — el administrador debe revisarlo", "off");
    markDirty();
    registrarAuditoria("venta", "ventas_rapidas", id, `${money(total)} por ${metodoPago}`);
    encolarSync("ventas_rapidas", id, "crear", null);
    // el descuento de stock nunca deja el inventario en negativo, pero si faltaba
    // existencia hay que decirlo en vez de tragárselo
    if (faltantes?.length) toast(`Ojo: no había suficiente stock de ${faltantes.join(", ")} — revisa el inventario`, "off");
    ultimoTicket = { id, venta };
    document.getElementById("ticketAcciones").style.display = "grid";
    imprimirTicketPOS(id, venta, abrirVentanaImpresion());
    toast(`Venta #${id} registrada por ${money(total)}`);
    posCarrito = [];
    posClienteLibre = ""; document.getElementById("posClienteNombre").value = ""; pintarAgregarClientePOS();
    document.getElementById("posEfectivoRecibido").value = "";
    renderPOS();
    renderDashboard();
    return true;
  } catch (err) {
    toast("No se pudo registrar la venta: " + err.message, "off");
    return false;
  }
}

alHacerClicUnaVez(document.getElementById("btnCobrar"), async () => {
  if (posTipoCobro === "credito") { await cobrarCreditoPOS(); return; }
  const metodoPago = document.getElementById("posMetodo").value;
  const efectivoRecibido = Number(document.getElementById("posEfectivoRecibido").value) || 0;
  await cobrarVentaPOS(metodoPago, efectivoRecibido, mecanicoDelCarritoPOS().mecanico);
});

let ultimoTicket = null; // { id, venta } — para el botón "Reimprimir último ticket"
document.getElementById("btnReimprimirTicket").addEventListener("click", () => {
  // clic nuevo y 100% sincrónico: si el print automático de después de cobrar
  // no se disparó en el celular (por el gesto ya vencido), este sí funciona,
  // porque no espera ningún await antes de llamar a window.print().
  if (!ultimoTicket) return;
  imprimirTicketPOS(ultimoTicket.id, ultimoTicket.venta, abrirVentanaImpresion());
});

document.getElementById("btnEnviarTicket").addEventListener("click", () => {
  if (!ultimoTicket) return;
  abrirCompartirDoc(llenarTicketPOS(ultimoTicket.id, ultimoTicket.venta));
});

function llenarTicketPOS(ventaId, venta) {
  document.getElementById("ticketFecha").textContent = FechaNegocio.fechaHora(venta.fechaISO);
  const clienteRow = document.getElementById("ticketClienteRow");
  if (venta.clienteNombre) {
    document.getElementById("ticketCliente").textContent = venta.clienteNombre;
    clienteRow.style.display = "block";
  } else {
    clienteRow.style.display = "none";
  }
  document.getElementById("ticketItems").innerHTML = venta.items.map(it => `
    <div class="ticket-item-row"><span>${esc(it.nombre)} x${it.cantidad}</span><span>${money(it.cantidad * it.precio)}</span></div>
  `).join("");
  document.getElementById("ticketTotal").textContent = money(venta.total);
  document.getElementById("ticketMetodo").textContent = { efectivo: "Efectivo", transferencia: "Transferencia", tarjeta: "Tarjeta" }[venta.metodoPago] || venta.metodoPago;
  document.getElementById("ticketCambioRow").style.display = venta.metodoPago === "efectivo" ? "flex" : "none";
  document.getElementById("ticketCambio").textContent = money(venta.cambio || 0);

  return {
    idPlantilla: "ticketPrint",
    nombreBase: `Ticket-${ventaId}-ENTIMOTORS`,
    titulo: `Ticket de venta #${ventaId}`,
    texto: `Gracias por tu compra en ENTIMOTORS. Total ${money(venta.total)}.`,
  };
}

function imprimirTicketPOS(ventaId, venta, ventana) {
  llenarTicketPOS(ventaId, venta);
  imprimirPlantilla("ticketPrint", "print-ticket", ventana);
}

/* ================= FINANZAS Y CAJA CHICA =================

   Un movimiento de caja puede ser de dos clases muy distintas:

   · el que alguien escribió a mano en "Registrar movimiento" (un gasto de
     gasolina, una compra suelta). Ese sí se puede borrar: es un apunte, y
     borrarlo solo corrige un error de dedo.

   · el que existe COMO CONTRAPARTE de otra operación: el ingreso de una venta,
     el de un abono, el de una orden entregada. Ese no es un apunte suelto — es
     la mitad de una operación de dos patas.

   Borrar los del segundo grupo descuadraba la contabilidad en silencio: la venta
   seguía existiendo con su inventario descontado pero su dinero desaparecía del
   libro; peor con un abono, donde el crédito seguía diciendo "abonado L.500" y
   en caja no había entrado nada. Para corregir uno de esos hay que deshacer la
   operación de origen, no borrar la línea del libro. */

function movimientoLigadoA(m) {
  if (m.ventaId != null) return `la venta rápida #${m.ventaId}`;
  if (m.idAbono != null || m.creditoId != null) return `un abono del crédito #${m.creditoId ?? "?"}`;
  if (m.ordenId != null) return `la orden de servicio #${m.ordenId}`;
  return null;
}
function movimientoEsBorrable(m) { return movimientoLigadoA(m) === null; }
function motivoNoBorrable(m) {
  return `No se puede borrar: este movimiento respalda ${movimientoLigadoA(m)}. Para corregirlo hay que deshacer esa operación, no la línea de caja.`;
}

/* Producción por mecánico + separación Taller/Negocio/Total.

   Reglas para no duplicar ingresos (mismo espíritu que "Ganancias por línea de
   negocio" en renderFinanzasCharts):

   TALLER  = órdenes FINALIZADAS (cobradas) con origenTrabajo "taller" (o sin
             el campo — todo registro anterior a esta versión es taller): desde 3.17.2
             (pedido 24) SOLO su mano de obra (y lo viejo sin tipo ni producto); sus
             repuestos van a NEGOCIO.
             + 3.17.2: la mano de obra y el trabajo rápido cobrados en venta rápida o
               en crédito de mostrador (FinanzasCalc.ladoRenglonVenta).
   NEGOCIO = órdenes finalizadas con origenTrabajo "negocio"
             + 3.17.2 (pedido 24): los REPUESTOS de las órdenes de taller
             + los REPUESTOS de ventas_rapidas (antes iba la venta entera)
             + los repuestos de créditos que NO nacieron de una orden (origen !== "orden": los
               que sí nacieron de una orden ya están contados arriba, en Taller
               o Negocio según corresponda — sumarlos aquí otra vez los duplicaría).

   Se usa o.finalizada === true como condición de "cobrado", NO o.estado ===
   "entregado": una orden puede llegar a la etapa "entregado" sin haberse
   cobrado todavía (el cobro ocurre en un segundo toque de "Avanzar" ya en esa
   etapa) — contarla antes de eso inflaría los números. Esto es a propósito
   distinto del criterio de "Ganancias por línea de negocio" (que cuenta por
   estado==="entregado" sin mirar finalizada) — ver informe de Fase 3A. */
async function calcularProduccion(desde, hasta, datos) {
  const [ordenesTodas, ventasTodas, creditosTodos] = datos   // 3.15 (Bloque 7): la lectura de la pantalla, si se la pasan
    ? [datos.ordenesTodas, datos.ventasTodas, datos.creditosTodos]
    : await Promise.all([DB.getAll("ordenes"), DB.getAll("ventas_rapidas"), DB.getAll("creditos")]);
  const ordenes = ordenesTodas.filter(o => !o.anulada), ventas = ventasTodas.filter(v => !v.anulada), creditos = creditosTodos.filter(c => !c.anulado);
  const enRango = (iso) => FechaNegocio.enRango(iso, desde, hasta);   // 3.15: día empresarial de Honduras
  const monto = (it) => (Number(it.cantidad) || 0) * (Number(it.precio) || 0);
  const totalItems = (x) => (x.items || []).reduce((s, it) => s + monto(it), 0);
  // se agrupa por identidadMecanico(): por uuid cuando lo hay, y si no por
  // nombre. Así dos tocayos con cuenta propia dejan de sumar en la misma fila,
  // y los registros viejos (sin uuid) siguen contando como siempre.

  const finalizadasEnRango = ordenes.filter(o => o.finalizada && enRango(o.finalizadoEn ? new Date(o.finalizadoEn).toISOString() : null));
  const ordenesTaller = finalizadasEnRango.filter(o => origenTrabajoDe(o) === "taller");
  const ordenesNegocio = finalizadasEnRango.filter(o => origenTrabajoDe(o) === "negocio");

  // 3.17.2 (pedido 24): de una orden de taller, al Taller solo la mano de obra; sus repuestos (del inventario o de fuera) al Negocio.
  // Un renglón viejo sin tipo y sin producto sigue en Taller: es trabajo de la orden (no se adivina que fuera un repuesto).
  const repuestosOrdenes = [];
  let tallerOrdenes = 0, negocioRepuestosOrdenes = 0;
  ordenesTaller.forEach(o => {
    const rep = (o.items || []).filter(it => FinanzasCalc.ladoRenglonVenta(it) === "negocio");
    const totRep = rep.reduce((s, it) => s + monto(it), 0);
    tallerOrdenes += totalItems(o) - totRep;
    if (rep.length) { repuestosOrdenes.push({ o, items: rep, total: totRep }); negocioRepuestosOrdenes += totRep; }
  });
  const negocioOrdenes = ordenesNegocio.reduce((s, o) => s + totalItems(o), 0);

  const porMecanico = {};
  const asegurar = (o) => {
    const { id, nombre, clave } = identidadMecanico(o);
    if (!porMecanico[clave]) porMecanico[clave] = { mecanicoId: id, nombre: nombre || "(sin asignar)", pendientes: 0, completados: 0, producido: 0, manoObra: 0, repuestos: 0, sinClasificar: 0, ordenes: [], sueltos: [] };
    // si una orden del mismo uuid trae un nombre más reciente, se prefiere ese:
    // la etiqueta que se enseña es siempre humana, nunca el uuid
    else if (id && nombre) porMecanico[clave].nombre = nombre;
    return porMecanico[clave];
  };
  // 3.17.1 (pedido 14): lo producido, separado en mano de obra y repuestos; lo viejo sin tipo se dice, no se adivina
  ordenesTaller.forEach(o => {
    const e = asegurar(o), d = FinanzasCalc.desglose(o.items);
    e.completados++; e.producido += totalItems(o); e.manoObra += d.manoObra; e.repuestos += d.repuestos; e.sinClasificar += d.sinClasificar;
    e.ordenes.push({ o, d });
  });
  // "pendientes" es una foto del estado ACTUAL, no depende del rango de fechas
  ordenes.filter(o => origenTrabajoDe(o) === "taller" && !o.finalizada).forEach(o => { asegurar(o).pendientes++; });

  /* 3.17.2 (pedidos 19 y 21): la venta rápida y el crédito de mostrador ya no van ENTEROS a «Negocio». Cada renglón cae de su lado
     (FinanzasCalc.ladoRenglonVenta): la mano de obra y el trabajo rápido al TALLER, el repuesto al NEGOCIO. Lo del taller cuenta para
     el mecánico SOLO si la venta está a nombre de un mecánico (trabajo rápido confirmado o «Cobrar servicio» con mecánico): sin
     mecánico la nube la deja a nombre de quien cobró, y eso no es trabajo de nadie. */
  const trabajos = datos?.trabajosRapidos || await trabajosRapidosLocales();
  const ventaDeTrabajo = new Map(trabajos.filter(t => t.ventaUid).map(t => [t.ventaUid, t]));
  const mecanicos = new Set([...ordenesTodas.map(o => o.mecanicoId), ...trabajos.map(t => t.mecanicoUid)].filter(Boolean));
  try { ((await syncBd?.meta.get("mecanicos_mensajes")) || []).forEach(p => { if (p && p.id) mecanicos.add(p.id); }); } catch (e) { /* sin lista guardada */ }
  const ventasTaller = [], ventasNegocio = [];
  let tallerVentas = 0, negocioVentas = 0;
  const repartir = (x, origen) => {
    const trabajo = origen === "venta" ? ventaDeTrabajo.get(x.uid) : null;
    const deMecanico = !!(x.mecanicoId && mecanicos.has(x.mecanicoId));
    // un renglón sin tipo ni producto es trabajo SOLO si la venta es de un mecánico o de un trabajo rápido; si no, sigue en Negocio
    const esTrabajo = deMecanico || !!trabajo;
    const t = [], n = [];
    (x.items || []).forEach(it => { const l = FinanzasCalc.ladoRenglonVenta(it); ((l === "taller" || (l === null && esTrabajo)) ? t : n).push(it); });
    const st = t.reduce((s, it) => s + monto(it), 0), sn = n.reduce((s, it) => s + monto(it), 0);
    tallerVentas += st; negocioVentas += sn;
    if (t.length) ventasTaller.push({ x, origen, items: t, total: st, trabajo, mecanico: deMecanico ? (x.mecanico || trabajo?.mecanicoNombre || "Mecánico") : "" });
    if (n.length) ventasNegocio.push({ x, origen, items: n, total: sn });
    if (t.length && deMecanico) {
      const e = asegurar({ mecanicoId: x.mecanicoId, mecanico: x.mecanico || trabajo?.mecanicoNombre || "" });
      e.completados++; e.producido += st; e.manoObra += st;
      e.sueltos.push(...t.map(it => ({ ...it, cuando: x.fechaISO, trabajoRapido: !!trabajo })));
    }
  };
  ventas.filter(v => enRango(v.fechaISO)).forEach(v => repartir(v, "venta"));
  creditos.filter(c => c.origen !== "orden" && enRango(c.fechaISO)).forEach(c => repartir(c, "credito"));

  const taller = tallerOrdenes + tallerVentas;
  const negocio = negocioOrdenes + negocioRepuestosOrdenes + negocioVentas;
  const total = taller + negocio;
  return {
    taller, negocio, tallerOrdenes, tallerVentas, negocioOrdenes, negocioRepuestosOrdenes, negocioVentas, total,
    detalle: { ordenesTaller, ordenesNegocio, repuestosOrdenes, ventasTaller, ventasNegocio },
    porMecanico: Object.values(porMecanico).map(v => ({
      ...v, promedio: v.completados ? v.producido / v.completados : 0,
    })).sort((a, b) => b.producido - a.producido),
  };
}

/* «¿Qué hizo exactamente?»: cada orden cobrada en el rango con su mano de obra y sus repuestos, y aparte los trabajos sin orden. */
async function abrirTrabajoMecanico(m, desde, hasta) {
  const [motos, clientes] = await Promise.all([DB.getAll("motos"), DB.getAll("clientes")]);
  const motoPorId = indicePor(motos), clientePorId = indicePor(clientes);
  const dia = (d) => FechaNegocio.dia(d, { day: "2-digit", month: "short" });
  document.getElementById("mecTrabajoNombre").textContent = m.nombre;
  document.getElementById("mecTrabajoRango").textContent = desde === hasta ? dia(desde) : `${dia(desde)} – ${dia(hasta)}`;
  const renglon = (it) => `<li>${esc(it.nombre)}${Number(it.cantidad) !== 1 ? " × " + esc(it.cantidad) : ""} · ${money(it.cantidad * it.precio)}</li>`;
  const bloque = (titulo, items) => items.length ? `<div class="meta" style="margin-top:0.4rem;">${titulo}</div><ul style="margin:0; padding-left:1.1rem;">${items.map(renglon).join("")}</ul>` : "";
  const ordenes = m.ordenes.slice().sort((a, b) => (b.o.finalizadoEn || 0) - (a.o.finalizadoEn || 0)).map(({ o, d }) => {
    const moto = motoPorId.get(o.motoId), de = (t) => (o.items || []).filter((it) => t.includes(tipoRenglon(it)));
    return `<div class="card" style="margin-bottom:0.6rem; cursor:pointer;" data-mec-orden="${o.id}" title="Abrir la orden">
      <div style="display:flex; justify-content:space-between; gap:0.6rem;"><b>Orden #${o.id} · ${esc(moto ? `${moto.marca || ""} ${moto.modelo || ""}`.trim() : "Moto")}</b><b style="white-space:nowrap;">${money(d.total)}</b></div>
      <div class="meta">${esc(clientePorId.get(o.clienteId)?.nombre || "")} · ${FechaNegocio.fecha(o.finalizadoEn)}</div>
      ${bloque(`Mano de obra · ${money(d.manoObra)}`, de(["mano_obra"]))}${bloque(`Repuestos · ${money(d.repuestos)}`, de(["repuesto_inventario", "repuesto_manual"]))}${bloque(`Sin clasificar · ${money(d.sinClasificar)}`, de([null]))}
    </div>`;
  }).join("");
  // 3.17.2 (pedido 19): lo cobrado en venta rápida a su nombre (trabajo rápido o «Cobrar servicio») ya SUMA en su mano de obra
  const sueltos = m.sueltos || [];
  const totalSueltos = sueltos.reduce((s, it) => s + it.cantidad * it.precio, 0);
  const totalOrdenesMO = m.manoObra - totalSueltos;
  document.getElementById("mecTrabajoLista").innerHTML = `
    <p style="margin:0 0 0.7rem;">Mano de obra <b>${money(m.manoObra)}</b> · Repuestos <b>${money(m.repuestos)}</b>${m.sinClasificar ? ` · Sin clasificar <b>${money(m.sinClasificar)}</b>` : ""}</p>
    ${ordenes || (sueltos.length ? "" : `<p class="hint">Sin órdenes cobradas en estas fechas.</p>`)}
    ${sueltos.length ? `<div class="card" data-mec-sueltos><b>Trabajos sin orden · ${money(totalSueltos)}</b><div class="meta">Cobrados en venta rápida (trabajos rápidos y «Cobrar servicio»); ya están sumados en su mano de obra${m.ordenes.length ? ` (órdenes: ${money(totalOrdenesMO)})` : ""}.</div>${bloque("", sueltos)}</div>` : ""}`;
  enlazarOrdenesDetalle("mecTrabajoLista");
  document.getElementById("modalMecanicoTrabajo").classList.add("active");
}
document.getElementById("btnCerrarMecTrabajo").addEventListener("click", () => document.getElementById("modalMecanicoTrabajo").classList.remove("active"));

async function renderRendimiento(desde, hasta, datos) {
  const r = await calcularProduccion(desde, hasta, datos);
  document.getElementById("rendimientoResumen").innerHTML = `
    <button type="button" class="widget-card tint-red area-tocable" data-area="taller" aria-label="Ver la lista de lo que suma Taller"><span class="eyebrow">Taller ›</span><span class="big">${money(r.taller)}</span><span class="sub">Mano de obra de las órdenes de taller cerradas + mano de obra y trabajos rápidos cobrados en venta rápida · toca para ver la lista</span></button>
    <button type="button" class="widget-card tint-amber area-tocable" data-area="negocio" aria-label="Ver la lista de lo que suma Negocio"><span class="eyebrow">Negocio ›</span><span class="big">${money(r.negocio)}</span><span class="sub">Repuestos de las órdenes de taller + repuestos vendidos en venta rápida + órdenes marcadas "negocio" · toca para ver la lista</span></button>
    <div class="widget-card tint-green"><span class="eyebrow">Total</span><span class="big">${money(r.total)}</span><span class="sub">Taller + Negocio, sin duplicar</span></div>
  `;
  const body = document.getElementById("rendimientoBody");
  document.getElementById("rendimientoEmpty").style.display = r.porMecanico.length ? "none" : "block";
  body.innerHTML = r.porMecanico.map((m, i) => `
    <tr data-mec-trabajo="${i}" style="cursor:pointer;">
      <td><button type="button" class="btn ghost small" aria-label="Ver qué hizo ${esc(m.nombre)}">${esc(m.nombre)} ›</button></td>
      <td class="num">${m.pendientes}</td>
      <td class="num">${m.completados}</td>
      <td class="num"><b>${money(m.manoObra)}</b></td>
      <td class="num">${money(m.repuestos)}</td>
      <td class="num">${m.sinClasificar ? money(m.sinClasificar) : "—"}</td>
      <td class="num">${money(m.producido)}</td>
      <td class="num">${money(m.promedio)}</td>
    </tr>`).join("");
  body.querySelectorAll("[data-mec-trabajo]").forEach((tr) => tr.addEventListener("click", () => abrirTrabajoMecanico(r.porMecanico[Number(tr.dataset.mecTrabajo)], desde, hasta)));
  document.querySelectorAll("#rendimientoResumen [data-area]").forEach((b) => b.addEventListener("click", () => abrirDetalleArea(b.dataset.area, r, desde, hasta)));
}

/* 3.17.2 (pedido 20): tocar «Taller» o «Negocio» abre la lista de TODO lo que suma ese cuadro en las fechas elegidas, para no tener
   que abrir orden por orden ni sumar con la calculadora. La lista sale del MISMO cálculo que el cuadro (calcularProduccion): su suma
   es siempre el número del cuadro. Tocar una orden la abre. */
async function abrirDetalleArea(area, r, desde, hasta) {
  const [motos, clientes] = await Promise.all([DB.getAll("motos"), DB.getAll("clientes")]);
  const motoPorId = indicePor(motos), clientePorId = indicePor(clientes);
  const dia = (d) => FechaNegocio.dia(d, { day: "2-digit", month: "short" });
  const renglon = (it) => `<li>${esc(it.nombre)}${Number(it.cantidad) !== 1 ? " × " + esc(it.cantidad) : ""} · ${money(it.cantidad * it.precio)}</li>`;
  const bloque = (titulo, items) => items.length ? `<div class="meta" style="margin-top:0.4rem;">${titulo}</div><ul style="margin:0; padding-left:1.1rem;">${items.map(renglon).join("")}</ul>` : "";
  const esTaller = area === "taller";
  const det = r.detalle;
  const porFecha = (a, b) => (b.finalizadoEn || 0) - (a.finalizadoEn || 0);
  const ordenesArea = (esTaller ? det.ordenesTaller : det.ordenesNegocio).slice().sort(porFecha);
  const repOrdenes = esTaller ? [] : (det.repuestosOrdenes || []).slice().sort((a, b) => porFecha(a.o, b.o));
  const ventasArea = (esTaller ? det.ventasTaller : det.ventasNegocio).slice().sort((a, b) => String(b.x.fechaISO).localeCompare(String(a.x.fechaISO)));
  let manoObra = 0, sinClasificar = 0;
  const cabezaOrden = (o, total) => {
    const moto = motoPorId.get(o.motoId);
    return `<div style="display:flex; justify-content:space-between; gap:0.6rem;"><b>Orden #${o.id} · ${esc(moto ? `${moto.marca || ""} ${moto.modelo || ""}`.trim() : "Moto")}</b><b style="white-space:nowrap;">${money(total)}</b></div>
      <div class="meta">${esc(clientePorId.get(o.clienteId)?.nombre || "")} · ${FechaNegocio.fecha(o.finalizadoEn)}${o.mecanico ? " · " + esc(o.mecanico) : ""}</div>`;
  };
  // 3.17.2 (pedido 24): en «Taller» la orden de taller muestra SOLO su mano de obra; sus repuestos salen en «Negocio»
  const tarjetasOrdenes = ordenesArea.map((o) => {
    const d = FinanzasCalc.desglose(o.items), de = (t) => (o.items || []).filter((it) => t.includes(tipoRenglon(it)));
    const cuerpo = esTaller
      ? (manoObra += d.manoObra, sinClasificar += d.sinClasificar,
         [d.manoObra + d.sinClasificar, `${bloque(`Mano de obra · ${money(d.manoObra)}`, de(["mano_obra"]))}${bloque(`Sin clasificar · ${money(d.sinClasificar)}`, de([null]))}`])
      : [d.total, `${bloque(`Mano de obra · ${money(d.manoObra)}`, de(["mano_obra"]))}${bloque(`Repuestos · ${money(d.repuestos)}`, de(["repuesto_inventario", "repuesto_manual"]))}${bloque(`Sin clasificar · ${money(d.sinClasificar)}`, de([null]))}`];
    return `<div class="card" style="margin-bottom:0.6rem; cursor:pointer;" data-mec-orden="${o.id}" title="Abrir la orden">${cabezaOrden(o, cuerpo[0])}${cuerpo[1]}</div>`;
  }).join("");
  const tarjetasRepOrdenes = repOrdenes.map(({ o, items, total }) =>
    `<div class="card" style="margin-bottom:0.6rem; cursor:pointer;" data-mec-orden="${o.id}" data-area-rep-orden title="Abrir la orden">${cabezaOrden(o, total)}${bloque(`Repuestos · ${money(total)}`, items)}</div>`).join("");
  const totalVentas = ventasArea.reduce((s, v) => s + v.total, 0);
  const tarjetasVentas = ventasArea.map((v) => {
    const titulo = v.trabajo ? "Trabajo rápido" : v.origen === "credito" ? "Crédito de mostrador" : "Venta rápida";
    const quien = v.trabajo ? "" : (v.x.clienteNombre || clientePorId.get(v.x.clienteId)?.nombre || "");   // el trabajo rápido ya lo dice el título
    return `<div class="card" style="margin-bottom:0.6rem;" data-area-venta>
      <div style="display:flex; justify-content:space-between; gap:0.6rem;"><b>${titulo}${v.trabajo?.placa ? " · " + esc(v.trabajo.placa) : ""}</b><b style="white-space:nowrap;">${money(v.total)}</b></div>
      <div class="meta">${FechaNegocio.fechaHora(v.x.fechaISO)}${quien ? " · " + esc(quien) : ""}${v.mecanico ? " · " + esc(v.mecanico) : ""}</div>
      <ul style="margin:0.3rem 0 0; padding-left:1.1rem;">${v.items.map(renglon).join("")}</ul>
    </div>`;
  }).join("");
  const resumen = esTaller
    ? `Mano de obra de órdenes <b>${money(r.tallerOrdenes)}</b>${sinClasificar ? ` (incluye sin clasificar ${money(sinClasificar)})` : ""} · Venta rápida <b>${money(totalVentas)}</b>`
    : `Repuestos de órdenes de taller <b>${money(r.negocioRepuestosOrdenes || 0)}</b> · Órdenes "negocio" <b>${money(r.negocioOrdenes)}</b> · Repuestos en venta rápida <b>${money(totalVentas)}</b>`;
  document.getElementById("mecTrabajoNombre").textContent = `${esTaller ? "Taller" : "Negocio"} · ${money(esTaller ? r.taller : r.negocio)}`;
  document.getElementById("mecTrabajoRango").textContent = desde === hasta ? dia(desde) : `${dia(desde)} – ${dia(hasta)}`;
  document.getElementById("mecTrabajoLista").innerHTML = `
    <p style="margin:0 0 0.7rem;" data-area-resumen>${resumen}</p>
    ${repOrdenes.length ? `<div class="meta" style="margin:0 0 0.4rem;"><b>Repuestos de órdenes de taller</b> · ${repOrdenes.length}</div>${tarjetasRepOrdenes}` : ""}
    ${ordenesArea.length ? `<div class="meta" style="margin:0 0 0.4rem;"><b>${esTaller ? "Mano de obra de órdenes de taller" : "Órdenes marcadas «negocio»"}</b> · ${ordenesArea.length}</div>${tarjetasOrdenes}` : ""}
    ${ventasArea.length ? `<div class="meta" style="margin:0.6rem 0 0.4rem;"><b>${esTaller ? "Mano de obra y trabajos rápidos cobrados en venta rápida" : "Repuestos vendidos en venta rápida y crédito de mostrador"}</b> · ${ventasArea.length}</div>${tarjetasVentas}` : ""}
    ${!ordenesArea.length && !ventasArea.length && !repOrdenes.length ? `<p class="hint">Nada en estas fechas.</p>` : ""}`;
  enlazarOrdenesDetalle("mecTrabajoLista");
  document.getElementById("modalMecanicoTrabajo").classList.add("active");
}
function enlazarOrdenesDetalle(idLista) {
  document.querySelectorAll(`#${idLista} [data-mec-orden]`).forEach((c) => c.addEventListener("click", () => {
    document.getElementById("modalMecanicoTrabajo").classList.remove("active");
    showView("ordenes"); openOrder(Number(c.dataset.mecOrden));
  }));
}

document.querySelectorAll("#finPeriodoRapido [data-periodo]").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll("#finPeriodoRapido [data-periodo]").forEach(b => b.classList.toggle("active", b === btn));
    if (btn.dataset.periodo === "rango") return; // deja los campos Desde/Hasta como estén, para editarlos a mano
    // 3.15: días empresariales de Honduras (antes UTC: de noche el «hoy» del filtro ya era mañana)
    const hoy = FechaNegocio.hoy();
    let desde = hoy, hasta = hoy;
    if (btn.dataset.periodo === "semana") desde = FechaNegocio.sumarDias(hoy, -6);
    else if (btn.dataset.periodo === "mes") desde = FechaNegocio.inicioMes();
    else if (btn.dataset.periodo === "ayer") desde = hasta = FechaNegocio.sumarDias(hoy, -1);   // 3.17.2: el cliente revisa «lo de ayer»
    document.getElementById("finDesde").value = desde;
    document.getElementById("finHasta").value = hasta;
    renderFinanzas();
  });
});

/* 3.15 (Bloque 5): facturado, costo histórico y utilidad bruta vienen del servidor (finanzas_resumen): necesitan las devoluciones
   renglón por renglón, que el dispositivo no guarda. Devuelve { ok, datos } o { ok:false, motivo } con el porqué en palabras del taller. */
async function resumenFinancieroNube(desde, hasta) {
  if (!finanzasNube() || !syncRest) return { ok: false, motivo: "Se calcula en la nube con el costo histórico de cada renglón (no disponible en este modo)." };
  if (currentUser?.rol !== "admin") return { ok: false, motivo: "Solo el administrador ve la utilidad." };
  if (!isOnline()) return { ok: false, motivo: "Sin conexión: la utilidad se calcula en la nube. Lo de arriba sí está al día con lo guardado aquí." };
  const r = await syncRest.rpc("finanzas_resumen", { p_desde: desde, p_hasta: hasta }, { timeout: 15000 });
  if (r.ok && r.datos && typeof r.datos === "object") return { ok: true, datos: r.datos };
  return { ok: false, motivo: /finanzas_resumen|PGRST202|404/.test(String(r.codigo || r.mensaje || "")) ? "La nube todavía no tiene el cálculo de utilidad (migración 3.15 pendiente)." : "No se pudo calcular ahora: " + (r.mensaje || "error de la nube") };
}

async function renderFinanzas() {
  const desdeEl = document.getElementById("finDesde");
  const hastaEl = document.getElementById("finHasta");
  if (!desdeEl.value) desdeEl.value = FechaNegocio.sumarDias(FechaNegocio.hoy(), -30);
  if (!hastaEl.value) hastaEl.value = FechaNegocio.hoy();

  const desde = desdeEl.value, hasta = hastaEl.value, tipoFiltro = document.getElementById("finTipoFiltro").value;
  /* 3.15 (Bloque 7): el cálculo del servidor sale YA, en paralelo con la lectura local (antes se esperaba después de leer todo), y la
     pantalla completa (tarjetas, tabla, gráficos, rendimiento) usa UNA sola lectura de cada almacén en vez de 2–3 por render. Mismos
     cálculos y mismos datos — de hecho más coherentes: todo sale de la misma foto. */
  const srvP = resumenFinancieroNube(desde, hasta).catch((e) => ({ ok: false, motivo: "No se pudo calcular ahora: " + (e?.message || "error") }));
  const [movs, creditosTodos, ordenesTodas, ventasTodas, inventario] = await Promise.all([DB.getAll("caja_movimientos"), DB.getAll("creditos"), DB.getAll("ordenes"),
    DB.getAll("ventas_rapidas"), DB.getAll("inventario")]);
  const datos = { movs, creditosTodos, ordenesTodas, ventasTodas, inventario };
  const filtrados = movs.filter(m => {
    if (!FechaNegocio.enRango(m.fechaISO, desde, hasta)) return false;
    if (tipoFiltro && m.tipo !== tipoFiltro) return false;
    return true;
  }).sort((a, b) => b.fechaISO.localeCompare(a.fechaISO));

  /* 3.15 (Bloque 5): indicadores con UN solo significado cada uno. Antes «Ingresos totales / Costos / Utilidad neta» mezclaban bases:
     el ingreso era la caja (abonos incluidos), el costo solo el de repuestos del TPV (no el de órdenes ni créditos) más TODOS los egresos
     (una «Compra de repuestos» se restaba dos veces: al comprar y al vender). Ahora:
       · EFECTIVO (FinanzasCalc, sin red): cobrado hoy / en el rango, gastos, por cobrar, entregado sin cobrar;
       · RESULTADO (servidor, finanzas_resumen): facturado, costo HISTÓRICO de repuestos (el sellado en cada renglón, nunca el costo actual)
         y utilidad bruta. Sin red o sin nube no se inventa: se dice. */
  const loc = FinanzasCalc.resumenLocal({ movs, creditos: creditosTodos, ordenes: ordenesTodas, desde, hasta, F: FechaNegocio });
  const creditosPendientes = creditosTodos.filter(c => !c.anulado && c.saldo > 0.001);
  const srv = await srvP;
  const rango = desde === hasta ? FechaNegocio.dia(desde, { day: "2-digit", month: "short" }) : `${FechaNegocio.dia(desde, { day: "2-digit", month: "short" })} – ${FechaNegocio.dia(hasta, { day: "2-digit", month: "short" })}`;
  const tarjetaServidor = (titulo) => `<div class="widget-card" data-fin="sin-servidor"><span class="eyebrow" style="color:var(--text-faint);">${titulo}</span><span class="big">—</span><span class="sub">${esc(srv.motivo)}</span></div>`;

  document.getElementById("finanzasResumen").innerHTML = `
    <div class="widget-card tint-green" data-fin="cobrado-hoy"><span class="eyebrow">Cobrado hoy</span><span class="big">${money(loc.cobradoHoy)}</span><span class="sub">Dinero que entró en caja hoy (${esc(FechaNegocio.dia(loc.hoy, { day: "2-digit", month: "short" }))}, hora de Honduras)</span></div>
    <div class="widget-card tint-green" data-fin="cobrado"><span class="eyebrow">Cobrado en el rango</span><span class="big">${money(loc.cobrado)}</span><span class="sub">${esc(rango)} · entró ${money(loc.cobradoBruto)}${loc.devuelto ? ` − devuelto ${money(loc.devuelto)}` : ""}</span></div>
    <div class="widget-card tint-red" data-fin="gastos"><span class="eyebrow">Gastos en el rango</span><span class="big">${money(loc.gastos)}</span><span class="sub">Egresos de caja (sin apertura/cierre de caja)</span></div>
    <button type="button" class="widget-card ${loc.porCobrar > 0 ? "tint-amber" : ""}" id="cardCuentasPorCobrar" data-fin="por-cobrar" style="text-align:left; font-family:inherit; cursor:pointer;">
      <span class="eyebrow">Por cobrar</span><span class="big">${money(loc.porCobrar)}</span><span class="sub">Saldo vivo de ${creditosPendientes.length} crédito${creditosPendientes.length === 1 ? "" : "s"} · no es dinero cobrado</span>
    </button>
    <button type="button" class="widget-card ${loc.entregadoSinCobrar > 0 ? "tint-amber" : ""}" data-fin="entregado-sin-cobrar" id="cardFinSinCobrar" style="text-align:left; font-family:inherit; cursor:pointer;"><span class="eyebrow">Entregado sin cobrar</span><span class="big">${money(loc.entregadoSinCobrar)}</span><span class="sub">${loc.ordenesEntregadasSinCobrar} orden${loc.ordenesEntregadasSinCobrar === 1 ? "" : "es"} entregada${loc.ordenesEntregadasSinCobrar === 1 ? "" : "s"} sin cobro ni crédito · toca para verlas</span></button>
    ${srv.ok ? `
    <div class="widget-card" data-fin="facturado"><span class="eyebrow" style="color:var(--text-faint);">Facturado en el rango</span><span class="big">${money(srv.datos.facturado)}</span><span class="sub">TPV + órdenes cerradas + créditos, sin anuladas ni devoluciones</span></div>
    <div class="widget-card tint-red" data-fin="costo-repuestos"><span class="eyebrow">Costo de repuestos</span><span class="big">${money(srv.datos.costo_repuestos)}</span><span class="sub">Costo HISTÓRICO sellado en cada renglón (no el costo actual del inventario)</span></div>
    <div class="widget-card ${srv.datos.utilidad_bruta >= 0 ? "tint-green" : "tint-red"}" data-fin="utilidad-bruta"><span class="eyebrow">Utilidad bruta</span><span class="big">${money(srv.datos.utilidad_bruta)}</span><span class="sub">Facturado − costo de repuestos${srv.datos.margen_bruto_pct != null ? ` · margen ${Number(srv.datos.margen_bruto_pct).toFixed(1)}%` : ""} · la mano de obra no tiene costo registrado${srv.datos.renglones_sin_costo ? ` · ${srv.datos.renglones_sin_costo} renglón${srv.datos.renglones_sin_costo === 1 ? "" : "es"} sin costo conocido` : ""}</span></div>`
    : `${tarjetaServidor("Facturado en el rango")}${tarjetaServidor("Costo de repuestos")}${tarjetaServidor("Utilidad bruta")}`}
  `;
  document.getElementById("cardFinSinCobrar").addEventListener("click", verOrdenesSinCobrar);
  ["cardCuentasPorCobrar"].forEach(id => {
    document.getElementById(id).addEventListener("click", () => {
      showView("creditos");
      document.querySelectorAll(".nav-item[data-view]").forEach(b => b.classList.toggle("active", b.dataset.view === "creditos"));
      renderCreditos();
    });
  });

  const body = document.getElementById("movimientosBody");
  document.getElementById("movimientosEmpty").style.display = filtrados.length ? "none" : "block";
  // SYNC-7B: qué movimientos ya tienen su compensación, y las ventas (para anular/devolver desde su línea de caja)
  const revertidos = new Set(movs.map(m => m.reversoDe).filter(Boolean));
  const ventasPorId = {};
  if (finanzasNube()) ventasTodas.forEach(v => { ventasPorId[v.id] = v; });
  const metodoLabel = { efectivo: "Efectivo", transferencia: "Transferencia", tarjeta: "Tarjeta" };
  // 3.15 (Bloque 7): por tramos (ver verMasLista)
  body.innerHTML = filtrados.slice(0, limiteLista("movimientos")).map(m => `
    <tr data-mov-id="${m.id}" style="cursor:pointer;">
      <td>${FechaNegocio.fecha(m.fechaISO)}</td>
      <td><span class="pill ${m.tipo === "ingreso" ? "entregado" : "reparacion"}">${m.tipo === "ingreso" ? "Ingreso" : "Egreso"}</span></td>
      <td>${esc(m.categoria)}</td>
      <td>${esc(metodoLabel[m.metodoPago] || "—")}</td>
      <td>${esc(m.descripcion || "")}</td>
      <td class="num">${money(m.monto)}</td>
      <td class="num no-abrir">${finanzasNube() ? accionesCajaNube(m, revertidos, ventasPorId) : movimientoEsBorrable(m)
        ? `<button type="button" class="btn ghost small danger" data-eliminar-movi="${m.id}" title="Eliminar" aria-label="Eliminar movimiento">🗑</button>`
        : `<span class="mov-ligado" title="${esc(motivoNoBorrable(m))}">🔒</span>`}</td>
    </tr>`).join("") + verMasLista("movimientos", filtrados.length, { columnas: 7 });
  conectarVerMas(body, "movimientos", renderFinanzas);
  if (finanzasNube()) conectarAccionesCajaNube(body, ventasPorId);
  else conectarEliminarMovimiento(body);
  // 3.16.1 (cambio 11): tocar un movimiento abre su detalle (las acciones de la última columna siguen funcionando aparte)
  body.querySelectorAll("tr[data-mov-id] td:not(.no-abrir)").forEach(td => td.addEventListener("click", () =>
    abrirMovimiento(Number(td.closest("tr").dataset.movId), revertidos, ventasPorId)));

  await renderFinanzasCharts(datos);
  await renderRendimiento(desde, hasta, datos);
  await renderTrabajosFinanzas();
}

function conectarEliminarMovimiento(cont) {
  cont.querySelectorAll("[data-eliminar-movi]").forEach(btn => {
    btn.addEventListener("click", () => {
      requestAdminCode(async () => {
        const id = Number(btn.dataset.eliminarMovi);
        const mov = await DB.get("caja_movimientos", id);
        // se revalida contra la base: entre pintar la tabla y tocar el botón
        // el movimiento pudo quedar ligado a algo
        if (!mov) { toast("Ese movimiento ya no existe", "off"); renderFinanzas(); return; }
        if (!movimientoEsBorrable(mov)) { toast(motivoNoBorrable(mov), "off"); renderFinanzas(); return; }

        // la bitácora guarda lo suficiente para reconstruirlo si hiciera falta
        await registrarAuditoria("eliminar", "caja_movimientos", id,
          `${mov.tipo} ${money(mov.monto)} · ${mov.categoria || "sin categoría"} · ${mov.descripcion || ""}`);
        await DB.delete("caja_movimientos", id);
        markDirty();
        toast("Movimiento eliminado");
        renderFinanzas();
        renderDashboard();
      });
    });
  });
}

/* 3.16.1 (cambio 11) · detalle de un movimiento de caja. Antes tocar una línea no hacía nada y las ligadas solo mostraban 🔒 (la
   explicación iba en un title, que en el teléfono no se ve), así que no había forma de ver la factura desde Finanzas. Ahora: los datos,
   de dónde viene, «Ver factura» según el origen (ticket de la venta, factura del crédito, o la orden, que tiene la suya) y cómo se
   corrige, con las MISMAS acciones de la fila (en la nube nada se borra ni se edita: se revierte o se anula con motivo). */
let movFactura = null;
async function abrirMovimiento(id, revertidos, ventasPorId) {
  const m = await DB.get("caja_movimientos", id);
  if (!m) return;
  const venta = m.ventaId != null ? await DB.get("ventas_rapidas", m.ventaId) : null;
  const credito = m.ventaId == null && m.creditoId != null ? await DB.get("creditos", m.creditoId) : null;
  const nube = finanzasNube();
  const metodo = { efectivo: "Efectivo", transferencia: "Transferencia", tarjeta: "Tarjeta" }[m.metodoPago] || "—";
  let origen = "Movimiento manual de caja", corregir, factura = null, textoFactura = "";
  if (m.ventaId != null) {
    origen = `Venta rápida #${m.ventaId}`;
    corregir = nube ? "Si la venta estuvo mal, usa «Anular» o «Devolver»: el stock vuelve y la caja queda compensada (pide motivo)." : "Para corregirla hay que deshacer la venta, no la línea de caja.";
    if (venta) { factura = () => imprimirTicketPOS(venta.id, venta, abrirVentanaImpresion()); textoFactura = "🧾 Ver ticket de la venta"; }
  } else if (m.idAbono != null || m.creditoId != null) {
    origen = `Abono del crédito #${m.creditoId ?? "?"}`;
    corregir = "Los abonos se corrigen desde Créditos.";
    if (credito) { factura = () => imprimirFacturaCredito(credito, abrirVentanaImpresion()); textoFactura = "🧾 Ver factura del crédito"; }
  } else if (m.ordenId != null) {
    origen = `Cobro de la orden #${m.ordenId}`;
    corregir = `Para corregir un cobro se anula la orden #${m.ordenId} desde su detalle (pide el PIN del propietario). Su factura está en la orden.`;
    factura = () => { cerrarMovimiento(); openOrder(m.ordenId); };
    textoFactura = `🧾 Abrir la orden #${m.ordenId} y su factura`;
  } else {
    corregir = nube ? "En la caja nada se borra ni se edita: se revierte con un motivo y queda en el historial. Si el monto estaba mal, revierte este y registra uno nuevo."
      : "Puedes eliminarlo (pide el código de administrador).";
  }
  const fila = (t, v) => `<div style="display:flex; justify-content:space-between; gap:1rem; padding:0.35rem 0; border-bottom:1px solid var(--line);"><span style="color:var(--text-muted);">${t}</span><span style="text-align:right;">${v}</span></div>`;
  document.getElementById("movDetalle").innerHTML = `
    <div style="display:flex; align-items:center; gap:0.6rem; margin-bottom:0.6rem;">
      <span class="pill ${m.tipo === "ingreso" ? "entregado" : "reparacion"}">${m.tipo === "ingreso" ? "Ingreso" : "Egreso"}</span>
      <b style="font-size:1.4rem; font-variant-numeric:tabular-nums;">${money(m.monto)}</b></div>
    ${fila("Fecha", esc(FechaNegocio.fecha(m.fechaISO)))}${fila("Categoría", esc(m.categoria || "—"))}${fila("Método", esc(metodo))}
    ${fila("Descripción", esc(m.descripcion || "—"))}${fila("Viene de", esc(origen))}
    <p class="hint" style="margin:0.7rem 0 0;">${esc(corregir)}</p>`;
  movFactura = factura;
  const btn = document.getElementById("btnMovVerFactura");
  btn.style.display = factura ? "" : "none"; btn.textContent = textoFactura;
  const acc = document.getElementById("movAcciones");
  acc.innerHTML = nube ? accionesCajaNube(m, revertidos, ventasPorId)
    : movimientoEsBorrable(m) ? `<button type="button" class="btn danger" data-eliminar-movi="${m.id}">🗑 Eliminar movimiento</button>` : "";
  if (nube) conectarAccionesCajaNube(acc, ventasPorId); else conectarEliminarMovimiento(acc);
  acc.querySelectorAll(".mov-ligado").forEach((x) => x.remove());   // en el detalle la explicación ya está escrita
  document.getElementById("modalMovimiento").classList.add("active");
}
function cerrarMovimiento() { movFactura = null; document.getElementById("modalMovimiento").classList.remove("active"); }
document.getElementById("btnMovCerrar").addEventListener("click", cerrarMovimiento);
// sincrónico: imprimir necesita el toque todavía vigente
document.getElementById("btnMovVerFactura").addEventListener("click", () => { if (movFactura) movFactura(); });
// una acción (revertir, anular, devolver, eliminar) abre su propia ventana: esta se cierra antes
document.getElementById("movAcciones").addEventListener("click", (e) => { if (e.target.closest("button")) document.getElementById("modalMovimiento").classList.remove("active"); }, true);

/* SYNC-7B · caja en modo nube: nada se borra. Un movimiento manual se REVIERTE (reversar_caja); el de una venta se
   corrige desde la venta (anular = reversar_venta, devolución parcial = registrar_devolucion); los de crédito u
   orden, desde su origen. Cajero → PIN; admin → directo; todo en línea y auditado. */
function accionesCajaNube(m, revertidos, ventasPorId) {
  if (m.reversoDe) return `<span class="mov-ligado" title="Compensación de otro movimiento">↩</span>`;
  if (m.uid && revertidos.has(m.uid)) return `<span class="mov-ligado" title="Ya revertido">revertido</span>`;
  const v = m.ventaId != null ? ventasPorId[m.ventaId] : null;
  if (v) {
    if (v.anulada) return `<span class="mov-ligado" title="Venta anulada">anulada</span>`;
    if (m.categoria !== "Venta mostrador") return `<span class="mov-ligado">🔒</span>`;
    return `<button type="button" class="btn ghost small danger" data-anular-venta="${v.id}" title="Anular venta">Anular</button>
      <button type="button" class="btn ghost small" data-devolver-venta="${v.id}" title="Devolución">Devolver</button>`;
  }
  if (movimientoEsBorrable(m) && m.uid && !m._pend) return `<button type="button" class="btn ghost small danger" data-revertir-movi="${m.id}" title="Revertir" aria-label="Revertir movimiento">↩</button>`;
  return `<span class="mov-ligado" title="${esc(movimientoEsBorrable(m) ? "Pendiente de sincronizar" : motivoNoBorrable(m))}">🔒</span>`;
}
function conectarAccionesCajaNube(body, ventasPorId) {
  const refrescar = () => { renderFinanzas(); renderDashboard(); };
  body.querySelectorAll("[data-revertir-movi]").forEach(btn => btn.addEventListener("click", async () => {
    const mov = await DB.get("caja_movimientos", Number(btn.dataset.revertirMovi));
    if (!mov) return;
    const motivo = await pedirMotivo(`Revertir ${mov.tipo} de ${money(mov.monto)}`);
    if (!motivo) return;
    if (await accionAutorizada((d) => syncFin.construir.reversarCaja(d), { cajaUid: mov.uid, monto: mov.monto, motivo }, ["caja_movimientos"], "Movimiento revertido (queda en el historial)")) refrescar();
  }));
  body.querySelectorAll("[data-anular-venta]").forEach(btn => btn.addEventListener("click", async () => {
    const v = ventasPorId[Number(btn.dataset.anularVenta)];
    if (!v) return;
    const motivo = await pedirMotivo(`Anular venta de ${money(v.total)}`);
    if (!motivo) return;
    if (await accionAutorizada((d) => syncFin.construir.reversarVenta(d), { ventaUid: v.uid, total: v.total, motivo }, ["ventas_rapidas", "caja_movimientos", "inventario"], "Venta anulada: stock devuelto y caja compensada")) refrescar();
  }));
  body.querySelectorAll("[data-devolver-venta]").forEach(btn => btn.addEventListener("click", async () => {
    const v = ventasPorId[Number(btn.dataset.devolverVenta)];
    if (!v) return;
    const lista = (v.items || []).map((it, i) => `${i + 1}) ${it.nombre} ×${it.cantidad}`).join("  ");
    const resp = await showPrompt(`Renglón y cantidad a devolver, p. ej. 1:1 — ${lista}`, { titulo: "Devolución" });
    if (!resp) return;
    const [n, c] = String(resp).split(":").map(x => Number(x.trim()));
    const it = (v.items || [])[n - 1];
    if (!it || !(c > 0) || c > it.cantidad) { toast("Renglón o cantidad inválidos", "off"); return; }
    const motivo = await pedirMotivo("Devolución de " + it.nombre);
    if (!motivo) return;
    if (await accionAutorizada((d) => syncFin.construir.devolucion(d), { ventaUid: v.uid, items: [{ ventaItemUid: it.uid, cantidad: c, precio: it.precio }], motivo },
      ["ventas_rapidas", "caja_movimientos", "inventario"], "Devolución registrada")) refrescar();
  }));
}

/* ================= 3.17.0 · FINANZAS · TRABAJOS RÁPIDOS DE LOS MECÁNICOS =================
   «Por confirmar»: lo que un mecánico anotó y dice que le pagaron. «✅ Recibí el dinero» = confirmar_trabajo_rapido (crea la venta y su
   ingreso de caja UNA vez, con la fecha de HOY: el dinero entra cuando el dueño lo recibe); «✖ No lo recibí» = rechazar_trabajo_rapido con
   motivo (la caja no se toca). Ambas sin PIN y por la cola. Solo nube y solo admin/cajero; el mecánico no ve nada de esto.
   «Trabajos rápidos por mecánico»: trabajos_rapidos_resumen, SOLO en línea. Cuenta por día de COBRO y resta devoluciones el día de la
   venta, así que no se presenta como cuadre diario contra la caja. */
const RPC_DECIDIR_TRABAJO = ["confirmar_trabajo_rapido", "rechazar_trabajo_rapido"];
function puedeDecidirTrabajos() { return finanzasNube() && !!syncBd && (esAdmin() || esCajero()); }
function lempirasCorto(n) { const v = Number(n) || 0; return "L " + (Number.isInteger(v) ? String(v) : v.toFixed(2)); }
/* Las decisiones tomadas en línea las pone al día decidirTrabajoRapido; las que salieron de la cola después, este manejador (rpc-ok). */
const decisionesEnPantalla = new Set();
async function trasDecisionEnviada(opId) {
  if (decisionesEnPantalla.has(opId)) return;
  await bajarNube(["trabajos_rapidos", "ventas_rapidas", "caja_movimientos"]);
  if (document.getElementById("view-finanzas")?.classList.contains("active")) renderFinanzas(); else renderPorConfirmar();
}
let trabajosFinanzasPullEn = 0;
let periodoTrabajos = "hoy";
async function renderTrabajosFinanzas(sinPull) {
  const box = document.getElementById("finTrabajosBox"), boxRes = document.getElementById("finTrabajosResumenBox");
  if (!box || !boxRes) return;
  if (!puedeDecidirTrabajos()) { box.style.display = "none"; boxRes.style.display = "none"; return; }
  // sin aviso en vivo para esta tabla: al abrir Finanzas se pregunta a la nube (como mucho cada 15 s) y se repinta si algo bajó
  if (!sinPull && isOnline() && Date.now() - trabajosFinanzasPullEn > 15000) {
    trabajosFinanzasPullEn = Date.now();
    syncMotor.pull("trabajos_rapidos").then((r) => { if (r && r.ok) renderPorConfirmar(); }).catch(() => {});
  }
  boxRes.style.display = "";
  await Promise.all([renderPorConfirmar(), renderResumenTrabajos()]);
}
async function renderPorConfirmar() {
  const box = document.getElementById("finTrabajosBox"), cont = document.getElementById("finTrabajosPorConfirmar");
  if (!puedeDecidirTrabajos()) { box.style.display = "none"; return; }
  const [todos, ops] = await Promise.all([trabajosRapidosLocales(), syncBd.outbox.todos().catch(() => [])]);
  // solo lo que sigue por confirmar (los viejos ya decididos se quedan en la caché, pero no se listan)
  const lista = todos.filter((t) => t.estado === "por_confirmar" && t.uid).sort((a, b) => (a.ocurrioEn || 0) - (b.ocurrioEn || 0));
  box.style.display = lista.length ? "" : "none";
  cont.innerHTML = lista.map((t) => {
    const op = ops.filter((o) => RPC_DECIDIR_TRABAJO.includes(o.rpc) && o.uid === t.uid).pop();
    const enviando = op && op.estado !== "rejected";
    const error = op && op.estado === "rejected" ? `<div class="meta" style="color:var(--danger, #c0392b);">No se registró: ${esc(op.error?.mensaje || "rechazado")}</div>` : "";
    const meta = [t.placa ? "placa " + esc(t.placa) : "", t.ocurrioEn ? esc(FechaNegocio.fechaHora(t.ocurrioEn)) : ""].filter(Boolean).join(" · ");
    return `<div class="card" style="margin-bottom:0.6rem;" data-trabajo-confirmar="${esc(t.uid)}">
      ${esRutaFoto(t.fotoPath) ? `<div class="photos" style="float:right; margin:0 0 0.4rem 0.6rem;"><img data-foto-ruta="${esc(t.fotoPath)}" alt="Foto del trabajo" data-ver-foto></div>` : ""}
      <div data-trabajo-texto><b>${esc(t.mecanicoNombre || "Mecánico")}</b> · ${esc(t.descripcion)} · ${esc(lempirasCorto(t.precio))} · ${t.metodoPago === "transferencia" ? "Transferencia" : "Efectivo"}</div>
      ${meta ? `<div class="meta">${meta}</div>` : ""}${error}
      <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-top:0.5rem;">${enviando
        ? `<span class="mant-badge soon" data-trabajo-enviando>${op.rpc === "confirmar_trabajo_rapido" ? "Recibido" : "No recibido"} · pendiente de envío</span>`
        : `<button type="button" class="btn small" data-recibi="${esc(t.uid)}">✅ Recibí el dinero</button>
           <button type="button" class="btn ghost small danger" data-no-recibi="${esc(t.uid)}">✖ No lo recibí</button>`}</div>
    </div>`;
  }).join("");
  cont.querySelectorAll("img[data-foto-ruta]").forEach((img) => urlDeFoto(img.dataset.fotoRuta).then((u) => { if (u) img.src = u; else img.closest(".photos").remove(); }));
  cont.querySelectorAll("[data-recibi]").forEach((b) => alHacerClicUnaVez(b, () => decidirTrabajoRapido(b.dataset.recibi, true)));
  cont.querySelectorAll("[data-no-recibi]").forEach((b) => alHacerClicUnaVez(b, () => decidirTrabajoRapido(b.dataset.noRecibi, false)));
}
async function decidirTrabajoRapido(uid, confirmar) {
  if (!puedeDecidirTrabajos()) { bloquear("Solo el administrador o el cajero confirman trabajos rápidos"); return; }
  const t = (await trabajosRapidosLocales()).find((x) => x.uid === uid);
  if (!t || t.estado !== "por_confirmar") { toast("Ese trabajo ya se decidió", "off"); renderPorConfirmar(); return; }
  let motivo = null;
  if (!confirmar) { motivo = await pedirMotivo(`No recibí el dinero · ${t.descripcion}`); if (!motivo) return; }
  // un intento anterior que la nube rechazó ya se mostró en la tarjeta: se retira antes de intentar otra vez
  for (const o of await syncBd.outbox.todos()) if (RPC_DECIDIR_TRABAJO.includes(o.rpc) && o.uid === uid && o.estado === "rejected") await syncFin.descartarRechazo(o.seq);
  const deviceId = await syncBd.deviceId();
  let r;
  try {
    const op = confirmar ? syncFin.construir.confirmarTrabajoRapido({ trabajoUid: uid, deviceId }) : syncFin.construir.rechazarTrabajoRapido({ trabajoUid: uid, motivo, deviceId });
    op.meta.op_id = SyncDB.uuid();
    decisionesEnPantalla.add(op.meta.op_id);
    r = await ejecutarFinanciera(op, confirmar ? "confirmar el trabajo" : "rechazar el trabajo");
    // en línea ya se resolvió aquí; si quedó pendiente, el envío posterior lo pone al día el manejador de rpc-ok
    if (r.estado !== "ok") decisionesEnPantalla.delete(op.meta.op_id);
  } catch (e) {
    toast((confirmar ? "No se confirmó: " : "No se rechazó: ") + e.message, "off");
    await bajarNube(["trabajos_rapidos"]);
    renderPorConfirmar();
    return;
  }
  if (r.estado === "ok") {
    await bajarNube(confirmar ? ["trabajos_rapidos", "ventas_rapidas", "caja_movimientos"] : ["trabajos_rapidos"]);
    toast(confirmar ? `Recibido: ${lempirasCorto(t.precio)} entró a la caja` : "Anotado como no recibido: la caja no cambia");
  } else toast("Sin conexión: la decisión queda guardada y se envía sola al volver la red", "off");
  programarChipNube();
  if (document.getElementById("view-finanzas")?.classList.contains("active")) renderFinanzas(); else renderPorConfirmar();
  renderDashboard();
}
let resumenTrabajosTurno = 0;
async function renderResumenTrabajos() {
  const cont = document.getElementById("finTrabajosResumen");
  document.querySelectorAll("#finTrabajosPeriodo [data-periodo-trabajos]").forEach((b) => b.classList.toggle("active", b.dataset.periodoTrabajos === periodoTrabajos));
  const turno = ++resumenTrabajosTurno;
  const aviso = (txt) => { cont.innerHTML = `<div class="card"><p style="color:var(--text-muted); margin:0;" data-resumen-aviso>${esc(txt)}</p></div>`; };
  if (!isOnline() || !syncRest) { aviso("El resumen se ve con conexión"); return; }
  const hoy = FechaNegocio.hoy();
  const desde = periodoTrabajos === "semana" ? FechaNegocio.sumarDias(hoy, -6) : periodoTrabajos === "mes" ? FechaNegocio.inicioMes() : hoy;
  let r;
  try { r = await syncRest.rpc("trabajos_rapidos_resumen", { p_desde: desde, p_hasta: hoy }, { timeout: 15000 }); }
  catch (e) { r = { ok: false, clase: "red" }; }
  if (turno !== resumenTrabajosTurno) return;   // otro período se pidió mientras tanto
  if (!r.ok || !Array.isArray(r.datos)) { aviso(r.clase === "red" ? "El resumen se ve con conexión" : "No se pudo traer el resumen ahora: " + (r.mensaje || "error de la nube")); return; }
  const filas = r.datos.slice().sort((a, b) => String(a.mecanico || "").localeCompare(String(b.mecanico || "")));
  if (!filas.length) { aviso("Ningún mecánico tiene trabajos en este período."); return; }
  cont.innerHTML = filas.map((f) => {
    const n = Number(f.trabajos) || 0, pend = Number(f.por_confirmar) || 0;
    return `<div class="card" style="margin-bottom:0.6rem; display:flex; justify-content:space-between; gap:0.6rem; align-items:baseline; flex-wrap:wrap;" data-resumen-mecanico="${esc(f.mecanico_id || "")}">
      <span data-resumen-linea><b>${esc(f.mecanico || "Mecánico")}</b> · ${n} trabajo${n === 1 ? "" : "s"} · ${esc(lempirasCorto(f.total))}</span>
      ${pend ? `<span class="mant-badge soon" data-resumen-pendiente>${pend} por confirmar · ${esc(lempirasCorto(f.por_confirmar_total))}</span>` : ""}
    </div>`;
  }).join("");
}
document.querySelectorAll("#finTrabajosPeriodo [data-periodo-trabajos]").forEach((b) => b.addEventListener("click", () => {
  periodoTrabajos = b.dataset.periodoTrabajos;
  renderResumenTrabajos();
}));

document.getElementById("btnFiltrarFinanzas").addEventListener("click", renderFinanzas);
alHacerClicUnaVez(document.getElementById("btnGuardarMovimiento"), async () => {
  const monto = Number(document.getElementById("moviMonto").value) || 0;
  if (monto <= 0) { toast("El monto debe ser mayor a cero", "off"); return; }
  const tipoMovi = document.getElementById("moviTipo").value;
  if (finanzasNube()) {
    try {
      const r = await registrarMovimientoCajaNube({ tipo: tipoMovi, categoria: document.getElementById("moviCategoria").value, monto,
        metodoPago: document.getElementById("moviMetodo").value, descripcion: document.getElementById("moviDescripcion").value.trim() });
      toast(r.estado === "pendiente" ? "Movimiento guardado sin conexión: se enviará al volver la red" : "Movimiento registrado");
    } catch (e) { toast("No se pudo registrar: " + e.message, "off"); return; }
    document.getElementById("moviMonto").value = "";
    document.getElementById("moviDescripcion").value = "";
    renderFinanzas();
    renderDashboard();
    return;
  }
  const idMovi = await DB.save("caja_movimientos", {
    tipo: tipoMovi,
    categoria: document.getElementById("moviCategoria").value,
    monto,
    metodoPago: document.getElementById("moviMetodo").value,
    descripcion: document.getElementById("moviDescripcion").value.trim(),
    fechaISO: new Date().toISOString(), creadoEn: Date.now(),
  });
  markDirty();
  registrarAuditoria("registrar", "caja_movimientos", idMovi, `${tipoMovi} ${money(monto)} a mano`);
  encolarSync("caja_movimientos", idMovi, "crear", null);
  document.getElementById("moviMonto").value = "";
  document.getElementById("moviDescripcion").value = "";
  toast("Movimiento registrado");
  renderFinanzas();
  renderDashboard();
});

/* 3.17.1 (pedido 13) · CIERRE DE CAJA DE CUALQUIER DÍA. Antes solo se podía imprimir el de hoy. No se guarda aparte: sale siempre de los
   movimientos de ese DÍA EMPRESARIAL de Honduras (FinanzasCalc.cierre), así que el de ayer o el de hace un mes están siempre. */
let cierreActual = null;
const METODO_CIERRE = [["efectivo", "Efectivo"], ["transferencia", "Transferencia"], ["tarjeta", "Tarjeta"]];
const diaCierreTexto = (dia) => FechaNegocio.dia(dia, { day: "2-digit", month: "long", year: "numeric" });
let cierreTurno = 0;
async function pintarCierre(dia) {
  const turno = ++cierreTurno;
  // mientras se calcula no hay cierre que imprimir: jamás sale el del día anterior con la fecha nueva
  cierreActual = null;
  document.getElementById("btnImprimirCierre").disabled = document.getElementById("btnEnviarCierre").disabled = true;
  const c = FinanzasCalc.cierre(await DB.getAll("caja_movimientos"), dia, FechaNegocio);
  if (turno !== cierreTurno) return;   // eligió otro día mientras tanto
  cierreActual = c;
  const hoy = FechaNegocio.hoy();
  document.getElementById("cierreDiaInput").value = dia;
  document.querySelectorAll("#cierreDias [data-cierre-dia]").forEach((b) => b.classList.toggle("active", FechaNegocio.sumarDias(hoy, Number(b.dataset.cierreDia)) === dia));
  const fila = (txt, val, fuerte) => `<div style="display:flex; justify-content:space-between; gap:0.8rem; padding:0.2rem 0;${fuerte ? " font-weight:700;" : ""}"><span>${esc(txt)}</span><span>${money(val)}</span></div>`;
  const hay = c.movs.length > 0;
  document.getElementById("btnImprimirCierre").disabled = document.getElementById("btnEnviarCierre").disabled = !hay;
  document.getElementById("cierreVista").innerHTML = `<p style="font-weight:700; margin:0.8rem 0 0.4rem;" data-cierre-titulo>${esc(diaCierreTexto(dia))}</p>` + (hay ? `
    ${c.porCategoria.map((x) => fila(x.categoria, x.monto)).join("")}
    <hr style="border:0; border-top:1px solid var(--line); margin:0.4rem 0;">
    ${fila("Ingresos", c.ingresos, true)}
    ${c.devuelto ? fila("Devoluciones y anulados", -c.devuelto) : ""}
    ${c.egresos ? fila("Egresos", -c.egresos) : ""}
    ${fila("Neto del día", c.neto, true)}
    <hr style="border:0; border-top:1px solid var(--line); margin:0.4rem 0;">
    ${METODO_CIERRE.filter(([k]) => c.porMetodo[k]).map(([k, t]) => fila("Cobrado en " + t.toLowerCase(), c.porMetodo[k])).join("")}
    ${c.apertura ? fila("Apertura de caja", c.apertura) : ""}
    ${fila("Efectivo que debe haber en caja", c.efectivoEnCaja, true)}
    <details style="margin-top:0.6rem;"><summary style="cursor:pointer; min-height:44px; display:flex; align-items:center;">Ver los ${c.movs.length} movimientos</summary>
      ${c.movs.map((m) => `<div style="display:flex; justify-content:space-between; gap:0.8rem; font-size:0.85rem; padding:0.25rem 0;"><span>${FechaNegocio.hora(m.fechaISO)} · ${esc(m.categoria || "")}${m.descripcion ? " · " + esc(m.descripcion) : ""}</span><span style="white-space:nowrap;">${m.tipo === "ingreso" ? "" : "−"}${money(m.monto)}</span></div>`).join("")}
    </details>` : `<p class="hint" data-cierre-vacio>No hay movimientos de caja ese día.</p>`);
}
function textoCierre(c) {
  return [`*ENTIMOTORS · Cierre de caja*`, diaCierreTexto(c.dia), "",
    ...c.porCategoria.map((x) => `${x.categoria}: ${money(x.monto)}`), "",
    `*Ingresos: ${money(c.ingresos)}*`,
    ...(c.devuelto ? [`Devoluciones y anulados: ${money(-c.devuelto)}`] : []), ...(c.egresos ? [`Egresos: ${money(-c.egresos)}`] : []),
    `*Neto del día: ${money(c.neto)}*`, "",
    ...METODO_CIERRE.filter(([k]) => c.porMetodo[k]).map(([k, t]) => `${t}: ${money(c.porMetodo[k])}`),
    ...(c.apertura ? [`Apertura de caja: ${money(c.apertura)}`] : []), `Efectivo que debe haber en caja: ${money(c.efectivoEnCaja)}`].join("\n");
}
document.getElementById("btnCierreCaja").addEventListener("click", async () => {
  document.getElementById("cierreDiaInput").max = FechaNegocio.hoy();
  document.getElementById("modalCierre").classList.add("active");
  await pintarCierre(FechaNegocio.hoy());
});
document.getElementById("btnCerrarCierre").addEventListener("click", () => document.getElementById("modalCierre").classList.remove("active"));
document.querySelectorAll("#cierreDias [data-cierre-dia]").forEach((b) => b.addEventListener("click", () => pintarCierre(FechaNegocio.sumarDias(FechaNegocio.hoy(), Number(b.dataset.cierreDia)))));
document.getElementById("cierreDiaInput").addEventListener("change", (e) => { if (e.target.value) pintarCierre(e.target.value); });
// sin número: WhatsApp pregunta a quién mandarlo. El texto ya está armado, así que se abre dentro del mismo toque.
document.getElementById("btnEnviarCierre").addEventListener("click", () => {
  if (cierreActual?.movs.length) window.open(`https://wa.me/?text=${encodeURIComponent(textoCierre(cierreActual))}`, "_blank");
});
document.getElementById("btnImprimirCierre").addEventListener("click", () => {
  const c = cierreActual;
  if (!c?.movs.length) return;
  const ventana = abrirVentanaImpresion();
  document.getElementById("cierreFecha").textContent = diaCierreTexto(c.dia);
  document.getElementById("cierreItems").innerHTML = c.movs.map(m => `
    <tr>
      <td>${FechaNegocio.hora(m.fechaISO)}</td>
      <td>${m.tipo === "ingreso" ? "Ingreso" : "Egreso"}</td>
      <td>${esc(m.categoria)}</td>
      <td class="num">${money(m.monto)}</td>
    </tr>`).join("");
  for (const [id, v] of [["cierreApertura", c.apertura], ["cierreIngresos", c.ingresos], ["cierreDevuelto", c.devuelto], ["cierreEgresos", c.egresos], ["cierreNeto", c.neto], ["cierreEfectivo", c.efectivoEnCaja]])
    document.getElementById(id).textContent = money(v);
  document.getElementById("cierrePorMetodo").innerHTML = METODO_CIERRE.map(([k, t]) =>
    `<div style="display:flex; justify-content:space-between; font-size:0.9rem;"><span>${t}</span><span>${money(c.porMetodo[k])}</span></div>`).join("");
  imprimirPlantilla("cierreCajaPrint", "print-cierre", ventana);
});

/* ================= CREDITOS ================= */
let creditosFiltroEstado = ""; // "" | "pendiente" (incluye parcial) | "pagado"
let creditosCache = {}; // id -> crédito, se llena en cada renderCreditos() para que
                         // imprimir/recordar no necesiten un await antes de actuar
                         // sobre el clic (mismo motivo que currentOrderCache/ultimoTicket).
let creditosPorCliente = {}; // clave de cliente -> { nombre, telefono, creditos[], total, abonado, saldo, estado }

// Un mismo cliente puede llevar varias veces al crédito, y cada vez genera su
// propia factura. En la lista queremos verlo UNA sola vez con su saldo junto,
// así que agrupamos por cliente: por id cuando lo tiene (que es siempre en los
// créditos nuevos, porque al registrarlos se crea el cliente si no existía) y
// por nombre como respaldo para registros viejos. Sin nombre ni id, cada
// crédito queda solo en su propio grupo para no mezclar clientes distintos.
function claveCliente(cred) {
  if (cred.clienteId) return `id:${cred.clienteId}`;
  const nombre = (cred.clienteNombre || "").trim().toLowerCase();
  return nombre ? `n:${nombre}` : `s:${cred.id}`;
}

function agruparCreditosPorCliente(creditos) {
  const grupos = {};
  creditos.forEach(c => {
    const clave = claveCliente(c);
    if (!grupos[clave]) {
      grupos[clave] = {
        clave,
        nombre: c.clienteNombre || "Cliente de mostrador",
        telefono: c.clienteTelefono || "",
        creditos: [], total: 0, abonado: 0, saldo: 0,
      };
    }
    const g = grupos[clave];
    g.creditos.push(c);
    g.total += c.total;
    g.abonado += c.abonado;
    g.saldo += c.saldo;
    // el teléfono más reciente que tengamos gana, por si lo actualizó después
    if (!g.telefono && c.clienteTelefono) g.telefono = c.clienteTelefono;
  });
  Object.values(grupos).forEach(g => {
    g.creditos.sort((a, b) => b.fechaISO.localeCompare(a.fechaISO));
    g.ultimaFecha = g.creditos[0].fechaISO;
    g.estado = g.saldo <= 0.01 ? "pagado" : (g.abonado > 0 ? "parcial" : "pendiente");
  });
  return Object.values(grupos).sort((a, b) => b.ultimaFecha.localeCompare(a.ultimaFecha));
}

async function renderCreditos() {
  // SYNC-7B: un crédito anulado (reverso) se conserva en la nube pero ya no se cobra ni se lista como deuda
  const creditos = (await DB.getAll("creditos")).filter(c => !c.anulado).sort((a, b) => b.fechaISO.localeCompare(a.fechaISO));
  creditosCache = {};
  creditos.forEach(c => { creditosCache[c.id] = c; });

  const pendientes = creditos.filter(c => c.estado !== "pagado");
  const cuentasPorCobrar = pendientes.reduce((s, c) => s + c.saldo, 0);
  const hoyMes = new Date();
  const cobradoMes = creditos.reduce((s, c) => s + (c.historialAbonos || [])
    .filter(a => sameMonth(new Date(a.fechaISO), hoyMes))
    .reduce((ss, a) => ss + a.monto, 0), 0);

  document.getElementById("creditosResumen").innerHTML = `
    <div class="widget-card ${cuentasPorCobrar > 0 ? "tint-amber" : ""}"><span class="eyebrow">Cuentas por cobrar</span><span class="big">${money(cuentasPorCobrar)}</span><span class="sub">${pendientes.length} crédito${pendientes.length === 1 ? "" : "s"} pendiente${pendientes.length === 1 ? "" : "s"}</span></div>
    <div class="widget-card tint-green"><span class="eyebrow">Cobrado este mes</span><span class="big">${money(cobradoMes)}</span><span class="sub">Abonos recibidos en ${esc(FechaNegocio.fecha(hoyMes, { month: "long" }))}</span></div>
    <div class="widget-card"><span class="eyebrow" style="color:var(--text-faint);">Créditos totales</span><span class="big">${creditos.length}</span><span class="sub">Histórico</span></div>
  `;

  const grupos = agruparCreditosPorCliente(creditos);
  creditosPorCliente = {};
  grupos.forEach(g => { creditosPorCliente[g.clave] = g; });

  const filtrados = grupos.filter(g => {
    if (!creditosFiltroEstado) return true;
    if (creditosFiltroEstado === "pendiente") return g.estado !== "pagado";
    return g.estado === creditosFiltroEstado;
  });

  const estadoLabel = { pendiente: "Pendiente", parcial: "Parcial", pagado: "Pagado" };
  const body = document.getElementById("creditosBody");
  document.getElementById("creditosEmpty").style.display = filtrados.length ? "none" : "block";
  // una fila por cliente, no por factura: al tocarla se abre su historial
  // completo con cada factura por separado y sus propios botones.
  // 3.15 (Bloque 7): por tramos (ver verMasLista)
  body.innerHTML = filtrados.slice(0, limiteLista("creditos")).map(g => `
    <tr class="credito-row" data-clave="${esc(g.clave)}" style="cursor:pointer;">
      <td>${esc(g.nombre)}</td>
      <td class="num">${g.creditos.length}</td>
      <td>${FechaNegocio.fecha(g.ultimaFecha)}</td>
      <td class="num">${money(g.total)}</td>
      <td class="num">${money(g.abonado)}</td>
      <td class="num">${money(g.saldo)}</td>
      <td><span class="pill ${g.estado}">${estadoLabel[g.estado]}</span></td>
      <td class="num" style="color:var(--text-faint);">›</td>
    </tr>`).join("") + verMasLista("creditos", filtrados.length, { columnas: 8 });
  conectarVerMas(body, "creditos", renderCreditos);

  body.querySelectorAll(".credito-row").forEach(tr => {
    tr.addEventListener("click", () => abrirCreditoDetalle(tr.dataset.clave));
  });

  // si el detalle está abierto, lo refrescamos para que un abono o un borrado
  // se vea de inmediato sin tener que cerrarlo y volverlo a abrir
  if (creditoDetalleClave && document.getElementById("modalCreditoDetalle").classList.contains("active")) {
    abrirCreditoDetalle(creditoDetalleClave);
  }
}

document.getElementById("creditosFiltro").querySelectorAll(".cat-chip").forEach(btn => {
  btn.addEventListener("click", () => {
    creditosFiltroEstado = btn.dataset.estado;
    document.getElementById("creditosFiltro").querySelectorAll(".cat-chip").forEach(b => b.classList.toggle("active", b === btn));
    renderCreditos();
  });
});

function llenarFacturaCredito(cred) {
  if (!cred) return null;
  document.getElementById("credFacId").textContent = cred.id;
  document.getElementById("credFacFecha").textContent = FechaNegocio.fecha(cred.fechaISO);
  document.getElementById("credFacCliente").textContent = cred.clienteNombre || "Cliente de mostrador";
  document.getElementById("credFacTelefono").textContent = cred.clienteTelefono ? ` — ${cred.clienteTelefono}` : "";
  document.getElementById("credFacItems").innerHTML = cred.items.map(it => `
    <tr><td>${esc(it.nombre)}</td><td class="num">${it.cantidad}</td><td class="num">${money(it.precio)}</td><td class="num">${money(it.cantidad * it.precio)}</td></tr>
  `).join("");
  document.getElementById("credFacTotal").textContent = money(cred.total);
  document.getElementById("credFacAbonado").textContent = money(cred.abonado);
  document.getElementById("credFacSaldo").textContent = money(cred.saldo);

  const nombre = cred.clienteNombre || "Cliente de mostrador";
  return {
    idPlantilla: "creditoPrint",
    nombreBase: `Credito-${cred.id}-${nombreArchivoLimpio(nombre)}`,
    titulo: `Factura a crédito #${cred.id}`,
    texto: cred.saldo > 0.01
      ? `Hola ${nombre}, aquí está tu factura a crédito de ENTIMOTORS. Total ${money(cred.total)} · abonado ${money(cred.abonado)} · queda debiendo ${money(cred.saldo)}.`
      : `Hola ${nombre}, aquí está tu factura de ENTIMOTORS, ya cancelada por completo. Total ${money(cred.total)}.`,
  };
}

function imprimirFacturaCredito(cred, ventana) {
  if (!llenarFacturaCredito(cred)) { ventana?.close(); return; }
  imprimirPlantilla("creditoPrint", "print-credito", ventana);
}

/* ---- detalle de un cliente: su saldo consolidado y TODAS sus facturas a
   crédito en un solo historial, cada una con su fecha y sus propios botones
   (abonar / imprimir esa factura / eliminarla) ---- */
let creditoDetalleClave = null;
const estadoLabelDetalle = { pendiente: "Pendiente", parcial: "Parcial", pagado: "Pagado" };

function abrirCreditoDetalle(clave) {
  const g = creditosPorCliente[clave];
  if (!g) return;
  creditoDetalleClave = clave;

  document.getElementById("credDetTitulo").textContent = g.nombre;
  document.getElementById("credDetSub").innerHTML =
    `${esc(g.telefono || "sin teléfono")} · ${g.creditos.length} factura${g.creditos.length === 1 ? "" : "s"} a crédito · <span class="pill ${g.estado}">${estadoLabelDetalle[g.estado]}</span>`;
  document.getElementById("credDetTotal").textContent = money(g.total);
  document.getElementById("credDetAbonado").textContent = money(g.abonado);
  document.getElementById("credDetSaldo").textContent = money(g.saldo);
  document.getElementById("credDetListaLabel").textContent =
    g.creditos.length === 1 ? "Factura" : `Historial de facturas (${g.creditos.length})`;

  document.getElementById("credDetLista").innerHTML = g.creditos.map(c => `
    <div class="cred-factura" data-id="${c.id}">
      <div class="cred-factura-head">
        <div><span class="quien">Crédito #${c.id}</span> <span class="cuando">${FechaNegocio.fecha(c.fechaISO)}</span></div>
        <span class="pill ${c.estado}">${estadoLabelDetalle[c.estado]}</span>
      </div>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Ítem</th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Subtotal</th></tr></thead>
          <tbody>${c.items.map(it => `
            <tr><td>${esc(it.nombre)}</td><td class="num">${it.cantidad}</td><td class="num">${money(it.precio)}</td><td class="num">${money(it.cantidad * it.precio)}</td></tr>
          `).join("")}</tbody>
        </table>
      </div>
      <div class="cred-factura-tot">
        <span>Total <b>${money(c.total)}</b></span>
        <span>Abonado <b>${money(c.abonado)}</b></span>
        <span>Saldo <b class="saldo">${money(c.saldo)}</b></span>
      </div>
      ${c.nota ? `<p class="hint" style="margin:0.4rem 0 0;">Nota: ${esc(c.nota)}</p>` : ""}
      <div class="cred-factura-acciones">
        ${c.estado !== "pagado" ? `<button type="button" class="btn small" data-act="abonar">Abonar</button>` : ""}
        <button type="button" class="btn wa small" data-act="enviar">📲 Enviar</button>
        <button type="button" class="btn ghost small" data-act="imprimir">🖨️ Factura</button>
        ${(finanzasNube() ? true : c.abonado === 0) ? `<button type="button" class="btn ghost small danger" data-act="eliminar" title="${finanzasNube() ? "Anular crédito" : "Eliminar"}">🗑</button>` : ""}
      </div>
      ${finanzasNube() && (c.historialAbonos || []).length ? `<div class="hint" style="margin-top:0.4rem;">Abonos: ${(c.historialAbonos || []).map((a, i) =>
        `${money(a.monto)} (${FechaNegocio.fecha(a.fechaISO)}) ${a.uid ? `<button type="button" class="btn ghost small" data-act="revertir-abono" data-abono="${i}" title="Revertir abono">↩</button>` : "<em>pendiente</em>"}`).join(" · ")}</div>` : ""}
    </div>
  `).join("");

  document.getElementById("btnDetRecordar").style.display = (g.telefono && g.saldo > 0.01) ? "inline-flex" : "none";
  document.getElementById("modalCreditoDetalle").classList.add("active");
}
document.getElementById("btnCerrarCreditoDetalle").addEventListener("click", () => {
  document.getElementById("modalCreditoDetalle").classList.remove("active");
  creditoDetalleClave = null;
});

// delegación: los botones de cada factura se generan en cada render, así que
// escuchamos en el contenedor en vez de re-enganchar listeners uno por uno.
document.getElementById("credDetLista").addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const id = Number(btn.closest(".cred-factura").dataset.id);
  const act = btn.dataset.act;

  if (act === "imprimir") { imprimirFacturaCredito(creditosCache[id], abrirVentanaImpresion()); return; }
  if (act === "enviar") { abrirCompartirDoc(llenarFacturaCredito(creditosCache[id])); return; }
  if (act === "abonar") {
    document.getElementById("modalCreditoDetalle").classList.remove("active");
    abrirModalAbonoCredito(id);
    return;
  }
  if (act === "revertir-abono") {
    (async () => {
      const cred = creditosCache[id];
      const ab = cred?.historialAbonos?.[Number(btn.dataset.abono)];
      if (!ab) return;
      const motivo = await pedirMotivo(`Revertir abono de ${money(ab.monto)}`);
      if (!motivo) return;
      const ok = await accionAutorizada((d) => syncFin.construir.reversarAbono(d), { abonoUid: ab.uid, monto: ab.monto, motivo },
        ["creditos", "caja_movimientos"], "Abono revertido (queda en el historial)");
      if (!ok) return;
      await renderCreditos();
      if (creditoDetalleClave && creditosPorCliente[creditoDetalleClave]) abrirCreditoDetalle(creditoDetalleClave);
    })();
    return;
  }
  if (act === "eliminar" && finanzasNube()) {
    (async () => {
      if (await eliminarCredito(id) !== true) return;
      await renderCreditos();
      if (!creditosPorCliente[creditoDetalleClave]) {
        document.getElementById("modalCreditoDetalle").classList.remove("active");
        creditoDetalleClave = null;
      } else abrirCreditoDetalle(creditoDetalleClave);
    })();
    return;
  }
  if (act === "eliminar") {
    requestAdminCode(async () => {
      await eliminarCredito(id);
      toast("Crédito eliminado");
      await renderCreditos();
      // si al cliente ya no le queda ninguna factura, el grupo desaparece
      if (!creditosPorCliente[creditoDetalleClave]) {
        document.getElementById("modalCreditoDetalle").classList.remove("active");
        creditoDetalleClave = null;
      }
    });
  }
});

document.getElementById("btnDetRecordar").addEventListener("click", () => {
  const ventana = abrirVentanaWA(); // sincrónico, antes de cualquier await — ver nota en abrirVentanaWA()
  const g = creditosPorCliente[creditoDetalleClave];
  const pendientes = g.creditos.filter(c => c.saldo > 0.01);
  const detalle = pendientes
    .map(c => `• Crédito #${c.id} del ${FechaNegocio.fecha(c.fechaISO)}: ${money(c.saldo)}`)
    .join("\n");
  const texto = pendientes.length === 1
    ? `Hola ${g.nombre}, te recordamos que tienes un saldo pendiente de ${money(g.saldo)} con ENTIMOTORS por el crédito #${pendientes[0].id}. ¡Gracias!`
    : `Hola ${g.nombre}, te recordamos que tienes un saldo pendiente de ${money(g.saldo)} con ENTIMOTORS:\n${detalle}\n¡Gracias!`;
  navegarWA(ventana, g.telefono, texto);
});

// estado de cuenta: todas las facturas del cliente en un solo documento
function llenarEstadoCuenta() {
  const g = creditosPorCliente[creditoDetalleClave];
  if (!g) return null;
  document.getElementById("edcFecha").textContent = FechaNegocio.fecha(Date.now());
  document.getElementById("edcCliente").textContent = g.nombre;
  document.getElementById("edcTelefono").textContent = g.telefono ? ` — ${g.telefono}` : "";
  document.getElementById("edcFacturas").innerHTML = g.creditos.map(c => `
    <div class="edc-factura">
      <div class="edc-factura-head">Crédito #${c.id} — ${FechaNegocio.fecha(c.fechaISO)}</div>
      <table>
        <thead><tr><th>Ítem</th><th class="num">Cant.</th><th class="num">Precio</th><th class="num">Subtotal</th></tr></thead>
        <tbody>${c.items.map(it => `
          <tr><td>${esc(it.nombre)}</td><td class="num">${it.cantidad}</td><td class="num">${money(it.precio)}</td><td class="num">${money(it.cantidad * it.precio)}</td></tr>
        `).join("")}</tbody>
      </table>
      <div class="edc-factura-tot">Total ${money(c.total)} · Abonado ${money(c.abonado)} · Saldo ${money(c.saldo)}</div>
    </div>
  `).join("");
  document.getElementById("edcTotal").textContent = money(g.total);
  document.getElementById("edcAbonado").textContent = money(g.abonado);
  document.getElementById("edcSaldo").textContent = money(g.saldo);

  return {
    idPlantilla: "estadoCuentaPrint",
    nombreBase: `Estado-de-cuenta-${nombreArchivoLimpio(g.nombre)}`,
    titulo: `Estado de cuenta de ${g.nombre}`,
    texto: `Hola ${g.nombre}, aquí está tu estado de cuenta con ENTIMOTORS: ${g.creditos.length} factura${g.creditos.length === 1 ? "" : "s"} · saldo pendiente ${money(g.saldo)}.`,
  };
}

document.getElementById("btnDetEstadoCuenta").addEventListener("click", () => {
  const ventana = abrirVentanaImpresion(); // sincrónico, antes que nada
  if (!llenarEstadoCuenta()) { ventana?.close(); return; }
  imprimirPlantilla("estadoCuentaPrint", "print-estado", ventana);
});

document.getElementById("btnDetEnviarEstadoCuenta").addEventListener("click", () => {
  abrirCompartirDoc(llenarEstadoCuenta());
});

/* ---- registrar abono ---- */
let abonoCreditoActualId = null;
function abrirModalAbonoCredito(id) {
  const cred = creditosCache[id];
  if (!cred) return;
  abonoCreditoActualId = id;
  document.getElementById("abonoCreditoResumen").innerHTML =
    `<b>${esc(cred.clienteNombre)}</b> — Total ${money(cred.total)} · Abonado ${money(cred.abonado)} · Saldo <b>${money(cred.saldo)}</b>`;
  document.getElementById("abonoMonto").value = "";
  document.getElementById("abonoMetodo").value = "efectivo";
  document.getElementById("modalAbonoCredito").classList.add("active");
  setTimeout(() => document.getElementById("abonoMonto").focus(), 50);
}
document.getElementById("btnCancelarAbono").addEventListener("click", () => document.getElementById("modalAbonoCredito").classList.remove("active"));

alHacerClicUnaVez(document.getElementById("btnGuardarAbono"), async () => {
  const cred = creditosCache[abonoCreditoActualId];
  if (!cred) return;
  const monto = Number(document.getElementById("abonoMonto").value) || 0;
  if (monto <= 0) { toast("El monto debe ser mayor a cero", "off"); return; }
  if (monto > cred.saldo + 0.01) { toast(`El abono no puede ser mayor al saldo pendiente (${money(cred.saldo)})`, "off"); return; }
  const metodoPago = document.getElementById("abonoMetodo").value;
  await registrarAbonoCredito(abonoCreditoActualId, monto, metodoPago);
  toast(`Abono de ${money(monto)} registrado`);
  document.getElementById("modalAbonoCredito").classList.remove("active");
  await renderCreditos();
  // volvemos al historial del cliente para ver el abono aplicado, en vez de
  // dejar a la persona en la tabla teniendo que buscarlo otra vez
  if (creditoDetalleClave && creditosPorCliente[creditoDetalleClave]) abrirCreditoDetalle(creditoDetalleClave);
});

/* ---- nuevo crédito ---- */
let creditoClienteSel = null; // { clienteId } cuando se elige un cliente existente
let creditoCarrito = []; // { inventarioId|null, nombre, cantidad, precio, stockDisponible }

function renderCreditoClienteChip() {
  const wrap = document.getElementById("creditoClienteChipWrap");
  wrap.innerHTML = creditoClienteSel
    ? `<span class="selected-chip">Cliente existente seleccionado <button type="button" id="btnQuitarCreditoClienteSel" title="Quitar selección" aria-label="Quitar cliente seleccionado">${icono("cerrar")}</button></span>`
    : "";
  document.getElementById("btnQuitarCreditoClienteSel")?.addEventListener("click", () => {
    creditoClienteSel = null;
    document.getElementById("creditoBuscarCliente").value = "";
    renderCreditoClienteChip();
  });
}
wireAutocompleteCliente(document.getElementById("creditoBuscarCliente"), document.getElementById("creditoBuscarClienteList"), (cliente) => {
  creditoClienteSel = { clienteId: cliente.id };
  document.getElementById("creditoNombre").value = cliente.nombre;
  document.getElementById("creditoTelefono").value = cliente.telefono || "";
  renderCreditoClienteChip();
});
document.getElementById("creditoBuscarCliente").addEventListener("input", () => { creditoClienteSel = null; renderCreditoClienteChip(); });

let creditoInventarioCache = {}; // id -> repuesto, para no volver a consultar la BD al agregar el ítem
async function refreshCreditoInventarioSelect() {
  const inv = (await DB.getAll("inventario")).filter(r => r.cantidad > 0);
  creditoInventarioCache = {};
  inv.forEach(r => { creditoInventarioCache[r.id] = r; });
  document.getElementById("creditoItemInventarioSelect").innerHTML = inv.length
    ? inv.map(r => `<option value="${r.id}" data-precio="${r.precio}">${esc(r.nombre)} (quedan ${r.cantidad})</option>`).join("")
    : `<option value="">Sin repuestos disponibles</option>`;
}
function toggleCreditoItemOrigen() {
  const fromInv = document.getElementById("creditoItemOrigen").value === "inventario";
  document.getElementById("creditoItemInventarioFields").style.display = fromInv ? "block" : "none";
  document.getElementById("creditoItemManualFields").style.display = fromInv ? "none" : "block";
}
document.getElementById("creditoItemOrigen").addEventListener("change", toggleCreditoItemOrigen);
document.getElementById("creditoItemInventarioSelect").addEventListener("change", (e) => {
  const precio = e.target.selectedOptions[0]?.dataset.precio;
  if (precio) document.getElementById("creditoItemPrecio").value = precio;
});

function renderCreditoCarrito() {
  const el = document.getElementById("creditoCarritoList");
  el.innerHTML = creditoCarrito.length
    ? creditoCarrito.map((it, i) => `
      <div class="pos-cart-item">
        <span class="nom">${esc(it.nombre)} ×${it.cantidad}</span>
        <span style="width:80px; text-align:right;">${money(it.cantidad * it.precio)}</span>
        <button type="button" class="btn ghost small danger" data-quitar-credito-item="${i}" title="Quitar" aria-label="Quitar de la factura">🗑</button>
      </div>`).join("")
    : `<div class="empty" style="padding:1rem 0;">Agrega repuestos o servicios arriba</div>`;
  el.querySelectorAll("[data-quitar-credito-item]").forEach(btn => {
    btn.addEventListener("click", () => { creditoCarrito.splice(Number(btn.dataset.quitarCreditoItem), 1); renderCreditoCarrito(); });
  });
  const total = creditoCarrito.reduce((s, it) => s + it.cantidad * it.precio, 0);
  document.getElementById("creditoTotal").textContent = money(total);
}

document.getElementById("btnAgregarItemCredito").addEventListener("click", () => {
  const cantidad = Number(document.getElementById("creditoItemCantidad").value) || 1;
  const precio = Number(document.getElementById("creditoItemPrecio").value);
  const fromInv = document.getElementById("creditoItemOrigen").value === "inventario";
  if (cantidad <= 0) { toast("La cantidad debe ser mayor a cero", "off"); return; }
  if (!(precio >= 0)) { toast("El precio no puede ser negativo", "off"); return; }

  if (fromInv) {
    const repId = Number(document.getElementById("creditoItemInventarioSelect").value);
    const rep = creditoInventarioCache[repId];
    if (!rep) { toast("Elige un repuesto", "off"); return; }
    const enCarrito = creditoCarrito.filter(it => it.inventarioId === repId).reduce((s, it) => s + it.cantidad, 0);
    if (enCarrito + cantidad > rep.cantidad) { toast(`Solo quedan ${rep.cantidad} en inventario`, "off"); return; }
    creditoCarrito.push({ inventarioId: repId, nombre: rep.nombre, cantidad, precio, stockDisponible: rep.cantidad });
  } else {
    const nombre = document.getElementById("creditoItemNombre").value.trim();
    if (!nombre) { toast("Falta el nombre del repuesto o servicio", "off"); return; }
    creditoCarrito.push({ inventarioId: null, nombre, cantidad, precio });
  }
  document.getElementById("creditoItemNombre").value = "";
  document.getElementById("creditoItemCantidad").value = "1";
  document.getElementById("creditoItemPrecio").value = "";
  renderCreditoCarrito();
});

/* 3.15 (Checkpoint 8A): con la red lenta, registrar un crédito puede tardar; antes no se veía nada y «Nuevo crédito» vaciaba el formulario
   mientras el anterior aún se enviaba (la persona lo veía «en cero» y al repetir chocaba con el duplicado). Ahora hay aviso inmediato y
   el formulario en curso no se borra. */
let creditoGuardando = false;
document.getElementById("btnNuevoCredito").addEventListener("click", async () => {
  if (creditoGuardando) { document.getElementById("modalCredito").classList.add("active"); toast("Se está registrando el crédito anterior: espera a que termine", "off"); return; }
  creditoClienteSel = null;
  creditoCarrito = [];
  document.getElementById("creditoBuscarCliente").value = "";
  renderCreditoClienteChip();
  ["creditoNombre", "creditoTelefono", "creditoItemNombre", "creditoVencimiento", "creditoNota"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("creditoItemOrigen").value = "inventario";
  document.getElementById("creditoItemCantidad").value = "1";
  document.getElementById("creditoItemPrecio").value = "";
  toggleCreditoItemOrigen();
  await refreshCreditoInventarioSelect();
  renderCreditoCarrito();
  document.getElementById("modalCredito").classList.add("active");
});
document.getElementById("btnCancelarCredito").addEventListener("click", () => document.getElementById("modalCredito").classList.remove("active"));

alHacerClicUnaVez(document.getElementById("btnGuardarCredito"), async () => {
  if (!creditoCarrito.length) { toast("Agrega al menos un repuesto o servicio", "off"); return; }

  let clienteId = null, clienteNombre, clienteTelefono;
  if (creditoClienteSel?.clienteId) {
    clienteId = creditoClienteSel.clienteId;
    clienteNombre = document.getElementById("creditoNombre").value.trim() || document.getElementById("creditoBuscarCliente").value.trim();
    clienteTelefono = document.getElementById("creditoTelefono").value.trim();
  } else {
    const nombre = document.getElementById("creditoNombre").value.trim();
    const telefono = document.getElementById("creditoTelefono").value.trim();
    if (!nombre) { toast("Falta el nombre del cliente", "off"); return; }
    /* 3.15 (Checkpoint 8A): antes, sin teléfono se creaba en silencio otro cliente igual (un reintento = un duplicado), y con teléfono
       «Cancelar» no elegía el existente. Ahora la persona elige: usar el existente, crear uno nuevo (explícito) o cancelar (el
       formulario queda tal cual). Nunca se une por el nombre solo. */
    const d = await decidirCliente({ nombre, telefono });
    if (d.accion === "cancelar") return;
    if (d.accion === "existente") {
      clienteId = d.cliente.id; clienteNombre = d.cliente.nombre; clienteTelefono = d.cliente.telefono || telefono;
    } else {
      clienteId = await DB.save("clientes", { nombre, telefono });
      markDirty();
      clienteNombre = nombre;
      clienteTelefono = telefono;
    }
  }

  const btnGuardar = document.getElementById("btnGuardarCredito"), textoGuardar = btnGuardar.textContent;
  creditoGuardando = true; btnGuardar.textContent = "Registrando…"; toast("Registrando el crédito…"); estadoRegistro("registrando");
  try {
    const res = await registrarCredito({
      clienteId, clienteNombre, clienteTelefono,
      items: creditoCarrito.map(it => ({ inventarioId: it.inventarioId, nombre: it.nombre, cantidad: it.cantidad, precio: it.precio })),
      vencimiento: document.getElementById("creditoVencimiento").value || null,
      nota: document.getElementById("creditoNota").value.trim(),
    });
    markDirty();
    document.getElementById("modalCredito").classList.remove("active");
    creditoCarrito = [];
    // 3.15 (Bloque 8): «registrado» SOLO con la confirmación del servidor; si quedó en cola (sin red / sin respuesta) se dice eso
    if (finanzasNube() && res?.estado !== "ok") { estadoRegistro("en-cola"); toast("Crédito guardado en este dispositivo: se confirmará con la nube al volver la conexión. Lo verás marcado como pendiente.", "off"); }
    else toast("Crédito registrado — toca 🖨️ en la lista para ver o imprimir la factura");
    renderCreditos();
  } catch (err) {
    toast("No se pudo registrar el crédito: " + err.message, "off");
  } finally { creditoGuardando = false; btnGuardar.textContent = textoGuardar; }
});

/* ================= GESTOR WEB (panel REAL del sitio) =================
   3.15 (Bloque 6): el «Gestor de la web» local era un CMS falso (guardaba en este dispositivo y nunca publicaba nada en entimotors.com).
   El Gestor Web real es el panel del sitio (ENTIMOTORS_SUPABASE.gestorWebUrl, con su propio inicio de sesión en el servidor). Aquí solo se
   abre, en otra pestaña y sin pasarle nada (ni sesión, ni tokens, ni credenciales). Solo el administrador lo ve (permiso «web-cms»:
   puedeVerVista + rol admin). La URL vive en UN solo lugar: ENTIMOTORS_SUPABASE.gestorWebUrl (supabase-config.js).
   El almacén web_cms se conserva (respaldos e importador 3.13), solo deja de mostrarse. */
function urlGestorWeb() {
  const u = String(window.ENTIMOTORS_SUPABASE?.gestorWebUrl || "");
  return /^https:\/\/[a-z0-9.-]+\/[^\s]*$/i.test(u) ? u : null;
}
function abrirGestorWeb() {
  if (!puedeVerVista("web-cms") || currentUser?.rol !== "admin") { toast("No tienes acceso a esa sección", "off"); return false; }
  const u = urlGestorWeb();
  if (!u) { toast("Falta configurar la dirección del Gestor Web", "off"); return false; }
  window.open(u, "_blank", "noopener,noreferrer");
  return true;
}

/* ================= AJUSTES: respaldo, restauración, reset, permisos ================= */
function aplicarPermisosPorRol() {
  const ocultas = vistasOcultasParaSesion();
  /* Menú lateral y accesos rápidos de la página principal preguntan lo mismo, a
     la misma función: puedeVerVista. Antes solo se filtraba el menú y el cajero
     veía «Ajustes» y «Gestor de la web» en la página principal (showView lo
     rechazaba al pulsar). Esconder no autoriza nada: showView vuelve a preguntar. */
  for (const selector of [".nav-item[data-view]", ".qa-btn[data-view]"]) {
    document.querySelectorAll(selector).forEach(btn => {
      btn.style.display = puedeVerVista(btn.dataset.view) ? "" : "none";
    });
  }
  // un grupo de accesos rápidos sin ningún botón a la vista no deja su título suelto
  document.querySelectorAll(".qa-group").forEach(grupo => {
    const botones = Array.from(grupo.querySelectorAll(".qa-btn[data-view]"));
    grupo.style.display = botones.length > 0 && botones.every(b => b.style.display === "none") ? "none" : "";
  });
  // Ajustes → Seguridad: la misma pregunta (puedeVerVista) + solo el rol admin; esconder no autoriza (el envío vuelve a comprobar)
  prepararSeguridad();
  // si un mecánico quedó parado en una vista restringida (por ejemplo, sesión
  // anterior era de admin en este mismo dispositivo), lo regresamos al dashboard
  if (ocultas.some(v => document.getElementById(`view-${v}`)?.classList.contains("active"))) {
    const destino = vistaInicial();
    showView(destino);
    if (destino === "mi-trabajo") renderMiTrabajo(); else renderDashboard();
  }
}

async function renderAjustes() {
  // 3.15 (Bloque 6): en el producto (nube) no existe «arrancó con datos de ejemplo»: se dice de dónde vienen los datos
  const modo = demoProhibido() ? "Datos del taller en la nube"
    : localStorage.getItem("enti_modo_datos") === "demo" ? "Este dispositivo arrancó con datos de ejemplo (desarrollo)" : "Este dispositivo arrancó en blanco";
  const conteos = await Promise.all(ALL_STORES.map(s => DB.count(s)));   // 3.15 (Bloque 7): antes leía TODO cada almacén solo para contarlo
  const totalRegistros = conteos.reduce((a, b) => a + b, 0);
  document.getElementById("ajustesInfo").innerHTML = `
    Usuario: <b>${esc(currentUser?.nombre || "—")}</b> (${esc(NOMBRE_ROL[currentUser?.rol] || currentUser?.rol || "—")})<br>
    ${modo} · ${totalRegistros} registros guardados en este dispositivo.
  `;

  // Lee la versión directo del nombre de la caché activa (la pone sw.js al
  // instalarse) en vez de duplicar el número aquí — así esto SIEMPRE refleja
  // la versión real que quedó corriendo en este dispositivo, aunque se haya
  // atascado en una vieja por el navegador.
  if ("caches" in window) {
    const keys = await caches.keys();
    const activa = keys.find((k) => k.startsWith("entimotors-v"));
    document.getElementById("ajustesVersion").textContent = activa ? activa.replace("entimotors-v", "") : "sin Service Worker";
  }
  pintarUltimoRespaldo();
  // SYNC-10: con nube, «Restaurar» y «Empezar de cero» no aplican (ver sus manejadores); el importador 3.13 sí (admin)
  const nube = demoProhibido();
  document.getElementById("cardRestaurar").style.display = nube ? "none" : "";
  document.getElementById("cardEmpezarDeCero").style.display = nube ? "none" : "";
  document.getElementById("cardImport313").style.display = nube && currentUser?.rol === "admin" ? "" : "none";
  if (nube && currentUser?.rol === "admin") pintarEstadoImport313();
  pintarFotosLocales().catch(() => {});
  prepararSeguridad();
}

/* ================= AJUSTES → SEGURIDAD: contraseña del administrador (SECURITY-1E) =================
   Cliente de PUT /api/admin/clave (SECURITY-1D, ya en producción). El SERVIDOR es la autoridad: comprueba la contraseña
   actual, la política completa (nombre, correo, comunes, patrones), el límite de intentos y la sesión. Aquí solo se
   comprueba lo que no necesita ningún dato ajeno —tres campos, confirmación, distinta de la actual, 12 caracteres, 72 bytes,
   «entimotors»— para no gastar una petición; nada de eso consume intentos en el servidor tampoco.
   Las contraseñas viven SOLO en los tres <input>: no se copian a ningún almacenamiento (localStorage, sessionStorage,
   IndexedDB, cookies), no se registran, y se borran al terminar, al salir de Ajustes y al cerrar sesión. El token es el de
   la sesión actual del Taller (S1, la que el servidor conserva) y nunca se muestra. Una sola petición a la vez. */
// constantes y estado de este bloque: declarados al principio del archivo (junto a ICONOS), ver «SECURITY-1E · constantes»

/** Validación LOCAL (sin secretos ajenos). null = se puede enviar; si no, { codigo, campo } con el campo a corregir. */
function validarCambioClave(actual, nueva, confirmacion) {
  const texto = (v) => (typeof v === "string" ? v : "");
  actual = texto(actual); nueva = texto(nueva); confirmacion = texto(confirmacion);
  if (!actual) return { codigo: "CAMPOS_VACIOS", campo: "claveActual" };
  if (!nueva) return { codigo: "CAMPOS_VACIOS", campo: "claveNueva" };
  if (!confirmacion) return { codigo: "CAMPOS_VACIOS", campo: "claveConfirmar" };
  if (nueva !== confirmacion) return { codigo: "CLAVES_NO_COINCIDEN", campo: "claveConfirmar" };
  if (nueva === actual) return { codigo: "CLAVE_IGUAL_A_LA_ACTUAL", campo: "claveNueva" };
  if ([...nueva].length < CLAVE_MIN_CARACTERES) return { codigo: "CLAVE_CORTA", campo: "claveNueva" };
  if (new TextEncoder().encode(nueva).length > CLAVE_MAX_BYTES) return { codigo: "CLAVE_LARGA", campo: "claveNueva" };
  if (nueva.normalize("NFKD").replace(/[̀-ͯ\s]/g, "").toLowerCase().includes("entimotors")) return { codigo: "CLAVE_DEBIL", campo: "claveNueva" };
  return null;
}

/** Retry-After en segundos (entero ≥ 1), o null. Acepta segundos o fecha HTTP; nunca más de 24 h. */
function segundosDeEspera(cabecera, cuerpo) {
  let s = Number(cabecera);
  if (!Number.isFinite(s) && typeof cabecera === "string" && cabecera) s = (Date.parse(cabecera) - Date.now()) / 1000;
  if (!Number.isFinite(s) || s <= 0) s = Number(cuerpo?.reintentar_en_s);
  return Number.isFinite(s) && s > 0 ? Math.min(Math.ceil(s), 86400) : null;
}

/** Traduce la respuesta del servidor a { tipo: ok|error|aviso, codigo, texto, esperaS, limpiar: [campos] }. Solo textos propios:
    nunca el cuerpo, un stack ni detalles del proveedor. */
function interpretarRespuestaClave(status, cuerpo, retryAfter) {
  const codigo = cuerpo && typeof cuerpo.codigo === "string" ? cuerpo.codigo : "";
  const todos = CAMPOS_CLAVE.slice();
  if (status === 200 && cuerpo && cuerpo.ok === true) {
    return { tipo: "ok", codigo: "OK", texto: cuerpo.otras_sesiones_cerradas === true ? MENSAJES_CLAVE.OK_OTRAS : MENSAJES_CLAVE.OK, esperaS: null, limpiar: todos };
  }
  const r = (tipo, c, limpiar = todos, esperaS = null) => ({ tipo, codigo: c, texto: MENSAJES_CLAVE[c], esperaS, limpiar });
  switch (codigo) {
    case "CLAVE_INCORRECTA": return r("error", "CLAVE_INCORRECTA", ["claveActual"]);
    case "CLAVE_DEBIL": return r("error", "CLAVE_DEBIL", ["claveNueva", "claveConfirmar"]);
    case "CLAVES_NO_COINCIDEN": return r("error", "CLAVES_NO_COINCIDEN", ["claveConfirmar"]);
    case "CLAVE_IGUAL_A_LA_ACTUAL": return r("error", "CLAVE_IGUAL_A_LA_ACTUAL", ["claveNueva", "claveConfirmar"]);
    case "SIN_SESION": case "SESION_INVALIDA": return r("error", "SESION_INVALIDA");
    case "SOLO_ADMIN": case "CUENTA_INACTIVA": return r("error", "SOLO_ADMIN");
    case "CAMBIO_EN_CURSO": return r("aviso", "CAMBIO_EN_CURSO", todos, segundosDeEspera(retryAfter, cuerpo) ?? 60);
    case "DEMASIADOS_INTENTOS": return r("aviso", "DEMASIADOS_INTENTOS", todos, segundosDeEspera(retryAfter, cuerpo) ?? 900);
    case "AUTH_NO_DISPONIBLE":
      return cuerpo?.estado_cambio === "desconocido" ? r("aviso", "DESCONOCIDO") : r("aviso", "AUTH_NO_DISPONIBLE", todos, 60);
    default: return r("error", "GENERICO");
  }
}

const campoClave = (id) => document.getElementById(id);

/** Vuelve a ocultar las tres contraseñas (type=password, icono y nombre accesible «Mostrar contraseña»). */
function ocultarClaves() {
  for (const id of CAMPOS_CLAVE) {
    const input = campoClave(id);
    if (input) input.type = "password";
  }
  document.querySelectorAll(".btn-ver-clave").forEach((btn) => {
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", "Mostrar contraseña");
    btn.querySelector("use")?.setAttribute("href", "#i-ojo");
  });
}

/** Borra los campos indicados (por defecto los tres) y los deja ocultos. */
function limpiarFormClave(campos = CAMPOS_CLAVE) {
  for (const id of campos) {
    const input = campoClave(id);
    if (input) input.value = "";
  }
  ocultarClaves();
}

function pintarEstadoClave(tipo, texto) {
  const el = document.getElementById("claveEstado");
  if (!el) return;
  if (!texto) { el.textContent = ""; el.removeAttribute("data-tipo"); return; }
  el.setAttribute("data-tipo", tipo);
  // no solo color: el símbolo (y el texto) dicen si salió bien o no; el texto va escapado
  el.innerHTML = `${icono(tipo === "ok" ? "check" : tipo === "aviso" ? "espera" : "alerta")}<span>${esc(texto)}</span>`;
}

/** Deshabilita/rehabilita el formulario. Con una espera del servidor pendiente, el botón sigue deshabilitado. */
function bloquearFormClave(bloquear) {
  const esperando = Date.now() < claveEsperaHasta;
  const btn = document.getElementById("btnCambiarClave");
  if (btn) {
    btn.disabled = bloquear || esperando;
    btn.setAttribute("aria-busy", bloquear ? "true" : "false");
    btn.textContent = bloquear ? "Cambiando…" : "Cambiar contraseña";
  }
  for (const id of CAMPOS_CLAVE) { const i = campoClave(id); if (i) i.disabled = bloquear; }
  document.querySelectorAll(".btn-ver-clave").forEach((b) => { b.disabled = bloquear; });
}

function programarEsperaClave(segundos) {
  if (!segundos) return;
  claveEsperaHasta = Date.now() + segundos * 1000;
  clearTimeout(claveEsperaTimer);
  claveEsperaTimer = setTimeout(() => { claveEsperaHasta = 0; if (!enviandoClave) bloquearFormClave(false); }, segundos * 1000);
}

function textoEspera(segundos) {
  if (!segundos) return "";
  const min = Math.ceil(segundos / 60);
  return segundos < 60 ? ` Podrás intentarlo de nuevo en ${segundos} s.` : ` Podrás intentarlo de nuevo en ${min} min.`;
}

/** Token de la sesión actual (S1). Si caducó, UNA renovación (misma sesión); nunca otro inicio de sesión. */
async function tokenSesionActual() {
  if (!window.SupabaseCliente) return null;
  let s = SupabaseCliente.sesion();
  if (!s) {
    try { await renovarSesionNube(); } catch (e) { /* sin sesión */ }
    s = SupabaseCliente.sesion();
  }
  return s && typeof s.access_token === "string" && s.access_token ? s.access_token : null;
}

async function enviarCambioClave() {
  if (enviandoClave) return;                                      // doble clic / Enter repetido: una sola petición
  if (Date.now() < claveEsperaHasta) return;
  if (!(currentUser?.rol === "admin" && puedeVerVista("ajustes"))) return;
  const [actual, nueva, confirmacion] = CAMPOS_CLAVE.map((id) => campoClave(id)?.value ?? "");
  const fallo = validarCambioClave(actual, nueva, confirmacion);
  if (fallo) {
    ocultarClaves();
    pintarEstadoClave("error", MENSAJES_CLAVE[fallo.codigo]);
    campoClave(fallo.campo)?.focus();
    return;
  }
  if (!isOnline()) { ocultarClaves(); pintarEstadoClave("aviso", MENSAJES_CLAVE.SIN_CONEXION); return; }
  const base = ((window.ENTIMOTORS_SUPABASE || {}).apiUrl || "").replace(/\/+$/, "");
  if (!base) { ocultarClaves(); pintarEstadoClave("error", MENSAJES_CLAVE.GENERICO); return; }

  enviandoClave = true;
  bloquearFormClave(true);
  ocultarClaves();
  pintarEstadoClave("aviso", "Cambiando la contraseña…");
  let resultado;
  try {
    const token = await tokenSesionActual();
    if (!token) {
      resultado = interpretarRespuestaClave(401, { codigo: "SESION_INVALIDA" }, null);
    } else {
      const ctl = typeof AbortController === "function" ? new AbortController() : null;
      const t = ctl ? setTimeout(() => ctl.abort(), CLAVE_TIMEOUT_MS) : null;
      let res = null, cuerpo = null;
      try {
        res = await fetch(`${base}/api/admin/clave`, {
          method: "PUT",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ clave_actual: actual, clave_nueva: nueva, clave_confirmacion: confirmacion }),
          cache: "no-store",
          credentials: "omit",
          signal: ctl ? ctl.signal : undefined,
        });
        const txt = await res.text();
        try { cuerpo = txt ? JSON.parse(txt) : null; } catch (e) { cuerpo = null; }
      } finally { if (t) clearTimeout(t); }
      resultado = interpretarRespuestaClave(res.status, cuerpo, res.headers?.get?.("Retry-After") ?? null);
    }
  } catch (e) {
    // sin respuesta (red o tiempo agotado): el servidor pudo haber aplicado el cambio → no se reintenta, se dice claro
    resultado = { tipo: "aviso", codigo: "DESCONOCIDO", texto: MENSAJES_CLAVE.DESCONOCIDO, esperaS: null, limpiar: CAMPOS_CLAVE.slice() };
  } finally {
    enviandoClave = false;
  }
  limpiarFormClave(resultado.limpiar);
  programarEsperaClave(resultado.esperaS);
  bloquearFormClave(false);
  pintarEstadoClave(resultado.tipo, resultado.texto + (resultado.tipo === "aviso" && resultado.codigo !== "DESCONOCIDO" ? textoEspera(resultado.esperaS) : ""));
  if (resultado.tipo === "error") campoClave(resultado.limpiar[0])?.focus();
}

/** Muestra/oculta UNA contraseña. Solo cambia el type: el valor no se toca, no se copia, no se lee. */
function alternarVerClave(btn) {
  const input = campoClave(btn?.dataset?.campo);
  if (!input || !CAMPOS_CLAVE.includes(input.id)) return;
  const mostrar = input.type === "password";
  input.type = mostrar ? "text" : "password";
  btn.setAttribute("aria-pressed", mostrar ? "true" : "false");
  btn.setAttribute("aria-label", mostrar ? "Ocultar contraseña" : "Mostrar contraseña");
  btn.querySelector("use")?.setAttribute("href", mostrar ? "#i-ojo-tachado" : "#i-ojo");
}

/** Estado de la tarjeta al entrar en Ajustes: solo para el administrador; con cuenta del taller (nube) el formulario funciona. */
function prepararSeguridad() {
  const card = document.getElementById("cardSeguridad");
  if (!card) return;
  const visible = !!currentUser && currentUser.rol === "admin" && puedeVerVista("ajustes");
  card.style.display = visible ? "" : "none";
  prepararPinPropietario();   // 3.15 (Bloque 4): tarjeta propia, mismas reglas de visibilidad
  if (!visible) { limpiarFormClave(); pintarEstadoClave(null, ""); return; }
  const conCuenta = currentUser.origen === "supabase";
  document.getElementById("claveSinCuenta").style.display = conCuenta ? "none" : "";
  document.getElementById("formClaveAdmin").style.display = conCuenta ? "" : "none";
}

document.getElementById("formClaveAdmin")?.addEventListener("submit", (e) => { e.preventDefault(); enviarCambioClave(); });

/* ================= 3.15 · BLOQUE 4 · PIN DEL PROPIETARIO (Ajustes → Seguridad) =================
   Configurar (no hay PIN), cambiar (con el PIN actual), recuperar («olvidé»: con la contraseña de la cuenta) y desbloquear (tras
   demasiados intentos: con la contraseña). El servidor es la autoridad: hash scrypt+pepper, límites de intentos y auditoría. El PIN solo
   vive en los campos mientras se escribe: tras cada envío se vacían; nunca entra en almacenamiento, logs, URLs ni mensajes.
   Sin PIN configurado: lo normal funciona; lo destructivo queda bloqueado hasta configurarlo (no hay PIN por defecto). */
const CAMPOS_PIN_PROP = ["pinPropActual", "pinPropClave", "pinPropNuevo", "pinPropConfirmar"];
let pinPropModo = "cambiar", pinPropEstadoSrv = null, pinPropEnviando = false;
const MENSAJES_PIN_PROP = {
  PIN_INVALIDO: "El PIN son exactamente 6 dígitos.", PIN_DEBIL: "Ese PIN es demasiado fácil de adivinar (repetido, en escalera o muy común). Elige otro.",
  PIN_NO_COINCIDE: "La confirmación no coincide con el PIN nuevo.", PIN_INCORRECTO: "El PIN actual no es correcto.",
  CLAVE_INCORRECTA: "La contraseña de la cuenta no es correcta.", REAUTENTICACION_REQUERIDA: "Confirma con tu PIN actual o con la contraseña de tu cuenta.",
  CLAVE_BLOQUEADA: "Demasiados intentos con la contraseña. Espera unos minutos.", BLOQUEADO_SOLICITANTE: "Demasiados intentos. Espera unos minutos.",
  BLOQUEADO_GLOBAL: "Demasiados intentos. Espera unos minutos.", BLOQUEADO_ADMIN: "El PIN está bloqueado por demasiados intentos. Desbloquéalo con la contraseña de tu cuenta.",
  PIN_NO_CONFIGURADO_EN_SERVIDOR: "El servidor todavía no tiene activadas las autorizaciones con PIN.", SIN_SESION: "Inicia sesión de nuevo.",
  SESION_INVALIDA: "Inicia sesión de nuevo.", SOLO_ADMIN: "Solo el administrador.",
};
function limpiarFormPinProp() { CAMPOS_PIN_PROP.forEach((id) => { const el = document.getElementById(id); if (el) el.value = ""; }); }
function pintarPinProp(tipo, texto) { const el = document.getElementById("pinPropMsg"); if (el) { el.textContent = texto || ""; el.dataset.tipo = tipo || ""; } }
function pinPropBase() { return ((window.ENTIMOTORS_SUPABASE || {}).apiUrl || "").replace(/\/+$/, ""); }
async function pinPropLlamar(metodo, ruta, cuerpo) {
  const base = pinPropBase(), token = await tokenSesionActual();
  if (!base) return { status: 0, datos: { codigo: "PIN_NO_CONFIGURADO_EN_SERVIDOR" } };
  if (!token) return { status: 401, datos: { codigo: "SIN_SESION" } };
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const t = ctl ? setTimeout(() => ctl.abort(), 20000) : null;
  try {
    const res = await fetch(base + ruta, { method: metodo, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined, cache: "no-store", credentials: "omit", signal: ctl ? ctl.signal : undefined });
    const txt = await res.text(); let datos = null; try { datos = txt ? JSON.parse(txt) : null; } catch (e) { datos = null; }
    return { status: res.status, datos };
  } finally { if (t) clearTimeout(t); }
}
function pintarModoPinProp() {
  const e = pinPropEstadoSrv || {};
  const modo = e.bloqueado ? "desbloquear" : !e.configurado ? "configurar" : pinPropModo;
  const ver = (id, v) => { const el = document.getElementById(id); if (el) el.style.display = v ? "" : "none"; };
  ver("filaPinActual", modo === "cambiar"); ver("filaPinClaveCuenta", modo !== "cambiar");
  ver("filaPinNuevo", modo !== "desbloquear"); ver("filaPinConfirmar", modo !== "desbloquear");
  ver("btnPinPropOlvide", modo === "cambiar"); ver("btnPinPropCambiar", modo === "recuperar");
  const btn = document.getElementById("btnPinPropGuardar");
  if (btn) btn.textContent = modo === "configurar" ? "Configurar PIN" : modo === "desbloquear" ? "Desbloquear" : modo === "recuperar" ? "Reemplazar PIN" : "Cambiar PIN";
  const est = document.getElementById("pinPropEstado");
  if (est) est.textContent = e.error ? e.error : e.bloqueado ? "Bloqueado por demasiados intentos: las acciones destructivas no se pueden autorizar hasta desbloquearlo."
    : !e.configurado ? "Todavía NO hay PIN del propietario: las acciones destructivas están bloqueadas hasta configurarlo."
    : `Configurado${e.actualizado_en ? " · último cambio " + FechaNegocio.fechaHora(e.actualizado_en) : ""}.`;
  return modo;
}
async function prepararPinPropietario() {
  const form = document.getElementById("formPinPropietario");
  if (!form) return;
  const card = document.getElementById("cardPinPropietario");
  const visible = !!currentUser && currentUser.rol === "admin" && puedeVerVista("ajustes");
  if (card) card.style.display = visible ? "" : "none";
  if (!visible) { limpiarFormPinProp(); return; }
  const conCuenta = currentUser?.rol === "admin" && currentUser?.origen === "supabase";
  form.style.display = conCuenta ? "" : "none";
  limpiarFormPinProp(); pintarPinProp(null, "");
  if (!conCuenta) { const est = document.getElementById("pinPropEstado"); if (est) est.textContent = "Disponible cuando inicias sesión con tu cuenta de administrador."; return; }
  if (!isOnline()) { pinPropEstadoSrv = { error: "Sin conexión: el estado del PIN se consulta al servidor." }; pintarModoPinProp(); return; }
  try {
    const r = await pinPropLlamar("GET", "/api/admin/pin/estado");
    pinPropEstadoSrv = r.status === 200 && r.datos ? r.datos : { error: MENSAJES_PIN_PROP[r.datos?.codigo] || "No se pudo consultar el PIN." };
  } catch (e) { pinPropEstadoSrv = { error: "No se pudo consultar el PIN (sin respuesta del servidor)." }; }
  pinPropModo = "cambiar";
  pintarModoPinProp();
}
async function enviarPinPropietario() {
  if (pinPropEnviando) return;
  const modo = pintarModoPinProp();
  const v = (id) => (document.getElementById(id)?.value || "");
  const actual = v("pinPropActual"), clave = v("pinPropClave"), nuevo = v("pinPropNuevo"), conf = v("pinPropConfirmar");
  if (!isOnline()) { limpiarFormPinProp(); pintarPinProp("aviso", "Sin conexión: el PIN solo se cambia en línea. No se hizo nada."); return; }
  if (modo !== "desbloquear") {
    if (!/^[0-9]{6}$/.test(nuevo)) { pintarPinProp("error", MENSAJES_PIN_PROP.PIN_INVALIDO); return; }
    if (nuevo !== conf) { limpiarFormPinProp(); pintarPinProp("error", MENSAJES_PIN_PROP.PIN_NO_COINCIDE); return; }
  }
  if (modo === "cambiar" && !/^[0-9]{6}$/.test(actual)) { pintarPinProp("error", "Escribe tu PIN actual (o usa «Olvidé el PIN»)."); return; }
  if (modo !== "cambiar" && !clave) { pintarPinProp("error", "Escribe la contraseña de tu cuenta."); return; }
  const cuerpo = modo === "desbloquear" ? { clave_cuenta: clave }
    : modo === "cambiar" ? { pin_actual: actual, pin_nuevo: nuevo, pin_confirmacion: conf } : { clave_cuenta: clave, pin_nuevo: nuevo, pin_confirmacion: conf };
  limpiarFormPinProp();   // el PIN y la contraseña ya solo viven en `cuerpo`, que muere con esta función
  pinPropEnviando = true; pintarPinProp("aviso", "Guardando…");
  let r;
  try { r = await pinPropLlamar(modo === "desbloquear" ? "POST" : "PUT", modo === "desbloquear" ? "/api/admin/pin/desbloquear" : "/api/admin/pin", cuerpo); }
  catch (e) { r = { status: 0, datos: null }; }
  finally { pinPropEnviando = false; }
  if (r.status === 200) {
    pintarPinProp("ok", modo === "desbloquear" ? "Desbloqueado. Los intentos vuelven a cero."
      : modo === "configurar" ? "PIN del propietario configurado. Ya se pueden autorizar las acciones destructivas."
      : "PIN reemplazado. El anterior ya no sirve y las autorizaciones pendientes quedaron anuladas.");
    await prepararPinPropietario();
    pintarPinProp("ok", document.getElementById("pinPropMsg")?.textContent || "Listo.");
    return;
  }
  const c = r.datos?.codigo;
  const seg = Number(r.datos?.reintentar_en_s);
  pintarPinProp("error", (MENSAJES_PIN_PROP[c] || (r.status === 0 ? "Sin respuesta del servidor: revisa el estado antes de reintentar." : "No se pudo guardar el PIN."))
    + (seg > 0 ? ` (unos ${Math.ceil(seg / 60)} min)` : ""));
  if (c === "BLOQUEADO_ADMIN") await prepararPinPropietario();
}
document.getElementById("formPinPropietario")?.addEventListener("submit", (e) => { e.preventDefault(); enviarPinPropietario(); });
document.getElementById("btnPinPropOlvide")?.addEventListener("click", () => { pinPropModo = "recuperar"; limpiarFormPinProp(); pintarPinProp(null, "Recuperación: confirma con la contraseña de tu cuenta y elige un PIN nuevo. El anterior no se puede ver: se reemplaza."); pintarModoPinProp(); });
document.getElementById("btnPinPropCambiar")?.addEventListener("click", () => { pinPropModo = "cambiar"; limpiarFormPinProp(); pintarPinProp(null, ""); pintarModoPinProp(); });
window.addEventListener("pagehide", () => limpiarFormPinProp());
document.querySelectorAll(".btn-ver-clave").forEach((btn) => btn.addEventListener("click", () => alternarVerClave(btn)));
// al irse de la página (o congelarla el navegador) no queda nada escrito
window.addEventListener("pagehide", () => limpiarFormClave());

/* ---- Buscar actualización ahora ----
   ANTES este botón desregistraba todos los Service Workers, borraba todas las
   cachés y recargaba: instalaba la versión publicada sin ofrecer la copia de
   seguridad, pasaba por encima del «Ahora no» y, sin señal, dejaba el equipo sin
   su caché (el navegador mostraba su página de error hasta que volviera Internet).

   Ahora SOLO COMPRUEBA. Nunca desregistra, nunca borra cachés y nunca recarga por
   su cuenta. Si hay una versión nueva abre el MISMO aviso de siempre (copia y
   actualizar / solo copia / ahora no); quien activa el worker nuevo sigue siendo
   únicamente «Crear copia y actualizar», con el mensaje «activar-ya». */
const ESPERA_ACTUALIZACION_MS = 20000;   // tope para comprobar y para que un worker nuevo termine de instalarse

/* Resuelve con lo que devuelva `promesa`, o con "timeout" si tarda más de `ms`.
   Si `promesa` rechaza, rechaza. La promesa perdedora no se cancela (no se puede) pero
   tampoco queda un rechazo sin atender. */
function conPlazo(promesa, ms) {
  const p = Promise.resolve(promesa);
  p.catch(() => {});
  let reloj;
  const plazo = new Promise((resolve) => { reloj = setTimeout(() => resolve("timeout"), ms); });
  return Promise.race([p, plazo]).finally(() => clearTimeout(reloj));
}

/* Espera a que `worker` termine de instalarse. "instalado": quedó listo (esperando, o ya
   activo si no había ningún cliente al que esperar). "fallo": la instalación se abortó
   (worker "redundant"). "timeout": no terminó a tiempo. */
function esperarInstalacionSW(worker, ms) {
  return new Promise((resolve) => {
    const veredicto = () => ["installed", "activating", "activated"].includes(worker.state) ? "instalado"
      : worker.state === "redundant" ? "fallo" : null;
    const ya = veredicto();
    if (ya) { resolve(ya); return; }
    let reloj = null;
    const salir = (r) => { clearTimeout(reloj); worker.removeEventListener("statechange", alCambiar); resolve(r); };
    const alCambiar = () => { const r = veredicto(); if (r) salir(r); };
    reloj = setTimeout(() => salir("timeout"), ms);
    worker.addEventListener("statechange", alCambiar);
  });
}

async function buscarActualizacion() {
  if (navigator.onLine === false) {
    toast("Sin conexión: ahora no se puede buscar actualizaciones. La app sigue funcionando igual.", "off");
    return "sin-conexion";
  }
  if (!("serviceWorker" in navigator)) {
    toast("Este navegador no permite buscar actualizaciones automáticas.", "off");
    return "sin-soporte";
  }
  toast("Buscando la última versión…");

  let reg;
  try { reg = await navigator.serviceWorker.getRegistration(); }
  catch (e) { toast("No se pudo comprobar en este dispositivo.", "off"); return "error"; }

  if (!reg) {
    // Sin Service Worker no hay nada que actualizar ni que proteger: se prepara la
    // instalación con la misma llamada del arranque, sin forzar nada ni recargar.
    try { await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }); }
    catch (e) { toast("No se pudo preparar la instalación en este dispositivo.", "off"); return "sin-sw"; }
    toast("Instalación preparada en este dispositivo.");
    return "sin-sw-registrado";
  }

  // Una versión que ya estaba esperando (p. ej. tras un «Ahora no» y una recarga) no
  // vuelve a avisar sola: se le muestra a quien lo pide.
  if (reg.waiting) { abrirAvisoVersionNueva({ forzar: true }); return "nueva"; }

  if (!reg.installing) {
    let r;
    try { r = await conPlazo(reg.update(), ESPERA_ACTUALIZACION_MS); }
    catch (e) { toast("No se pudo comprobar ahora. Revisa tu conexión e inténtalo de nuevo.", "off"); return "error"; }
    if (r === "timeout") { toast("La comprobación está tardando más de lo normal. Inténtalo de nuevo en un momento.", "off"); return "timeout"; }
  }

  // update() resuelve cuando el worker nuevo EMPIEZA a instalarse, no cuando termina.
  const nuevo = reg.waiting || reg.installing;
  if (!nuevo) { toast("Ya tienes la última versión"); return "al-dia"; }
  const estado = await esperarInstalacionSW(nuevo, ESPERA_ACTUALIZACION_MS);
  if (estado === "instalado") { abrirAvisoVersionNueva({ forzar: true }); return "nueva"; }
  if (estado === "fallo") { toast("No se pudo preparar la versión nueva. Inténtalo otra vez con conexión.", "off"); return "fallo"; }
  toast("La comprobación está tardando más de lo normal. Inténtalo de nuevo en un momento.", "off");
  return "timeout";
}

alHacerClicUnaVez(document.getElementById("btnForzarActualizacion"), buscarActualizacion);

/* ================= RESPALDO, VERIFICACIÓN Y RESTAURACIÓN =================
   Toda la información del taller existe únicamente en este dispositivo. El
   respaldo es lo único que separa al cliente de perderlo todo si se le rompe el
   teléfono, así que se trata como la operación más importante del sistema:

   1. se arma el archivo con TODAS las tablas respaldables;
   2. se vuelve a leer y se compara tabla por tabla contra la base;
   3. solo si cuadra se le entrega a la persona;
   4. si no cuadra, se le dice — nunca se entrega una copia en la que no confiamos.

   El archivo lleva su propia cabecera con versión de app, versión de esquema,
   fecha e identificador, para que al restaurarlo se sepa exactamente de dónde
   salió y si el esquema es compatible. */

const VERSION_APP = "3.17.3";
const VERSION_RESPALDO = 2; // formato del archivo, no de la app

async function armarRespaldo() {
  const data = {};
  const conteos = {};
  for (const store of ALL_STORES) {
    const filas = await DB.getAll(store);
    data[store] = filas;
    conteos[store] = filas.length;
  }
  const total = Object.values(conteos).reduce((a, b) => a + b, 0);
  return {
    // 3.15 (Bloque 5): la copia dice QUÉ es. En modo nube es la caché de este dispositivo, no el respaldo de la empresa: el importador 3.13
    // la rechaza (importarla duplicaría la nube) y ningún restaurador la toma por un respaldo completo.
    formato: "entimotors-copia-dispositivo", alcance: alcanceCopia(),
    version: VERSION_RESPALDO,
    versionApp: VERSION_APP,
    esquemaDB: db?.version ?? null,
    idRespaldo: `ENTI-${FechaNegocio.hoy()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    exportadoEn: new Date().toISOString(),
    exportadoPor: currentUser?.nombre || "—",
    dispositivo: navigator.userAgent.slice(0, 120),
    conteos, totalRegistros: total,
    data,
  };
}

/* Vuelve a leer la base y la compara con lo que se acaba de escribir en el
   archivo. Es la diferencia entre "descargué un respaldo" y "tengo un respaldo
   que sirve". */
async function verificarRespaldo(respaldo) {
  const problemas = [];
  for (const store of ALL_STORES) {
    const enBase = (await DB.getAll(store)).length;
    const enArchivo = (respaldo.data[store] || []).length;
    if (enBase !== enArchivo) problemas.push(`${store}: la base tiene ${enBase} y el archivo ${enArchivo}`);
  }
  // el archivo tiene que poder volver a leerse: si el JSON no sobrevive el
  // viaje de ida y vuelta, no sirve de nada aunque los números cuadren
  let texto;
  try {
    texto = JSON.stringify(respaldo);
    const releido = JSON.parse(texto);
    if (releido.totalRegistros !== respaldo.totalRegistros) problemas.push("el archivo no se relee igual");
  } catch (e) {
    problemas.push("no se pudo generar el archivo: " + e.message);
  }
  return { ok: problemas.length === 0, problemas, texto, bytes: texto ? new Blob([texto]).size : 0 };
}

function nombreArchivoRespaldo(respaldo) {
  return `entimotors-backup-${FechaNegocio.diaDe(respaldo.exportadoEn) || String(respaldo.exportadoEn).slice(0, 10)}-${respaldo.idRespaldo.split("-").pop()}.json`;
}

/* 3.15 (Bloque 5) · la interfaz dice la verdad sobre QUÉ se respalda. En modo nube, lo que hay en el teléfono es una caché: la copia sirve
   para tener a mano lo que se veía, pero NO recupera la empresa (no trae las fotos, ni la auditoría completa de la nube, ni los usuarios)
   y en ese modo no se restaura desde aquí. El respaldo de la EMPRESA (base de datos + fotos, con manifiesto y restauración de prueba) lo
   hace el administrador técnico con operacion/respaldo antes de cada actualización. */
function alcanceCopia() { return demoProhibido() ? "cache-nube" : "datos-locales"; }
const TEXTOS_RESPALDO = {
  "cache-nube": {
    titulo: "Copia de este dispositivo (no es el respaldo de la empresa)",
    alcance: "Guarda lo que este teléfono tiene en caché de la nube, para tenerlo a mano. Se vuelve a leer y se comprueba tabla por tabla antes de dártelo.",
    noEmpresa: "Esta copia NO recupera la empresa: no incluye las fotos, ni la auditoría completa, ni los usuarios, y en modo nube no se restaura desde aquí. El respaldo completo (base de datos + fotos, verificado y restaurado en una prueba) lo hace el administrador técnico antes de cada actualización.",
    restaurar: "No disponible en modo nube: restaurar un archivo aquí mezclaría o sobrescribiría los datos reales del taller. Para los datos de la 3.13 usa «Pasar los datos de la versión 3.13 a la nube».",
    compartir: "Copia de la caché de ENTIMOTORS de este dispositivo (NO es el respaldo completo de la empresa)",
    aviso: "Antes de actualizar puedes guardar una copia de lo que este dispositivo tiene en caché. Tus datos siguen en la nube: la actualización no los toca.",
  },
  "datos-locales": {
    titulo: "Copia de este dispositivo",
    alcance: "Guarda un archivo con TODO lo que este dispositivo tiene guardado (modo local). Antes de dártelo se vuelve a leer y se comprueba tabla por tabla.",
    noEmpresa: "",
    restaurar: "Elige el archivo y te mostramos qué trae antes de tocar nada. Después decides si reemplaza lo que hay o si se suma.",
    compartir: "Copia de los datos de ENTIMOTORS guardados en este dispositivo",
    aviso: "Antes de actualizar conviene guardar una copia de lo que este dispositivo tiene guardado. Si algo saliera mal, con esa copia se recupera lo de este dispositivo.",
  },
};
function prepararTarjetaRespaldo() {
  const t = TEXTOS_RESPALDO[alcanceCopia()];
  const poner = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
  poner("respaldoTitulo", t.titulo); poner("respaldoAlcance", t.alcance); poner("restaurarAlcance", t.restaurar); poner("versionNuevaAvisoCopia", t.aviso);
  const ne = document.getElementById("respaldoNoEmpresa");
  if (ne) { ne.textContent = t.noEmpresa; ne.style.display = t.noEmpresa ? "" : "none"; }
  const lab = document.getElementById("labelRestaurar");   // estado «restauración no disponible en este modo»: ni se ofrece el botón
  if (lab) lab.style.display = alcanceCopia() === "cache-nube" ? "none" : "inline-block";
}
/* Estados de la copia: preparando → verificada | fallida. «Verificada» significa aquí: conteos iguales y el archivo se relee igual. */
function pintarEstadoPreparando(caja) {
  const el = document.getElementById(caja);
  if (!el) return;
  el.style.display = "block"; el.className = "respaldo-estado"; el.setAttribute("data-estado", "preparando");
  el.innerHTML = `<b>⏳ Preparando la copia…</b><br><span style="color:var(--text-faint);">Leyendo y comprobando tabla por tabla.</span>`;
}
function pintarEstadoRespaldo(caja, respaldo, verificacion) {
  const el = document.getElementById(caja);
  if (!el) return;
  el.style.display = "block";
  el.className = `respaldo-estado ${verificacion.ok ? "ok" : "mal"}`;
  el.setAttribute("data-estado", verificacion.ok ? "verificada" : "fallida");
  el.innerHTML = verificacion.ok
    ? `<b>✅ Copia ${respaldo.alcance === "cache-nube" ? "de la caché " : ""}verificada — ${respaldo.totalRegistros} registros</b><br>
       <span style="color:var(--text-faint);">Conteos iguales a lo guardado y el archivo se relee igual.${respaldo.alcance === "cache-nube" ? " No es el respaldo de la empresa." : ""}</span><br>
       <span style="color:var(--text-faint);">${respaldo.idRespaldo} · ${Math.max(1, Math.round(verificacion.bytes / 1024))} KB</span>
       <div class="respaldo-conteos">${ALL_STORES.filter(k => respaldo.conteos[k]).map(k => `<span>${esc(k)} <b>${respaldo.conteos[k]}</b></span>`).join("")}</div>`
    : `<b>⚠️ La copia no se pudo verificar</b><br>${verificacion.problemas.map(esc).join("<br>")}`;
}

// deja constancia local de cuándo fue la última copia buena, para poder
// recordárselo a la persona si lleva mucho sin hacer una
function anotarUltimoRespaldo(respaldo) {
  try {
    localStorage.setItem("enti_ultimo_respaldo", JSON.stringify({
      idRespaldo: respaldo.idRespaldo, en: respaldo.exportadoEn, registros: respaldo.totalRegistros,
    }));
  } catch (e) {}
  pintarUltimoRespaldo();
}

function pintarUltimoRespaldo() {
  prepararTarjetaRespaldo();
  const el = document.getElementById("ultimoRespaldoInfo");
  if (!el) return;
  let info = null;
  try { info = JSON.parse(localStorage.getItem("enti_ultimo_respaldo") || "null"); } catch (e) {}
  if (!info) { el.innerHTML = `<b style="color:var(--red);">Todavía no has hecho ninguna copia en este dispositivo.</b>`; return; }
  // días de calendario empresariales («ayer» = el día anterior en Honduras, no «hace 24 h»)
  const dias = FechaNegocio.diaDe(info.en) ? FechaNegocio.diferenciaDias(FechaNegocio.diaDe(info.en), FechaNegocio.hoy()) : 0;
  const cuando = dias <= 0 ? "hoy" : dias === 1 ? "ayer" : `hace ${dias} días`;
  el.innerHTML = dias >= 7
    ? `<b style="color:var(--amber);">Última copia ${cuando}</b> (${info.registros} registros) — conviene hacer una nueva.`
    : `Última copia ${cuando} · ${info.registros} registros · ${esc(info.idRespaldo)}`;
}

function descargarArchivo(nombre, texto, tipo = "application/json") {
  const blob = new Blob([texto], { type: tipo });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/* Genera, verifica y entrega. Devuelve el respaldo verificado o null si algo
   no cuadró — quien la llama decide qué hacer, pero nunca sigue a ciegas. */
async function generarRespaldoVerificado(cajaEstado) {
  if (cajaEstado) pintarEstadoPreparando(cajaEstado);
  const respaldo = await armarRespaldo();
  const verif = await verificarRespaldo(respaldo);
  if (cajaEstado) pintarEstadoRespaldo(cajaEstado, respaldo, verif);
  if (!verif.ok) {
    toast("La copia no se pudo verificar — revisa el detalle antes de continuar", "off");
    return null;
  }
  anotarUltimoRespaldo(respaldo);
  registrarAuditoria("respaldo", "sistema", null, `${respaldo.idRespaldo} · ${respaldo.totalRegistros} registros`);
  return { respaldo, verif };
}

document.getElementById("btnRespaldarDatos").addEventListener("click", async () => {
  toast("Preparando y verificando la copia…");
  const r = await generarRespaldoVerificado("respaldoEstado");
  if (!r) return;
  descargarArchivo(nombreArchivoRespaldo(r.respaldo), r.verif.texto);
  toast(`Copia verificada y descargada · ${r.respaldo.totalRegistros} registros`);
});

/* Compartir usa el menú del propio teléfono, así el archivo puede irse por
   WhatsApp, a Archivos o a otra persona. WhatsApp aquí es solo el camión de
   mudanza: la restauración siempre se hace eligiendo el archivo a mano. */
document.getElementById("btnCompartirRespaldo").addEventListener("click", async () => {
  toast("Preparando y verificando la copia…");
  const r = await generarRespaldoVerificado("respaldoEstado");
  if (!r) return;
  const archivo = new File([r.verif.texto], nombreArchivoRespaldo(r.respaldo), { type: "application/json" });

  if (navigator.canShare?.({ files: [archivo] })) {
    try {
      await navigator.share({
        files: [archivo],
        title: "Copia de seguridad ENTIMOTORS",
        text: `${TEXTOS_RESPALDO[r.respaldo.alcance || "datos-locales"].compartir} · ${FechaNegocio.fecha(r.respaldo.exportadoEn)} · ${r.respaldo.totalRegistros} registros.`,
      });
      toast("Copia compartida");
    } catch (err) {
      if (err?.name !== "AbortError") toast("No se pudo abrir el menú de compartir — se descargó en su lugar", "off");
      if (err?.name !== "AbortError") descargarArchivo(archivo.name, r.verif.texto);
    }
    return;
  }
  descargarArchivo(archivo.name, r.verif.texto);
  toast("Este navegador no comparte archivos: se descargó la copia", "off");
});

/* ---- restauración ---- */
let respaldoParaRestaurar = null;
let modoRestauracion = "reemplazar";

document.getElementById("inputRestaurar").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  // SYNC-10: con nube, «Restaurar» mezclaría el archivo registro a registro con la base real (y el dinero ni siquiera se
  // puede escribir así). Un respaldo de la 3.13 va por el importador: validado, atómico y sin duplicar.
  if (demoProhibido()) { toast("En modo nube no se restaura un respaldo del teléfono: mezclaría o sobrescribiría los datos reales del taller. Para los datos de la 3.13 usa «Pasar los datos de la versión 3.13 a la nube».", "off"); return; }

  let respaldo;
  try { respaldo = JSON.parse(await file.text()); }
  catch { toast("Ese archivo no es un respaldo válido", "off"); return; }
  if (!respaldo?.data || typeof respaldo.data !== "object") { toast("Ese archivo no es un respaldo válido", "off"); return; }

  respaldoParaRestaurar = respaldo;
  modoRestauracion = "reemplazar";
  document.querySelectorAll("#restaurarModo .seg-opt").forEach(b => b.classList.toggle("active", b.dataset.modo === "reemplazar"));

  const fecha = respaldo.exportadoEn ? FechaNegocio.fechaHora(respaldo.exportadoEn) : "fecha desconocida";
  document.getElementById("restaurarOrigen").innerHTML =
    `${esc(file.name)} · hecho el ${esc(fecha)}${respaldo.versionApp ? ` con la versión ${esc(respaldo.versionApp)}` : ""}${respaldo.idRespaldo ? ` · ${esc(respaldo.idRespaldo)}` : ""}`;

  // qué trae el archivo frente a lo que ya hay
  const actuales = {};
  for (const store of ALL_STORES) actuales[store] = (await DB.getAll(store)).length;
  const traeTotal = ALL_STORES.reduce((a, k) => a + (respaldo.data[k]?.length || 0), 0);
  const hayTotal = Object.values(actuales).reduce((a, b) => a + b, 0);

  document.getElementById("restaurarResumen").innerHTML =
    `<b>El archivo trae ${traeTotal} registros.</b> Ahora mismo en este dispositivo hay ${hayTotal}.
     <div class="respaldo-conteos">${ALL_STORES
       .filter(k => (respaldo.data[k]?.length || 0) || actuales[k])
       .map(k => `<span>${esc(k)} <b>${actuales[k]} → ${respaldo.data[k]?.length || 0}</b></span>`).join("")}</div>`;

  // un respaldo de un esquema más nuevo puede traer tablas que esta versión no entiende
  const desconocidas = Object.keys(respaldo.data).filter(k => !ALL_STORES.includes(k));
  const aviso = document.getElementById("restaurarAviso");
  if (respaldo.esquemaDB && db && respaldo.esquemaDB > db.version) {
    aviso.className = "aviso-fuerte peligro";
    aviso.textContent = `Este respaldo se hizo con una versión más nueva del sistema (esquema ${respaldo.esquemaDB} contra ${db.version} de aquí). Puede que algunos datos no se entiendan. Actualiza la app antes de restaurar.`;
  } else if (desconocidas.length) {
    aviso.className = "aviso-fuerte";
    aviso.textContent = `El archivo trae información que esta versión no conoce (${desconocidas.join(", ")}) y esa parte se dejará fuera.`;
  } else {
    aviso.className = "aviso-fuerte";
    aviso.textContent = "Antes de tocar nada se guardará automáticamente una copia de lo que hay ahora, por si necesitas volver atrás.";
  }

  actualizarExplicacionRestauracion();
  document.getElementById("modalRestaurar").classList.add("active");
});

function actualizarExplicacionRestauracion() {
  document.getElementById("restaurarExplicacion").textContent = modoRestauracion === "reemplazar"
    ? "Se borra todo lo que hay en este dispositivo y queda exactamente lo del archivo. Es lo correcto si cambiaste de celular o estás recuperando de un desastre."
    : "Se conserva lo que ya hay y solo se agregan los registros del archivo que no existan aquí (se comparan por identificador). Nada se borra, pero pueden quedar duplicados si el mismo dato se creó por separado en los dos dispositivos.";
}

document.getElementById("restaurarModo").addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-opt");
  if (!btn) return;
  modoRestauracion = btn.dataset.modo;
  document.querySelectorAll("#restaurarModo .seg-opt").forEach(b => b.classList.toggle("active", b === btn));
  actualizarExplicacionRestauracion();
});

document.getElementById("btnCancelarRestaurar").addEventListener("click", () => {
  respaldoParaRestaurar = null;
  document.getElementById("modalRestaurar").classList.remove("active");
});

alHacerClicUnaVez(document.getElementById("btnConfirmarRestaurar"), async () => {
  const respaldo = respaldoParaRestaurar;
  if (!respaldo) return;
  // 3.15 (Bloque 4): segunda barrera — si la sesión pasó a ser de nube con el modal abierto, no se toca nada
  if (demoProhibido()) { respaldoParaRestaurar = null; document.getElementById("modalRestaurar").classList.remove("active"); toast("En modo nube no se restaura un respaldo del teléfono: mezclaría o sobrescribiría los datos reales del taller. Para los datos de la 3.13 usa «Pasar los datos de la versión 3.13 a la nube».", "off"); return; }
  const modo = modoRestauracion;

  requestAdminCode(async () => {
    // red de seguridad: antes de tocar nada, una copia de lo que hay AHORA.
    // Si la restauración sale mal, esto es lo único que permite volver.
    toast("Guardando una copia de lo actual antes de restaurar…");
    const previo = await armarRespaldo();
    const verifPrevio = await verificarRespaldo(previo);
    if (verifPrevio.ok && previo.totalRegistros > 0) {
      descargarArchivo(`entimotors-ANTES-de-restaurar-${previo.exportadoEn.slice(0, 10)}.json`, verifPrevio.texto);
    }

    let escritos = 0, omitidos = 0;
    if (modo === "reemplazar") {
      for (const store of ALL_STORES) {
        if (STORES_SOLO_AGREGAR.includes(store)) {
          // la bitácora se conserva y se le suma lo del archivo, nunca se borra
          const yaHay = new Set((await DB.getAll(store)).map(r => r.id));
          for (const registro of respaldo.data[store] || []) {
            if (registro.id !== undefined && yaHay.has(registro.id)) { omitidos++; continue; }
            const { id, ...resto } = registro;
            await DB.save(store, resto); // id nuevo: no pisa ninguna entrada existente
            escritos++;
          }
          continue;
        }
        await DB.clear(store);
        for (const registro of respaldo.data[store] || []) { await DB.save(store, registro); escritos++; }
      }
    } else {
      for (const store of ALL_STORES) {
        const existentes = new Set((await DB.getAll(store)).map(r => r.id ?? r.key));
        for (const registro of respaldo.data[store] || []) {
          const clave = registro.id ?? registro.key;
          // no se pisa nada que ya exista: combinar solo agrega lo que falta
          if (clave !== undefined && existentes.has(clave)) { omitidos++; continue; }
          await DB.save(store, registro);
          escritos++;
        }
      }
    }

    // comprobar que de verdad quedó lo que se esperaba
    const despues = {};
    for (const store of ALL_STORES) despues[store] = (await DB.getAll(store)).length;
    const totalDespues = Object.values(despues).reduce((a, b) => a + b, 0);

    markDirty();
    localStorage.setItem("enti_modo_datos", "blanco"); // ya hay datos reales: no volver a sembrar demo
    registrarAuditoria("restaurar", "sistema", null, `${modo} · ${escritos} escritos, ${omitidos} omitidos · ${respaldo.idRespaldo || "sin id"}`);
    respaldoParaRestaurar = null;
    document.getElementById("modalRestaurar").classList.remove("active");
    toast(`Restaurado: ${escritos} registros escritos${omitidos ? `, ${omitidos} ya existían` : ""} · ahora hay ${totalDespues}`);
    await continuarArranque(null);
  });
});

document.getElementById("btnEmpezarDeCero").addEventListener("click", async () => {
  // SYNC-10: con nube esto vaciaría entimotors_os_demo (los datos de la 3.13 que quizá aún no se importaron): nunca.
  if (demoProhibido()) { toast("Con la nube no se borra nada desde este teléfono.", "off"); return; }
  const ok = await showConfirm(
    "Esto borra TODA la información guardada en este dispositivo: clientes, órdenes, ventas, caja, inventario, todo. No se puede deshacer.",
    { titulo: "Borrar todo y empezar de cero", textoOk: "Borrar todo" }
  );
  if (!ok) return;

  requestAdminCode(async () => {
    for (const store of ALL_STORES) await DB.clear(store);
    localStorage.removeItem("enti_modo_datos");
    markDirty();
    toast("Todo borrado — elige cómo quieres empezar");
    document.getElementById("shell").classList.remove("active");
    document.getElementById("gateModo").classList.add("active");
  });
});

/* ================= SYNC-10 · pasar los datos de la 3.13 a la nube =================
   La 3.13 guardaba todo SOLO en este teléfono (entimotors_os_demo). Con la 3.14 y sesión de nube, esos datos siguen ahí
   pero ya no se ven (la app lee la nube): nunca deben quedar invisibles sin explicación. El administrador los pasa con
   el importador (import-313.js): fuente → validación → vista previa (solo cantidades) → confirmación → UNA llamada
   atómica → verificación. Nunca se borra el origen: ni entimotors_os_demo ni el archivo. La marca local
   (enti_import_313) solo sirve para recuperarse si la app se cierra a mitad; la verdad la tiene el servidor. */
const CLAVE_IMPORT_313 = "enti_import_313";
const STORES_313_OPERATIVOS = ["clientes", "motos", "ordenes", "inventario", "citas", "cotizaciones", "ventas_rapidas", "caja_movimientos", "creditos", "categorias_inv"];
let imp313 = null;   // { prep, origen }

function leerMarcaImport313() { try { return JSON.parse(localStorage.getItem(CLAVE_IMPORT_313) || "null"); } catch (e) { return null; } }
function guardarMarcaImport313(m) { try { localStorage.setItem(CLAVE_IMPORT_313, JSON.stringify(m)); } catch (e) { /* sin almacenamiento: el servidor sigue mandando */ } }
const rpcImport313 = (nombre, params, o) => syncRest
  ? syncRest.rpc(nombre, params, o)
  : Promise.resolve({ ok: false, clase: "auth", codigo: "SIN_NUBE", mensaje: "No hay sesión de nube." });

/* Lo que la 3.13 dejó en ESTE teléfono. En modo nube DB.getAll de estos stores lee la caché de la nube: aquí se lee
   entimotors_os_demo directo, solo lectura. */
async function contarDatosLocales313() {
  if (!db || db.name !== BASE_TALLER) return 0;
  let n = 0;
  for (const s of STORES_313_OPERATIVOS) if (db.objectStoreNames.contains(s)) n += (await idbGetAll(s)).length;
  return n;
}
/* El mismo formato que armarRespaldo() de la 3.13 (versión 2, esquema 6), leído SIEMPRE de entimotors_os_demo. */
async function armarRespaldoLocal313() {
  const data = {}, conteos = {};
  for (const s of ALL_STORES) { data[s] = db.objectStoreNames.contains(s) ? await idbGetAll(s) : []; conteos[s] = data[s].length; }
  const ahora = new Date().toISOString();
  return {
    version: VERSION_RESPALDO, versionApp: "3.13.0",   // los datos son los de la base v6 que escribió la 3.13
    generadoPor: VERSION_APP, esquemaDB: db.version,
    idRespaldo: `ENTI-${ahora.slice(0, 10)}-LOCAL313`, exportadoEn: ahora, exportadoPor: currentUser?.nombre || "—",
    dispositivo: "este-telefono", conteos, totalRegistros: Object.values(conteos).reduce((a, b) => a + b, 0), data,
  };
}

async function revisarDatos313() {
  const el = document.getElementById("aviso313");
  if (!el) return;
  el.style.display = "none";
  if (!demoProhibido() || esMecanicoCuenta()) return;
  const marca = leerMarcaImport313();
  const admin = currentUser?.rol === "admin";
  // una importación a medias se sigue mostrando como siempre (nada queda a medias sin avisar)
  if (["aplicado", "enviando"].includes(marca?.estado)) {
    el.innerHTML = (marca.estado === "aplicado"
      ? `<b>Los datos de la versión anterior ya están en la nube.</b> Revisa que todo cuadre y dala por terminada.`
      : `<b>Una importación de los datos de la versión anterior quedó sin confirmar.</b> Ábrela para ver en qué quedó (nada queda a medias).`)
      + (admin ? ` <button type="button" class="btn small primary" id="btnAviso313" style="margin-top:0.5rem;">Revisar e importar</button>` : "");
    el.style.display = "block";
    document.getElementById("btnAviso313")?.addEventListener("click", () => abrirImport313());
    return;
  }
  const est = await estadoLegado313();
  if (!est.local) return;                                        // este dispositivo no tiene datos de la 3.13
  if (est.fuente === "servidor" && !est.pendientes.length) return; // todo lo de este teléfono ya está en la nube (lo dice el servidor)
  if (est.fuente !== "servidor" && marca?.estado === "terminado") return;   // sin red: se respeta lo que se sabía aquí
  let txt;
  if (est.fuente === "servidor") {
    const ej = est.pendientes.filter((x) => x.posibleEjemplo).length;
    const lista = est.pendientes.slice(0, 50).map((x) => `${esc(x.store)} #${esc(String(x.id))}${x.posibleEjemplo ? " (parece de ejemplo)" : ""}`).join(", ");
    txt = `<b>Este teléfono tiene ${est.pendientes.length} registro${est.pendientes.length === 1 ? "" : "s"} de la versión anterior (3.13) que no ${est.pendientes.length === 1 ? "está" : "están"} en la nube</b>`
      + `${ej ? ` (${ej} parece${ej === 1 ? "" : "n"} datos de ejemplo)` : ""}. ${est.migrado ? "El resto del taller ya se pasó a la nube. " : ""}No se han borrado ni se descartan solos.`
      + `<details style="margin-top:0.4rem;"><summary>Ver cuáles</summary><span class="hint">${lista}${est.pendientes.length > 50 ? " …" : ""}</span></details>`;
  } else {
    txt = `<b>Este teléfono tiene ${est.local} registros de la versión anterior (3.13).</b> No se pudo comprobar con la nube cuáles ya están allá (${esc(est.motivo || "sin conexión")}). No se han borrado.`;
  }
  const ofrecerImportar = admin && !est.migrado;   // negocio ya migrado: importar ya no es el flujo normal (queda en Ajustes → recuperación)
  el.innerHTML = txt + (ofrecerImportar ? ` <button type="button" class="btn small primary" id="btnAviso313" style="margin-top:0.5rem;">Revisar e importar</button>`
    : admin ? "" : " Avísale al administrador.");
  el.style.display = "block";
  document.getElementById("btnAviso313")?.addEventListener("click", () => abrirImport313());
}

/* 3.15 (Bloque 6) · ESTADO DEL LEGADO 3.13, decidido por el SERVIDOR (ya no por una marca del localStorage de un dispositivo):
   · migrado = hay una importación confirmada del negocio (migracion_313_estado);
   · pendientes = registros 3.13 de ESTE dispositivo cuyo uuid determinista no existe en la nube (migracion_313_presentes).
   Nada se marca ni se descarta: un registro nuevo (el registro 119) aparece como pendiente hasta que alguien decida qué es.
   → { local, fuente: "servidor"|"local", migrado, pendientes: [{store, id, uuid, posibleEjemplo}], motivo } */
async function estadoLegado313() {
  const local = await contarDatosLocales313();
  const base = { local, fuente: "local", migrado: false, pendientes: [], motivo: null };
  if (!demoProhibido() || !isOnline() || !syncRest) return { ...base, motivo: isOnline() ? "sin sesión de nube" : "sin conexión" };
  const e = await rpcImport313("migracion_313_estado", {});
  if (!e.ok) return { ...base, motivo: e.mensaje || e.codigo || "la nube no respondió" };
  const migrado = !!e.datos?.migrado;
  if (!local) return { ...base, fuente: "servidor", migrado };
  const p = await Import313.pendientesEnNube(await armarRespaldoLocal313(), (porTabla) => rpcImport313("migracion_313_presentes", { p_ids: porTabla }));
  if (!p.ok) return { ...base, migrado, motivo: p.motivo };
  return { local, fuente: "servidor", migrado, pendientes: p.faltan, motivo: null };
}

async function pintarEstadoImport313() {
  const el = document.getElementById("import313Estado");
  if (!el) return;
  const marca = leerMarcaImport313();
  const n = await contarDatosLocales313();
  // 3.15 (Bloque 6): con el negocio ya migrado (según el servidor) esto deja de ser el flujo normal: queda como RECUPERACIÓN
  // (p. ej. un registro de la 3.13 que no llegó a la nube). No se retira mientras el registro 119 siga pendiente.
  const est = await estadoLegado313().catch(() => null);
  const titulo = document.getElementById("import313Titulo");
  if (titulo) titulo.textContent = est?.migrado ? "Recuperación de datos de la versión 3.13" : "Pasar los datos de la versión 3.13 a la nube";
  if (est?.fuente === "servidor" && est.migrado) {
    el.textContent = n ? `El taller ya se pasó a la nube. Este teléfono tiene ${est.pendientes.length} registro${est.pendientes.length === 1 ? "" : "s"} de la 3.13 que no están allá.`
      : "El taller ya se pasó a la nube. Usa esto solo para recuperar algo de la 3.13 que haya quedado fuera.";
    return;
  }
  el.textContent = marca?.estado === "terminado" ? `Importación terminada (${marca.idRespaldo || "respaldo"}). Los datos originales siguen en este teléfono.`
    : marca?.estado === "aplicado" ? "Importado: falta revisar y darlo por terminado."
    : marca?.estado === "enviando" ? "Hay una importación sin confirmar: ábrela para ver en qué quedó."
    : n ? `Este teléfono tiene ${n} registros de la 3.13.` : "Este teléfono no tiene datos de la 3.13. También puedes usar un archivo de respaldo.";
}

function imp313Mostrar(id, html, clase) {
  const el = document.getElementById(id);
  if (html === null) { el.style.display = "none"; el.innerHTML = ""; return; }
  el.style.display = "block"; el.innerHTML = html;
  if (clase !== undefined) el.className = clase;
}
function imp313Reiniciar() {
  imp313 = null;
  document.getElementById("imp313Origen").textContent = "";
  for (const id of ["imp313Resumen", "imp313Avisos", "imp313Destino", "imp313Resultado"]) imp313Mostrar(id, null);
  document.getElementById("btnConfirmarImp313").style.display = "none";
  document.getElementById("btnFinalizarImp313").style.display = "none";
  document.getElementById("imp313Fuente").style.display = "";
}

async function abrirImport313() {
  if (!demoProhibido() || currentUser?.rol !== "admin") { toast("Solo el administrador, con sesión de nube, importa los datos del taller.", "off"); return; }
  imp313Reiniciar();
  document.getElementById("btnImp313Local").style.display = (await contarDatosLocales313()) ? "" : "none";
  document.getElementById("modalImport313").classList.add("active");
  // recuperación tras un cierre: el servidor dice en qué quedó el lote (todo o nada, nunca a medias)
  const marca = leerMarcaImport313();
  if (marca?.lote && marca.estado !== "terminado") {
    const e = await rpcImport313("import_estado", { p_lote: marca.lote });
    if (e.ok && ["aplicado", "confirmado"].includes(e.datos?.estado)) {
      guardarMarcaImport313({ ...marca, estado: e.datos.estado === "confirmado" ? "terminado" : "aplicado" });
      await imp313Verificar(marca, "Los datos ya están en la nube (importación del " + esc(FechaNegocio.fecha(marca.en) || String(marca.en || "").slice(0, 10)) + ").");
    } else if (e.ok) {
      imp313Mostrar("imp313Resultado", "La importación anterior no llegó a aplicarse: no quedó nada a medias. Vuelve a elegir los datos para intentarlo otra vez.", "respaldo-estado");
    } else {
      imp313Mostrar("imp313Resultado", "No se pudo consultar la nube (" + esc(e.mensaje || "sin conexión") + "). Inténtalo con conexión.", "respaldo-estado mal");
    }
  }
}

async function imp313Verificar(marca, titulo) {
  const t = await rpcImport313("import_totales", {});
  const cmp = t.ok && marca.esperado ? Import313.compararTotales(marca.esperado, t.datos) : null;
  imp313Mostrar("imp313Resultado", `<b>${titulo}</b><br>` + (cmp === null ? "No se pudo verificar ahora contra la nube."
    : cmp.ok ? "✅ Verificado: clientes, órdenes, inventario, ventas, créditos, abonos y caja cuadran con el respaldo."
    : "⚠️ No cuadra con el respaldo en: " + esc(cmp.diferencias.join(", ")) + ". No des por terminada la importación: pide ayuda técnica."), `respaldo-estado ${cmp?.ok ? "ok" : "mal"}`);
  document.getElementById("imp313Fuente").style.display = "none";
  document.getElementById("btnFinalizarImp313").style.display = cmp?.ok && leerMarcaImport313()?.estado === "aplicado" ? "" : "none";
}

async function imp313Cargar(respaldo, origen) {
  imp313Reiniciar();
  document.getElementById("imp313Origen").textContent = origen;
  const prep = await Import313.preparar(respaldo);
  if (prep.avisos?.length) imp313Mostrar("imp313Avisos", prep.avisos.map(esc).join("<br>"), "aviso-fuerte");
  if (!prep.ok) {
    imp313Mostrar("imp313Resumen", `<b>⚠️ Este respaldo no se puede importar. No se subió nada.</b><br>${prep.errores.map(esc).join("<br>")}`, "respaldo-estado mal");
    return;
  }
  imp313 = { prep, origen, respaldo };
  const c = prep.resumen.conteos;
  const nombres = { clientes: "Clientes", motos: "Motos", ordenes: "Órdenes", productos: "Productos", categorias: "Categorías", citas: "Citas",
    cotizaciones: "Cotizaciones", ventas: "Ventas", creditos: "Créditos", abonos: "Abonos", movimientosCaja: "Movimientos de caja" };
  imp313Mostrar("imp313Resumen", `<b>Esto es lo que se pasaría a la nube:</b><div class="respaldo-conteos">${Object.keys(nombres)
    .map((k) => `<span>${nombres[k]} <b>${c[k]}</b></span>`).join("")}</div>`, "respaldo-estado ok");
  imp313Mostrar("imp313Destino", "Comprobando la nube…", "aviso-fuerte");
  const d = await Import313.comprobarDestino(rpcImport313, prep.lote);
  const yaEsta = ["aplicado", "confirmado"].includes(d.lote?.estado);
  if (yaEsta) {
    imp313Mostrar("imp313Destino", "Estos mismos datos ya se importaron antes: no se vuelven a subir.", "aviso-fuerte");
    guardarMarcaImport313({ ...(leerMarcaImport313() || {}), lote: prep.lote, idRespaldo: prep.cabecera.idRespaldo, esperado: prep.esperado,
      estado: d.lote.estado === "confirmado" ? "terminado" : "aplicado" });
    await imp313Verificar(leerMarcaImport313(), "Ya importado.");
  } else if (d.destino === "EMPTY") {
    imp313Mostrar("imp313Destino", "La nube del taller está vacía: lista para recibir estos datos.", "aviso-fuerte");
    document.getElementById("btnConfirmarImp313").style.display = "";
  } else if (d.destino === "NON_EMPTY") {
    imp313Mostrar("imp313Destino", "<b>La nube ya tiene datos del taller.</b> Por seguridad no se importa encima (no se mezclan ni se duplican datos). Revísalo con soporte técnico.", "aviso-fuerte peligro");
  } else {
    imp313Mostrar("imp313Destino", `No se pudo comprobar la nube (${esc(d.error?.mensaje || "sin conexión")}). Sin esa comprobación no se importa.`, "aviso-fuerte peligro");
  }
}

document.getElementById("btnAbrirImport313").addEventListener("click", () => abrirImport313());
document.getElementById("btnCerrarImp313").addEventListener("click", () => {
  imp313 = null;
  document.getElementById("modalImport313").classList.remove("active");
  revisarDatos313();
  if (demoProhibido() && currentUser?.rol === "admin") pintarEstadoImport313();
});
document.getElementById("btnImp313Local").addEventListener("click", async () => {
  await imp313Cargar(await armarRespaldoLocal313(), "Datos de este teléfono (versión 3.13)");
});
document.getElementById("inputImp313").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  if (file.size > Import313.LIMITE_BYTES) { imp313Reiniciar(); imp313Mostrar("imp313Resumen", "El archivo es demasiado grande para importarlo desde el teléfono.", "respaldo-estado mal"); return; }
  const l = Import313.leerTexto(await file.text());
  if (!l.ok) { imp313Reiniciar(); imp313Mostrar("imp313Resumen", `<b>⚠️ ${esc(l.errores[0])}</b> No se subió nada.`, "respaldo-estado mal"); return; }
  await imp313Cargar(l.respaldo, `Archivo: ${file.name}`);
});

alHacerClicUnaVez(document.getElementById("btnConfirmarImp313"), async () => {
  if (!imp313) return;
  const { prep, respaldo } = imp313;
  const total = Object.values(prep.resumen.conteos).reduce((a, b) => a + b, 0);
  const ok = await showConfirm(`Se van a subir ${total} registros a la nube del taller, en una sola operación: o entra todo o no entra nada. Los datos de este teléfono y el archivo no se borran.`,
    { titulo: "Importar a la nube", textoOk: "Importar" });
  if (!ok) return;
  if (!isOnline()) { toast("Sin conexión: la importación necesita internet. No se tocó nada.", "off"); return; }
  // copia del origen ANTES de subir (el archivo elegido ya es su propia copia)
  // (verificarRespaldo() no sirve aquí: en modo nube compara contra la nube, no contra entimotors_os_demo)
  if (imp313.origen.startsWith("Datos de este teléfono")) {
    descargarArchivo(`entimotors-3.13-antes-de-importar-${respaldo.exportadoEn.slice(0, 10)}.json`, JSON.stringify(respaldo));
  }
  const marca = { lote: prep.lote, huella: prep.huella, idRespaldo: prep.cabecera.idRespaldo, esperado: prep.esperado, en: new Date().toISOString(), estado: "enviando" };
  guardarMarcaImport313(marca);
  document.getElementById("btnConfirmarImp313").style.display = "none";
  imp313Mostrar("imp313Resultado", "Subiendo… no cierres la app.", "respaldo-estado");
  const r = await Import313.importar({ rpc: rpcImport313, preparado: prep, enLinea: () => isOnline(),
    onPaso: (p) => imp313Mostrar("imp313Resultado", { destino: "Comprobando la nube…", iniciar: "Preparando…", aplicar: "Subiendo… no cierres la app.", verificar: "Verificando contra la nube…" }[p] || "…", "respaldo-estado") });
  if (!r.ok) {
    if (r.codigo !== "SIN_CONFIRMAR") guardarMarcaImport313({ ...marca, estado: "fallido" });
    imp313Mostrar("imp313Resultado", `<b>⚠️ No se importó.</b> ${esc(r.mensaje)}`, "respaldo-estado mal");
    if (r.reintentable || r.codigo === "SIN_RED") document.getElementById("btnConfirmarImp313").style.display = "";
    return;
  }
  guardarMarcaImport313({ ...marca, estado: "aplicado" });
  localStorage.setItem("enti_modo_datos", "blanco");
  try { await syncMotor?.pullTodo(); } catch (e) { /* se reintenta solo al volver la red */ }
  await imp313Verificar(leerMarcaImport313(), r.repetida ? "Estos datos ya estaban en la nube." : "¡Listo! Los datos de la 3.13 están en la nube.");
  renderOrdersList(); renderClientes(); renderInventario(); renderDashboard();
});

alHacerClicUnaVez(document.getElementById("btnFinalizarImp313"), async () => {
  const marca = leerMarcaImport313();
  if (!marca?.lote) return;
  const ok = await showConfirm("Darla por terminada cierra la importación: ya no se podrá deshacer ni volver a importar. Hazlo solo si revisaste que todo cuadra.",
    { titulo: "Terminar la importación", textoOk: "Terminar" });
  if (!ok) return;
  const r = await rpcImport313("import_confirmar_lote", { p_lote: marca.lote });
  if (!r.ok) { toast("No se pudo terminar: " + (r.mensaje || "sin conexión"), "off"); return; }
  guardarMarcaImport313({ ...marca, estado: "terminado" });
  document.getElementById("btnFinalizarImp313").style.display = "none";
  toast("Importación terminada. Los datos originales siguen guardados en este teléfono.");
  revisarDatos313();
});

/* ================= datos de prueba adicionales (inventario, clientes, citas) =================
   No hay botón visible en Ajustes a propósito — esto es solo para la cuenta
   "prueba" (ver TEAM), que abre únicamente Wilkin, no el cliente. Se ejecuta
   sola en continuarArranque() cada vez que se entra con esa cuenta. Es aditivo
   y revisa por nombre antes de crear, así que entrar varias veces no duplica
   nada. Solo agrega datos EN ESTE dispositivo — no hay sincronización entre
   dispositivos, así que en cada celular donde se use "prueba" se siembra sola
   la primera vez que se entra ahí. */
async function sembrarDatosPrueba() {
  if (demoProhibido()) { console.info("[ENTIMOTORS] sesión de nube: no se siembran datos de prueba"); return; }
  const catsExistentes = await DB.getAll("categorias_inv");
  async function idDeCategoria(nombre) {
    const encontrada = catsExistentes.find(c => c.nombre === nombre);
    if (encontrada) return encontrada.id;
    const id = await DB.save("categorias_inv", { nombre });
    catsExistentes.push({ nombre, id });
    return id;
  }
  const idFrenos = await idDeCategoria("Frenos");
  const idAceites = await idDeCategoria("Aceites y lubricantes");
  const idElectrico = await idDeCategoria("Eléctrico");
  const idLlantas = await idDeCategoria("Llantas");
  const idTransmision = await idDeCategoria("Transmisión");
  const idAccesorios = await idDeCategoria("Accesorios");

  const inventarioExistente = await DB.getAll("inventario");
  const nombresInventario = new Set(inventarioExistente.map(r => r.nombre));
  const nuevosRepuestos = [
    { nombre: "Pastillas de freno traseras", cantidad: 10, precio: 280, costoCompra: 170, stockMinimo: 3, categoriaId: idFrenos },
    { nombre: "Líquido de frenos DOT 4", cantidad: 12, precio: 140, costoCompra: 85, stockMinimo: 4, categoriaId: idFrenos },
    { nombre: "Bujía NGK", cantidad: 25, precio: 95, costoCompra: 55, stockMinimo: 8, categoriaId: idAceites },
    { nombre: "Filtro de aceite", cantidad: 20, precio: 90, costoCompra: 50, stockMinimo: 6, categoriaId: idAceites },
    { nombre: "Filtro de aire", cantidad: 15, precio: 150, costoCompra: 90, stockMinimo: 5, categoriaId: idAceites },
    { nombre: "Batería 12V 4Ah", cantidad: 6, precio: 850, costoCompra: 600, stockMinimo: 2, categoriaId: idElectrico },
    { nombre: "Foco delantero H4", cantidad: 14, precio: 120, costoCompra: 70, stockMinimo: 4, categoriaId: idElectrico },
    { nombre: "Bocina 12V", cantidad: 10, precio: 130, costoCompra: 75, stockMinimo: 3, categoriaId: idElectrico },
    { nombre: "Llanta trasera 90/90-18", cantidad: 8, precio: 1450, costoCompra: 1050, stockMinimo: 2, categoriaId: idLlantas },
    { nombre: "Llanta delantera 80/90-17", cantidad: 8, precio: 1200, costoCompra: 850, stockMinimo: 2, categoriaId: idLlantas },
    { nombre: "Cámara de aire rin 18", cantidad: 12, precio: 180, costoCompra: 100, stockMinimo: 4, categoriaId: idLlantas },
    { nombre: "Cadena 428H", cantidad: 9, precio: 650, costoCompra: 450, stockMinimo: 2, categoriaId: idTransmision },
    { nombre: "Kit piñón y catalina", cantidad: 7, precio: 950, costoCompra: 680, stockMinimo: 2, categoriaId: idTransmision },
    { nombre: "Cable de embrague", cantidad: 15, precio: 180, costoCompra: 100, stockMinimo: 5, categoriaId: idTransmision },
    { nombre: "Cable de acelerador", cantidad: 15, precio: 160, costoCompra: 90, stockMinimo: 5, categoriaId: idTransmision },
    { nombre: "Espejo retrovisor (par)", cantidad: 10, precio: 240, costoCompra: 140, stockMinimo: 3, categoriaId: idAccesorios },
    { nombre: "Manigueta de freno", cantidad: 12, precio: 190, costoCompra: 110, stockMinimo: 4, categoriaId: idAccesorios },
  ];
  let repuestosAgregados = 0;
  for (const r of nuevosRepuestos) {
    if (nombresInventario.has(r.nombre)) continue;
    await DB.save("inventario", { ...r, modelo: "Universal", precioVenta: r.precio, codigoBarras: "", publicarEnWeb: false, foto: null });
    repuestosAgregados++;
  }

  const clientesExistentes = await DB.getAll("clientes");
  const nombresClientes = new Set(clientesExistentes.map(c => c.nombre));
  const nuevosClientes = [
    { cliente: { nombre: "Ana Gómez", telefono: "9911-2233" }, moto: { marca: "Bajaj", modelo: "Pulsar 180", cilindraje: "180cc", placa: "HAM-2210", km: 8200 } },
    { cliente: { nombre: "Roberto Cruz", telefono: "9822-4455" }, moto: { marca: "Suzuki", modelo: "AX100", cilindraje: "100cc", placa: "PAG-1187", km: 15300 } },
    { cliente: { nombre: "Fernanda López", telefono: "9733-6677" }, moto: { marca: "Honda", modelo: "XR150L", cilindraje: "150cc", placa: "HAX-9042", km: 4100 } },
  ];
  let clientesAgregados = 0;
  for (const item of nuevosClientes) {
    if (nombresClientes.has(item.cliente.nombre)) continue;
    const clienteId = await DB.save("clientes", item.cliente);
    await DB.save("motos", { clienteId, ...item.moto, foto: null, mantenimiento: null });
    clientesAgregados++;
  }

  const citasExistentes = await DB.getAll("citas");
  let citasAgregadas = 0;
  if (!citasExistentes.some(c => c.motivo === "Revisión general (prueba)")) {
    const en3dias = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const en5dias = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
    await DB.save("citas", { clienteId: null, nombreTmp: "Ana Gómez", telefonoTmp: "9911-2233", fecha: en3dias, hora: "09:00", motivo: "Revisión general (prueba)", mecanico: "Wilkin", origen: "interna", recordatorioEnviado: false, creadoEn: Date.now() });
    await DB.save("citas", { clienteId: null, nombreTmp: "Roberto Cruz", telefonoTmp: "9822-4455", fecha: en5dias, hora: "10:30", motivo: "Cambio de aceite (prueba)", mecanico: "Mecánico 1", origen: "interna", recordatorioEnviado: false, creadoEn: Date.now() });
    citasAgregadas = 2;
  }

  // continuarArranque() ya renderiza todas las vistas justo después de llamar
  // esto, así que aquí no hace falta re-renderizar nada — solo dejar los datos
  // guardados antes de que ese primer render ocurra.
  if (repuestosAgregados || clientesAgregados || citasAgregadas) {
    markDirty();
    toast(`Datos de prueba listos: ${repuestosAgregados} repuestos, ${clientesAgregados} clientes y ${citasAgregadas} citas`);
  }
}

/* ================= conexión: real + simulada ================= */
document.getElementById("offlineToggle").addEventListener("click", () => {
  forcedOffline = !forcedOffline;
  document.getElementById("offlineToggle").textContent = forcedOffline ? "Volver a estar en línea" : "Simular sin conexión";
  renderSyncChip();
  toast(forcedOffline ? "Modo sin conexión activado" : "Conexión restaurada — procesando cambios locales…");
  if (!forcedOffline && pending > 0) setTimeout(() => { pending = 0; renderSyncChip(); toast("Cambios guardados localmente"); }, 1200);
});
window.addEventListener("online", renderSyncChip);
window.addEventListener("offline", renderSyncChip);

/* ================= datos de ejemplo (solo la primera vez) ================= */
async function seedIfEmpty() {
  if (demoProhibido()) { console.info("[ENTIMOTORS] sesión de nube: no se siembran datos de ejemplo"); return; }
  const clientes = await DB.getAll("clientes");
  if (clientes.length) return;
  const c1 = await DB.save("clientes", { nombre: "Carlos Reyes", telefono: "9704-1122" });
  const prontoMant = new Date(); prontoMant.setDate(prontoMant.getDate() + 3);
  await DB.save("motos", {
    clienteId: c1, marca: "Honda", modelo: "CB190R", cilindraje: "190cc", placa: "HAX-4471", km: 8200, foto: null,
    mantenimiento: { fecha: prontoMant.toISOString().slice(0, 10), tipo: "Cambio de aceite", recordatorioEnviado: false },
  });
  const c2 = await DB.save("clientes", { nombre: "Marlon Zúniga", telefono: "9988-3344" });
  await DB.save("motos", { clienteId: c2, marca: "Suzuki", modelo: "GN125", cilindraje: "125cc", placa: "PAO-0912", km: 21500, foto: null, mantenimiento: null });

  const catRepuestos = await DB.save("categorias_inv", { nombre: "Repuestos" });
  const catAceites = await DB.save("categorias_inv", { nombre: "Aceites y lubricantes" });
  const catFrenos = await DB.save("categorias_inv", { nombre: "Frenos" });
  await DB.save("categorias_inv", { nombre: "Accesorios" });

  await DB.save("inventario", { nombre: "Kit de arrastre", modelo: "CB190R", cantidad: 4, precio: 1450, precioVenta: 1450, costoCompra: 950, stockMinimo: 2, codigoBarras: "750100000012", categoriaId: catRepuestos, publicarEnWeb: true });
  await DB.save("inventario", { nombre: "Aceite 20W-50 (litro)", modelo: "Todos", cantidad: 30, precio: 180, precioVenta: 180, costoCompra: 110, stockMinimo: 8, codigoBarras: "750100000029", categoriaId: catAceites, publicarEnWeb: true });
  await DB.save("inventario", { nombre: "Pastillas de freno delanteras", modelo: "GN125", cantidad: 6, precio: 320, precioVenta: 320, costoCompra: 190, stockMinimo: 3, codigoBarras: "750100000036", categoriaId: catFrenos, publicarEnWeb: false });

  const motos = await DB.getAll("motos");
  await DB.save("ordenes", {
    clienteId: c1, motoId: motos.find(m => m.clienteId === c1).id, estado: "presupuesto",
    falla: "Ruido metálico en la cadena y cuesta que agarre marcha.",
    items: [{ nombre: "Kit de arrastre", cantidad: 1, precio: 1450 }, { nombre: "Mano de obra", cantidad: 1, precio: 350 }],
    fotos: [], aprobacion: null, diagnostico: { notas: "Kit de arrastre desgastado, cambio recomendado.", horas: 2 },
    reparacionNotas: "", calidadChecklist: null, mecanico: "Wilkin", creadoEn: Date.now(),
  });
  await DB.save("ordenes", {
    clienteId: c2, motoId: motos.find(m => m.clienteId === c2).id, estado: "recibido",
    falla: "Frenos chillan al frenar.",
    items: [], fotos: [], aprobacion: null, diagnostico: null, reparacionNotas: "", calidadChecklist: null,
    mecanico: "Mecánico 1", creadoEn: Date.now(),
  });

  const c3 = await DB.save("clientes", { nombre: "Deysi Martínez", telefono: "9811-5566" });
  await DB.save("motos", { clienteId: c3, marca: "Yamaha", modelo: "FZ150", cilindraje: "150cc", placa: "MDC-2201", km: 5400, foto: null, mantenimiento: null });
  const motoC3 = await DB.get("motos", (await DB.getAll("motos")).find(m => m.clienteId === c3).id);
  await DB.save("ordenes", {
    clienteId: c3, motoId: motoC3.id, estado: "entregado",
    falla: "Mantenimiento de rutina.",
    items: [{ nombre: "Aceite 20W-50 (litro)", cantidad: 1, precio: 180 }, { nombre: "Mano de obra", cantidad: 1, precio: 150 }],
    fotos: [], aprobacion: { via: "local", en: Date.now() }, diagnostico: { notas: "Todo en orden.", horas: 1 },
    reparacionNotas: "Cambio de aceite realizado.", calidadChecklist: { pruebaManejo: true, fugas: true, torque: true, limpieza: true },
    mecanico: "Wilkin", creadoEn: Date.now(), entregadoEn: Date.now(),
  });

  const pasado = new Date(); pasado.setDate(pasado.getDate() + 1);
  await DB.save("citas", { clienteId: c2, nombreTmp: "", telefonoTmp: "", fecha: pasado.toISOString().slice(0, 10), hora: "10:00", motivo: "Revisión de frenos", mecanico: "Wilkin", origen: "interna", recordatorioEnviado: false, creadoEn: Date.now() });

  // Ejemplo de cómo se vería una cita agendada por un visitante desde la página
  // pública — hoy no existe ese formulario en entimotors.com, esto es solo para
  // mostrar la etiqueta "Desde la web". Conectarlo de verdad requiere un
  // formulario público + una tabla compartida en el backend, no solo este demo.
  const enTresDias = new Date(); enTresDias.setDate(enTresDias.getDate() + 3);
  await DB.save("citas", { clienteId: null, nombreTmp: "Héctor Padilla", telefonoTmp: "9600-7788", fecha: enTresDias.toISOString().slice(0, 10), hora: "14:30", motivo: "Cotización de kit de arrastre", mecanico: "Wilkin", origen: "web", recordatorioEnviado: false, creadoEn: Date.now() });

  // Movimientos de caja y una venta de mostrador de ejemplo, para que el
  // dashboard y Finanzas no arranquen en cero — así se ve cómo se llenan los
  // gráficos apenas hay actividad real.
  const inv = await DB.getAll("inventario");
  const aceite = inv.find(r => r.nombre.startsWith("Aceite"));
  const haceDos = new Date(); haceDos.setDate(haceDos.getDate() - 2);
  // SYNC-7B: nunca se inventa dinero en la nube (solo se registra por RPC real)
  if (!modoNubeActivo("caja_movimientos")) {
  await DB.save("caja_movimientos", { tipo: "ingreso", categoria: "Servicio taller", monto: 330, metodoPago: "efectivo", descripcion: "Orden de taller #entregada", fechaISO: haceDos.toISOString(), creadoEn: haceDos.getTime() });
  await DB.save("caja_movimientos", { tipo: "egreso", categoria: "Compra de repuestos", monto: 900, metodoPago: "efectivo", descripcion: "Reposición de aceite y pastillas", fechaISO: haceDos.toISOString(), creadoEn: haceDos.getTime() });
  if (aceite) {
    const ventaDemo = { items: [{ inventarioId: aceite.id, nombre: aceite.nombre, cantidad: 2, precio: aceite.precio, costoUnitario: aceite.costoCompra || 0, costoEstimado: false }], clienteId: null, metodoPago: "efectivo", total: aceite.precio * 2, efectivoRecibido: aceite.precio * 2, cambio: 0, fechaISO: new Date().toISOString(), creadoEn: Date.now(), mecanico: "Wilkin" };
    const ventaId = await DB.save("ventas_rapidas", ventaDemo);
    await DB.save("caja_movimientos", { tipo: "ingreso", categoria: "Venta mostrador", monto: ventaDemo.total, metodoPago: "efectivo", descripcion: `Venta rápida #${ventaId}`, ventaId, fechaISO: ventaDemo.fechaISO, creadoEn: Date.now() });
  }
  }

  await DB.save("web_cms", { key: "landing_hero", titulo: "Tu moto en las mejores manos", subtitulo: "Repuestos, mantenimiento y reparación de motocicletas en Honduras" });
  await DB.save("web_cms", { key: "promociones", items: ["10% de descuento en cambio de aceite este mes"] });
  await DB.save("web_cms", { key: "servicios_catalogo", items: ["Diagnóstico general", "Cambio de aceite", "Frenos", "Kit de arrastre"] });
}

/* ================= arranque de la app (tras pasar los dos gates) ================= */
async function startApp(session) {
  /* Fail closed antes de abrir NADA. Aquí llegan también las sesiones que ya
     estaban guardadas en el dispositivo, así que el portero se repite: no basta
     con haberlo comprobado al iniciar sesión.
     Un mecánico que llega sin perfilId es una identidad que no se pudo
     resolver, y sin identidad no hay forma de saber qué trabajo es suyo. No hay
     respaldo por nombre a propósito: adivinar por nombre es justo lo que esta
     fase vino a quitar. */
  const admitida = sesionAdmitida(session);
  if (!admitida.ok) { await denegarSesion(admitida.motivo); return; }

  currentUser = session;
  document.getElementById("loggedUserName").textContent = session.nombre;
  document.getElementById("loggedUserRole").textContent =
    (NOMBRE_ROL[session.rol] || session.rol || "") + (session.origen === "supabase" ? "" : " · local");

  // Cada identidad, su base. Se decide ANTES de la primera lectura: abrir la
  // del taller "un momento" y cambiar después ya habría expuesto los datos.
  const baseDeEstaSesion = nombreBaseParaSesion(session);
  if (!baseDeEstaSesion) { await denegarSesion("No se pudo preparar tu espacio de trabajo."); return; }
  try { db = await openDb(baseDeEstaSesion); }
  catch (e) { mostrarFalloAlmacen({ tipo: window.SyncDB?.clasificarFallo ? SyncDB.clasificarFallo(e) : "no-disponible", error: { nombre: e?.name || "Error", mensaje: String(e?.message || "").slice(0, 200) } }); return; }

  // Antes de la primera lectura: si esta sesión tiene nube, clientes/motos/
  // citas/categorias_inv/cotizaciones ya vienen de allá (bootstrap SYNC-5 §10).
  if ((await prepararModoNube(session)) === "bloqueado") { mostrarFalloAlmacen(falloAlmacen); return; }

  const clientesExistentes = await DB.getAll("clientes");
  const modo = localStorage.getItem("enti_modo_datos");
  if (!clientesExistentes.length && !modo) {
    // base vacía y todavía no se eligió cómo arrancar: preguntamos antes de mostrar nada del sistema
    prepararGateModo();
    document.getElementById("gateModo").classList.add("active");
    return;
  }

  document.getElementById("shell").classList.add("active");
  await continuarArranque(modo);
}

/* SYNC-10 · B2 — DEMO DATA MUST NEVER BE WRITTEN TO PRODUCTION CLOUD.
   Con sesión de nube NUNCA se siembran datos de ejemplo: ni en la nube (es la base real del taller, esté vacía o no —
   el día del cambio lo está y sigue siendo producción) ni en entimotors_os_demo (después se importaría como si fuera
   trabajo real). Se decide por la SESIÓN, no por si el motor arrancó ni por lo que haya en la nube: fail closed. El
   modo demo sigue igual que siempre en una sesión local (sin nube). */
function demoProhibido() { return currentUser?.origen === "supabase"; }
/* 3.15 (Bloque 6): herramientas de DESARROLLO (datos de ejemplo, «Simular sin conexión», acceso local de TEAM) solo existen si está
   config-local.js, que nunca se publica (sw.js no lo cachea y los builds lo quitan). En el producto publicado esto es siempre false.
   Ojo: no tiene nada que ver con el funcionamiento SIN INTERNET real (Bloque 3), que sigue igual. */
function modoDesarrollo() { return !!(window.ENTIMOTORS_LOCAL && window.ENTIMOTORS_LOCAL.teamPasswords); }
/* panel-tecnico.html es una herramienta INTERNA: vive en el código fuente pero NO se publica (ni en GitHub Pages ni en Mi Trabajo). En el
   producto, enlazarla era un enlace roto: solo se enlaza en desarrollo. */
function mensajeCuentaTecnica() {
  return modoDesarrollo() ? 'Cuenta técnica: no abre el taller. Usa el <a href="panel-tecnico.html" style="text-decoration:underline;">panel técnico</a>.'
    : "Cuenta técnica: no abre el taller. El panel técnico se usa desde el entorno de soporte.";
}
/* Lo visible que distingue producto de desarrollo: la etiqueta de la barra superior y el simulador de «sin conexión». */
function aplicarModoProducto() {
  const dev = modoDesarrollo();
  const tag = document.getElementById("topbarTag");
  if (tag) tag.textContent = dev ? "OS · desarrollo local" : "OS";
  const sim = document.getElementById("offlineToggle");
  if (sim) {   // el texto ni siquiera se publica: solo existe en desarrollo
    sim.style.display = dev ? "" : "none";
    if (dev && !sim.textContent) { sim.textContent = "Simular sin conexión"; sim.title = "Simular pérdida de señal para probar el modo sin internet"; }
  }
}
function prepararGateModo() {
  const nube = demoProhibido();
  document.getElementById("btnModoDemo").style.display = nube ? "none" : "";
  document.getElementById("gateModoNubeAviso").style.display = nube ? "" : "none";
  document.getElementById("btnModoImportar").style.display = nube && currentUser?.rol === "admin" ? "" : "none";
  // 3.15 (Bloque 6): si el servidor dice que el negocio YA se migró y este dispositivo no trae nada pendiente de la 3.13,
  // traer datos de la versión anterior deja de ser el flujo normal de un dispositivo nuevo
  if (nube && currentUser?.rol === "admin") estadoLegado313().then((est) => {
    if (est.fuente === "servidor" && est.migrado && !est.pendientes.length) document.getElementById("btnModoImportar").style.display = "none";
  }).catch(() => { /* sin respuesta: queda como estaba */ });
  // dev: «Ver un ejemplo» solo existe con config-local.js (desarrollo); en el producto publicado nunca se ofrece
  if (!modoDesarrollo()) document.getElementById("btnModoDemo").style.display = "none";
}

async function elegirModoDatos(modo) {
  if (modo === "demo" && demoProhibido()) modo = "blanco";
  localStorage.setItem("enti_modo_datos", modo);
  document.getElementById("gateModo").classList.remove("active");
  document.getElementById("shell").classList.add("active");
  await continuarArranque(modo);
}
document.getElementById("btnModoDemo").addEventListener("click", () => elegirModoDatos("demo"));
document.getElementById("btnModoBlanco").addEventListener("click", () => elegirModoDatos("blanco"));
document.getElementById("btnModoImportar").addEventListener("click", async () => { await elegirModoDatos("blanco"); abrirImport313(); });

async function continuarArranque(modo) {
  if (modo === "demo") await seedIfEmpty();
  /* La cuenta "prueba" siembra datos de ejemplo, y hasta ahora lo hacía en
     CUALQUIER base — incluida la real del taller. Como la contraseña está en el
     código, bastaba con que alguien entrara con esa cuenta en el celular del
     cliente para mezclarle clientes y repuestos inventados con los de verdad,
     sin ninguna advertencia.
     Ahora solo siembra si el dispositivo está prácticamente vacío. Donde ya hay
     trabajo real, la cuenta de prueba entra y no toca nada. */
  if (currentUser?.user === "prueba") {
    const reales = await Promise.all(["clientes", "ordenes", "ventas_rapidas", "creditos"].map(st => DB.getAll(st)));
    const totalReal = reales.reduce((a, filas) => a + filas.length, 0);
    if (totalReal === 0) await sembrarDatosPrueba();
    else console.info("[ENTIMOTORS] cuenta de prueba: ya hay datos reales, no se siembra nada");
  }
  aplicarModoProducto();
  aplicarPermisosPorRol();
  /* Un mecánico solo necesita su pantalla. Pintar de paso el POS, las finanzas
     y el CMS no solo sobra: cada uno de esos render hace DB.getAll de tablas
     enteras, y aquí lo que queremos es justo lo contrario. */
  if (esMecanicoCuenta()) {
    showView("mi-trabajo");
    await renderMiTrabajo();
    renderSyncChip();
    document.getElementById("fabHome").classList.add("fab-hidden");
    wireServiceWorkerUpdates();
    return;
  }
  /* 3.15 (Bloque 7): la pantalla que se ve al abrir (Dashboard) se pinta PRIMERO y se deja dibujar; después, en el mismo orden de
     siempre, las demás (sus contadores del menú, avisos y formularios quedan listos igual que antes). Antes el Dashboard era el último:
     con volumen, la persona miraba un tablero vacío mientras se pintaban Finanzas, TPV, Ajustes… que no estaba viendo. */
  await renderDashboard();
  await renderNotificaciones();
  renderSyncChip();
  // dejar dibujar: rAF no corre con la pestaña oculta (PWA abierta en segundo plano), así que nunca se espera más de 100 ms
  await new Promise((r) => { let hecho = false; const listo = () => { if (!hecho) { hecho = true; r(); } }; requestAnimationFrame(() => setTimeout(listo, 0)); setTimeout(listo, 100); });
  await renderOrdersList();
  await renderClientes();
  await renderInventario();
  await renderCitasList();
  await renderCotizaciones();
  await renderPOS();
  await renderFinanzas();
  await renderAjustes();
  document.getElementById("fabHome").classList.add("fab-hidden"); // arranca siempre en la página principal
  revisarDatos313();   // SYNC-10: datos de la 3.13 en este teléfono que aún no están en la nube → a la vista

  wireServiceWorkerUpdates();
}

/* ================= actualización del Service Worker ================= */
function wireServiceWorkerUpdates() {
  if (!("serviceWorker" in navigator)) return;

  /* ANTES la app se recargaba sola en cuanto el Service Worker nuevo tomaba
     control. Eso está bien mientras se está desarrollando, pero es inaceptable
     en el taller del cliente: toda su información vive únicamente en este
     dispositivo, y una actualización silenciosa lo mueve de versión sin que
     tenga copia de nada y —peor— pudiendo perder lo que estuviera escribiendo.

     Ahora la recarga solo ocurre cuando la persona la pide desde el aviso de
     versión nueva, y después de haberle ofrecido la copia de seguridad. */
  let recargaAutorizada = false;
  window.autorizarRecargaPorActualizacion = () => { recargaAutorizada = true; };
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!recargaAutorizada) return; // actualización silenciosa: bloqueada a propósito
    location.reload();
  });

  // updateViaCache:"none" evita que el propio navegador (no el Service Worker)
  // conteste con una copia guardada de sw.js cuando el navegador va a revisar
  // si cambió — sin esto, algunos navegadores pueden tardar en darse cuenta
  // de que hay una versión nueva aunque forcemos reg.update() más abajo.
  navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).then((reg) => {
    reg.addEventListener("updatefound", () => {
      const nuevo = reg.installing;
      if (!nuevo) return;
      nuevo.addEventListener("statechange", () => {
        // "installed" + ya había un controller = hay una versión nueva esperando,
        // no es la primera instalación del Service Worker.
        if (nuevo.state === "installed" && navigator.serviceWorker.controller) {
          abrirAvisoVersionNueva();
        }
      });
    });

    // Por spec, el navegador solo revisa si sw.js cambió una vez cada 24h por su
    // cuenta — con la app cambiando varias veces al día eso deja a la gente
    // atascada en una versión vieja aunque el auto-reload de arriba esté bien.
    // Forzamos la revisión nosotros: al abrir la app y cada vez que vuelve a
    // primer plano (típico en celular: la app queda abierta de fondo días).
    reg.update();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") reg.update();
    });
  }).catch(() => {});
}

/* ================= AVISO DE VERSIÓN NUEVA =================
   Pasar de la versión que el cliente usa hoy a una nueva es un momento de
   riesgo: sus datos están solo aquí. Por eso la actualización nunca es
   automática — se avisa, se le ofrece la copia primero, y él decide.

   "Ahora no" es una respuesta válida y se respeta: no se vuelve a preguntar en
   esta sesión, y la versión vieja sigue funcionando con normalidad. Solo lo
   reabre la propia persona, con «Buscar actualización ahora» (`forzar`). */
let avisoVersionMostrado = false;

function abrirAvisoVersionNueva({ forzar = false } = {}) {
  if (document.getElementById("modalVersionNueva")?.classList.contains("active")) return; // ya está abierto: no se duplica
  if (avisoVersionMostrado && !forzar) return;
  if (document.getElementById("modalRestaurar")?.classList.contains("active")) return; // no interrumpir una restauración
  avisoVersionMostrado = true;

  prepararTarjetaRespaldo();   // 3.15 (Bloque 5): el aviso de copia dice la verdad según el modo
  document.getElementById("versionNuevaDetalle").textContent =
    `Hay una versión nueva de ENTIMOTORS OS lista para instalarse en este dispositivo. La que tienes ahora seguirá funcionando hasta que decidas actualizar.`;
  const estado = document.getElementById("versionNuevaEstado");
  estado.style.display = "none";
  estado.className = "respaldo-estado";
  document.getElementById("modalVersionNueva").classList.add("active");
}

function cerrarAvisoVersion() {
  document.getElementById("modalVersionNueva").classList.remove("active");
}

document.getElementById("btnActualizarDespues").addEventListener("click", () => {
  cerrarAvisoVersion();
  toast("De acuerdo — puedes actualizar cuando quieras desde Ajustes");
});

document.getElementById("btnSoloCopia").addEventListener("click", async () => {
  toast("Preparando y verificando la copia…");
  const r = await generarRespaldoVerificado("versionNuevaEstado");
  if (!r) return;
  descargarArchivo(nombreArchivoRespaldo(r.respaldo), r.verif.texto);
  toast(`Copia verificada · ${r.respaldo.totalRegistros} registros`);
});

alHacerClicUnaVez(document.getElementById("btnCopiaYActualizar"), async () => {
  toast("Preparando y verificando la copia…");
  const r = await generarRespaldoVerificado("versionNuevaEstado");
  // si la copia no se pudo verificar NO se actualiza: actualizar sin respaldo
  // bueno es exactamente el escenario que hay que evitar
  if (!r) { toast("No se actualizará hasta tener una copia verificada", "off"); return; }
  descargarArchivo(nombreArchivoRespaldo(r.respaldo), r.verif.texto);
  registrarAuditoria("actualizar-version", "sistema", null, `desde ${VERSION_APP} · copia ${r.respaldo.idRespaldo}`);

  toast("Copia guardada. Actualizando…");
  window.autorizarRecargaPorActualizacion?.();
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg?.waiting) reg.waiting.postMessage({ tipo: "activar-ya" });
  } catch (e) {}
  // si el Service Worker no cambia de control en unos segundos, se recarga igual
  setTimeout(() => location.reload(), 2500);
});

/* ================= boot: gate de instalación -> gate de login -> app ================= */
function global_RecuperarClave() { return typeof RecuperarClave !== "undefined" && !!RecuperarClave; }

(function boot() {
  /* Primero de todo: ¿venimos de un enlace de Supabase? Quien lo abre es
     alguien recién dado de alta, que todavía NO tiene la app instalada — si
     esto fuera después, chocaría contra la pantalla de instalar y no habría
     forma de poner la contraseña. Ver recovery.js. */
  if (global_RecuperarClave() && RecuperarClave.hayEnlace()) {
    if (RecuperarClave.iniciar()) return;
  }

  if (!isStandalone() && !devBypassed()) {
    wireInstallGate();
    return; // se queda mostrando #gateInstall (ya viene "active" en el HTML)
  }
  document.getElementById("gateInstall").classList.remove("active");

  arrancarConSesion();
})();

/* Al abrir la app: si había sesión de Supabase se confirma contra el servidor,
   porque el rol puede haber cambiado desde el último inicio. Si no hay red, se
   sigue con lo que había guardado — el taller no se queda fuera por falta de
   señal. */
async function arrancarConSesion() {
  const guardada = readSession();

  if (window.Auth && Auth.disponible()) {
    const r = await Auth.restaurarSesion();
    if (r.ok) {
      // el perfil manda sobre lo que hubiera guardado: nombre y rol al día
      const correo = (Auth.usuarioActual() || {}).correo || (guardada && guardada.user) || "";
      const sesion = sesionDesdePerfil(r.datos, correo);
      if (sesion.rol === "desarrollador") {
        wireLoginGate();
        document.getElementById("gateLogin").classList.add("active");
        document.getElementById("loginError").innerHTML = mensajeCuentaTecnica();
        await Auth.cerrarSesion();
        localStorage.removeItem("enti_session");
        return;
      }
      localStorage.setItem("enti_session", JSON.stringify(sesion));
      startApp(sesion);
      return;
    }
    // la sesión del servidor ya no vale: si la guardada venía de ahí, se descarta
    if (guardada && guardada.origen === "supabase" &&
        ["cuenta-desactivada", "sin-perfil", "sin-permiso", "sesion-revocada"].includes(r.motivo)) {
      localStorage.removeItem("enti_session");
      wireLoginGate();
      document.getElementById("gateLogin").classList.add("active");
      document.getElementById("loginError").textContent =
        r.motivo === "cuenta-desactivada" ? "Esta cuenta está dada de baja."
        : r.motivo === "sesion-revocada"  ? "Tu sesión terminó. Vuelve a entrar."
                                          : "Esta cuenta ya no tiene perfil válido.";
      return;
    }
  }

  if (!guardada) {
    wireLoginGate();
    document.getElementById("gateLogin").classList.add("active");
    return;
  }
  startApp(guardada);
}

/* Si el servidor deja caer la sesión mientras se trabaja (token caducado que no
   se pudo renovar), se vuelve al login. No se toca ni un dato local. */
if (window.Auth) {
  Auth.alCambiar((evento) => {
    if (evento !== "SIGNED_OUT") return;
    // 3.15 (Checkpoint 8A): Auth confirmó la desactivación (user_banned) → el cierre del Bloque 4, con su mensaje
    if (Auth.motivoSalida?.() === "cuenta-desactivada" && typeof cerrarPorCuentaEliminada === "function" && document.getElementById("shell")?.classList.contains("active")) {
      cerrarPorCuentaEliminada(); return;
    }
    const g = readSession();
    if (g && g.origen === "supabase" && document.getElementById("shell")?.classList.contains("active")) {
      localStorage.removeItem("enti_session");
      toast("Tu sesión ha caducado. Vuelve a entrar.", "off");
      setTimeout(() => location.reload(), 2500);
    }
  });
}
