/* ============================================================================
 * ENTIMOTORS OS · sync-db.js  (3.14.0 · SYNC-4)
 * ----------------------------------------------------------------------------
 * Base local de la sincronización: IndexedDB `entimotors_sync` (v2 desde 3.17.0). Es una base
 * NUEVA e independiente: `entimotors_os_demo` (v6) NO se toca, ni se sube a v7,
 * para que un rollback a 3.13.0 pueda abrirla igual que siempre.
 *
 * QUÉ HAY DENTRO
 *   · una tabla local por entidad (mismos nombres y forma que la app de siempre:
 *     id entero + campos), más `uid` (UUID de la nube) y sellos internos (_rev, _base, _pend);
 *   · mapa      uid ↔ id local (sobrevive a los borrados para resolver referencias);
 *   · outbox    cola de operaciones pendientes, en orden y con estado;
 *   · cursores  hasta dónde se descargó cada entidad, por (updated_at, id);
 *   · conflictos, blobs (fotos pendientes, aparte de la cola) y meta (device_id…).
 *
 * El PIN administrativo y las autorizaciones NO se guardan aquí, jamás.
 * ==========================================================================*/
(function (global) {
  "use strict";

  var NOMBRE = "entimotors_sync";
  /* v2 (3.17.0 · Parte B): almacén `trabajos_rapidos`. Una base v1 existente se actualiza SOLO añadiendo lo que le falta (no borra nada).
     Costo conocido: una 3.16 o anterior (VERSION = 1) ya no puede abrir una base v2 → «base más nueva» (fail closed). */
  var VERSION = 2;
  // Mismos nombres que la base de siempre (app.js). web_cms usa `key` como llave.
  var ENTIDADES = ["clientes", "motos", "citas", "ordenes", "inventario", "cotizaciones", "categorias_inv",
    "ventas_rapidas", "caja_movimientos", "creditos", "web_cms", "auditoria", "trabajos_rapidos"];
  var OTRAS = ["meta", "mapa", "outbox", "cursores", "conflictos", "blobs"];
  /* SYNC-8: la identidad del DISPOSITIVO vive en su propia base, aparte de las cachés. Así es UNA por dispositivo
     (perfil de navegador), la misma para el Taller y para cada caché de mecánico (entimotors_sync_mec_*), no cambia al
     recargar ni al cambiar de usuario, y no forma parte de ningún respaldo (el respaldo es de la base de siempre): ni se
     restaura de un archivo ni se copia a otro equipo (SYNC-9). Otro perfil de navegador = otro almacenamiento = otro id. */
  var NOMBRE_DISPOSITIVO = "entimotors_dispositivo";
  /* Los mensajes admin → mecánico (3.15, Bloque 3) viven en el almacén `auditoria`, que existe desde v1 y la caché de sync nunca usó
     (la bitácora local va en la base de siempre). Siguen ahí porque sus datos ya están en ese almacén: moverlos no aporta nada. La base
     subió a v2 en 3.17.0 solo para agregar `trabajos_rapidos`. */
  var ALMACEN_MENSAJES = "auditoria";
  var ESPERA_BLOQUEO_MS = 4000;

  function nombreParaSesion(sesion) {
    if (sesion && sesion.rol === "mecanico" && sesion.perfilId) return NOMBRE + "_mec_" + sesion.perfilId;
    return NOMBRE;
  }

  function uuid() {
    var c = global.crypto;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
    var b = new Uint8Array(16); c.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return ("0" + x.toString(16)).slice(-2); }).join("");
    return h.slice(0, 8) + "-" + h.slice(8, 12) + "-" + h.slice(12, 16) + "-" + h.slice(16, 20) + "-" + h.slice(20);
  }

  function promesa(req) {
    return new Promise(function (ok, mal) {
      req.onsuccess = function () { ok(req.result); };
      req.onerror = function () { mal(req.error || new Error("IndexedDB")); };
    });
  }
  function fin(t) {
    return new Promise(function (ok, mal) {
      t.oncomplete = function () { ok(); };
      t.onerror = function () { mal(t.error || new Error("IndexedDB")); };
      t.onabort = function () { mal(t.error || new Error("transacción cancelada")); };
    });
  }

  /** device_id del dispositivo. `sugerido`: el que esta caché ya tenía (antes de SYNC-8 cada caché guardaba el suyo):
      si el dispositivo aún no tiene uno, se ADOPTA ese, para no cambiarle la identidad a un Taller ya en uso. */
  function idDispositivo(idbf, sugerido) {
    return new Promise(function (ok, mal) {
      var req = idbf.open(NOMBRE_DISPOSITIVO, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore("meta", { keyPath: "k" }); };
      req.onerror = function () { mal(req.error || new Error("no se pudo abrir " + NOMBRE_DISPOSITIVO)); };
      req.onsuccess = function () {
        var d = req.result, t = d.transaction(["meta"], "readwrite"), st = t.objectStore("meta"), id = null;
        var g = st.get("device_id");
        g.onsuccess = function () {
          if (g.result && g.result.v) { id = g.result.v; return; }
          id = sugerido || uuid();
          st.put({ k: "device_id", v: id });
        };
        t.oncomplete = function () { d.close(); ok(id); };
        t.onerror = t.onabort = function () { d.close(); mal(t.error || new Error("device_id")); };
      };
    });
  }

  function abrir(o) {
    o = o || {};
    var idbf = o.indexedDB || global.indexedDB;
    var nombre = o.nombre || NOMBRE;
    return new Promise(function (ok, mal) {
      var req = idbf.open(nombre, VERSION);
      req.onupgradeneeded = function () {
        var d = req.result;
        var tiene = function (n) { return !!(d.objectStoreNames && typeof d.objectStoreNames.contains === "function" && d.objectStoreNames.contains(n)); };
        ENTIDADES.forEach(function (e) {
          if (tiene(e)) return;   // upgrade v1 → v2: solo se agrega lo que falta
          var s = e === "web_cms" ? d.createObjectStore(e, { keyPath: "key" }) : d.createObjectStore(e, { keyPath: "id", autoIncrement: true });
          if (e !== "web_cms") s.createIndex("by_uid", "uid", { unique: true });
        });
        // almacenes internos: cada uno por su cuenta (aditivo: un upgrade solo crea lo que falta, nunca toca lo que ya existe)
        if (!tiene("meta")) d.createObjectStore("meta", { keyPath: "k" });
        if (!tiene("mapa")) d.createObjectStore("mapa", { keyPath: "uid" }).createIndex("by_local", ["entidad", "local_id"], { unique: true });
        if (!tiene("outbox")) {
          var q = d.createObjectStore("outbox", { keyPath: "seq", autoIncrement: true });
          q.createIndex("by_estado", "estado");
          q.createIndex("by_registro", ["entidad", "uid"]);
        }
        if (!tiene("cursores")) d.createObjectStore("cursores", { keyPath: "entidad" });
        if (!tiene("conflictos")) d.createObjectStore("conflictos", { keyPath: "id", autoIncrement: true });
        if (!tiene("blobs")) d.createObjectStore("blobs", { keyPath: "id", autoIncrement: true }).createIndex("by_registro", ["entidad", "uid"]);
      };
      // otra pestaña retiene la base (no ocurre con v1, salvo una versión futura abierta en otra pestaña): no se espera para
      // siempre — se reporta «Bloqueada» y quien llama decide reintentar (abrirSeguro)
      var tBloqueo = null, terminado = false;
      req.onblocked = function () {
        if (tBloqueo) return;
        tBloqueo = setTimeout(function () { if (terminado) return; terminado = true; var e = new Error("La base local está ocupada por otra pestaña"); e.name = "Bloqueada"; mal(e); }, o.esperaBloqueoMs || ESPERA_BLOQUEO_MS);
      };
      req.onerror = function () { if (terminado) return; terminado = true; clearTimeout(tBloqueo); mal(req.error || new Error("no se pudo abrir " + nombre)); };
      req.onsuccess = function () {
        clearTimeout(tBloqueo);
        if (terminado) { try { req.result.close(); } catch (e) { /* ya */ } return; }
        terminado = true; ok(envolver(req.result, nombre, idbf));
      };
    });
  }

  /* 3.15 · Bloque 3 · APERTURA SEGURA (fail closed). Distingue lo que se puede reintentar de lo que no, y comprueba que la base
     de verdad ESCRIBE (una sonda en meta) antes de dar por buena la apertura. Nunca borra, recrea ni limpia nada: si la base no
     sirve, lo dice y quien llama BLOQUEA las operaciones (no hay «modo local» de respaldo que guarde datos que nunca subirían).
       tipo: "ocupada"    → otra pestaña la retiene / fallo pasajero (se reintentó y siguió así)
             "llena"      → sin espacio de almacenamiento
             "version"    → la base es de una versión MÁS NUEVA de la app
             "no-disponible" → el navegador no la abre o falla al escribir (dañada, desactivada, modo privado restringido)
     No tiene nada que ver con Internet: sin red, IndexedDB abre igual y la app trabaja offline como siempre. */
  function clasificar(err) {
    var n = (err && err.name) || "";
    if (n === "Bloqueada" || n === "AbortError" || n === "TimeoutError" || n === "TransactionInactiveError") return "ocupada";
    if (n === "QuotaExceededError") return "llena";
    if (n === "VersionError") return "version";
    return "no-disponible";
  }
  function dormir(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function abrirSeguro(o) {
    o = o || {};
    var idbf = o.indexedDB || global.indexedDB;
    var esperas = o.esperasMs || [300, 900, 2000], ultimo = null;
    if (!idbf || typeof idbf.open !== "function") {
      return { ok: false, tipo: "no-disponible", error: { nombre: "SinIndexedDB", mensaje: "Este navegador no permite guardar datos en el dispositivo." }, intentos: 0 };
    }
    for (var i = 0; i <= esperas.length; i++) {
      var bd = null;
      try {
        bd = await abrir(o);
        await bd.meta.set("sonda_escritura", { en: Date.now() });   // abrir no basta: tiene que poder escribir
        return { ok: true, bd: bd, intentos: i + 1 };
      } catch (e) {
        if (bd) bd.cerrar();
        ultimo = e;
        var tipo = clasificar(e);
        if (tipo === "version" || tipo === "llena") break;          // reintentar no lo arregla
        if (i < esperas.length) await dormir(esperas[i]);
      }
    }
    return { ok: false, tipo: clasificar(ultimo), error: { nombre: (ultimo && ultimo.name) || "Error", mensaje: String((ultimo && ultimo.message) || ultimo || "") .slice(0, 200) }, intentos: esperas.length + 1 };
  }

  function envolver(idb, nombre, idbf) {
    var bd = { nombre: nombre, idb: idb, cerradaPorNavegador: false };
    /* 3.15 (Bloque 3): el navegador puede cerrar la base a mitad de sesión (datos del sitio borrados, disco dañado): a partir de
       ahí cualquier escritura fallaría. Se avisa a quien escuche para que lo muestre y bloquee, en vez de fallar a medias. */
    var alCerrar = [];
    bd.alCerrarse = function (fn) { alCerrar.push(fn); };
    idb.onclose = function () { bd.cerradaPorNavegador = true; alCerrar.forEach(function (f) { try { f(); } catch (e) { /* un oyente roto no rompe */ } }); };
    idb.onversionchange = function () { try { idb.close(); } catch (e) { /* ya */ } bd.cerradaPorNavegador = true; alCerrar.forEach(function (f) { try { f(); } catch (e) { /* idem */ } }); };

    /* Transacción con varias tablas. `fn` recibe un acceso `t` cuyas operaciones devuelven promesas de IndexedDB:
       dentro de `fn` solo se debe esperar a `t.*` (esperar a cualquier otra cosa cierra la transacción). */
    bd.transaccion = function (tablas, modo, fn) {
      var t = idb.transaction(tablas, modo);
      var fin_ = fin(t);
      var acc = {
        get: function (s, k) { return promesa(t.objectStore(s).get(k)); },
        put: function (s, v) { return promesa(t.objectStore(s).put(v)); },
        add: function (s, v) { return promesa(t.objectStore(s).add(v)); },
        borrar: function (s, k) { return promesa(t.objectStore(s).delete(k)); },
        todos: function (s) { return promesa(t.objectStore(s).getAll()); },
        contar: function (s) { return promesa(t.objectStore(s).count()); },   // 3.15 (Bloque 7): contar sin copiar los registros
        porIndice: function (s, ind, k) { return promesa(t.objectStore(s).index(ind).get(k)); },
        todosPorIndice: function (s, ind, k) { return promesa(t.objectStore(s).index(ind).getAll(k)); },
        vaciar: function (s) { return promesa(t.objectStore(s).clear()); },
        abortar: function () { try { t.abort(); } catch (e) { /* ya cerrada */ } },
      };
      var res;
      var corrida = Promise.resolve().then(function () { return fn(acc); }).then(function (v) { res = v; }, function (e) { try { t.abort(); } catch (x) { /* ya */ } throw e; });
      return corrida.then(function () { return fin_; }).then(function () { return res; }, function (e) { return fin_.catch(function () { /* la cancelación ya se reporta con e */ }).then(function () { throw e; }); });
    };

    bd.meta = {
      get: function (k) { return bd.transaccion(["meta"], "readonly", function (t) { return t.get("meta", k); }).then(function (r) { return r ? r.v : undefined; }); },
      set: function (k, v) { return bd.transaccion(["meta"], "readwrite", function (t) { return t.put("meta", { k: k, v: v }); }); },
    };
    var idCache = null;
    bd.deviceId = function () {
      if (idCache) return idCache;
      var local = function () {
        return bd.transaccion(["meta"], "readwrite", function (t) {
          return t.get("meta", "device_id").then(function (r) {
            if (r && r.v) return r.v;
            var id = uuid();
            return t.put("meta", { k: "device_id", v: id }).then(function () { return id; });
          });
        });
      };
      idCache = bd.meta.get("device_id").then(function (propio) {
        if (!idbf) return local();
        return idDispositivo(idbf, propio).then(function (id) {
          return propio === id ? id : bd.meta.set("device_id", id).then(function () { return id; });   // la caché lo refleja
        }, function () { return local(); });   // sin la base del dispositivo (bloqueada): el de la caché, como antes
      });
      idCache.catch(function () { idCache = null; });
      return idCache;
    };
    bd.cursor = {
      get: function (entidad) { return bd.transaccion(["cursores"], "readonly", function (t) { return t.get("cursores", entidad); }); },
      set: function (entidad, c) { return bd.transaccion(["cursores"], "readwrite", function (t) { return t.put("cursores", { entidad: entidad, t: c.t, id: c.id }); }); },
    };
    bd.datos = {
      todos: function (e) { return bd.transaccion([e], "readonly", function (t) { return t.todos(e); }); },
      get: function (e, id) { return bd.transaccion([e], "readonly", function (t) { return t.get(e, id); }); },
      porUid: function (e, uid) { return bd.transaccion([e], "readonly", function (t) { return t.porIndice(e, "by_uid", uid); }); },
      contar: function (e) { return bd.transaccion([e], "readonly", function (t) { return t.contar(e); }); },
    };
    bd.outbox = {
      todos: function () { return bd.transaccion(["outbox"], "readonly", function (t) { return t.todos("outbox"); }); },
      porEstado: function (estado) { return bd.transaccion(["outbox"], "readonly", function (t) { return t.todosPorIndice("outbox", "by_estado", estado); }); },
      get: function (seq) { return bd.transaccion(["outbox"], "readonly", function (t) { return t.get("outbox", seq); }); },
      actualizar: function (seq, cambios) {
        return bd.transaccion(["outbox"], "readwrite", function (t) {
          return t.get("outbox", seq).then(function (op) { if (!op) return null; Object.keys(cambios).forEach(function (k) { op[k] = cambios[k]; }); return t.put("outbox", op).then(function () { return op; }); });
        });
      },
      borrar: function (seq) { return bd.transaccion(["outbox"], "readwrite", function (t) { return t.borrar("outbox", seq); }); },
      contar: function () {
        return bd.outbox.todos().then(function (ops) {
          var c = { pending: 0, syncing: 0, conflict: 0, rejected: 0, total: ops.length };
          ops.forEach(function (o) { if (c[o.estado] !== undefined) c[o.estado]++; });
          return c;
        });
      },
    };
    bd.mapa = {
      uidDe: function (entidad, localId) { return bd.transaccion(["mapa"], "readonly", function (t) { return t.porIndice("mapa", "by_local", [entidad, localId]); }).then(function (r) { return r ? r.uid : null; }); },
      localDe: function (uid) { return bd.transaccion(["mapa"], "readonly", function (t) { return t.get("mapa", uid); }).then(function (r) { return r ? r.local_id : null; }); },
    };
    bd.conflictos = {
      todos: function () { return bd.transaccion(["conflictos"], "readonly", function (t) { return t.todos("conflictos"); }); },
      agregar: function (c) { return bd.transaccion(["conflictos"], "readwrite", function (t) { return t.add("conflictos", c); }); },
      borrar: function (id) { return bd.transaccion(["conflictos"], "readwrite", function (t) { return t.borrar("conflictos", id); }); },
    };
    bd.blobs = {
      agregar: function (b) { return bd.transaccion(["blobs"], "readwrite", function (t) { return t.add("blobs", b); }); },
      todos: function () { return bd.transaccion(["blobs"], "readonly", function (t) { return t.todos("blobs"); }); },
      borrar: function (id) { return bd.transaccion(["blobs"], "readwrite", function (t) { return t.borrar("blobs", id); }); },
    };

    /* Vacía TODO salvo device_id (la identidad del dispositivo). Se usa al cambiar de dueño de la caché. */
    bd.vaciarCache = function () {
      var todas = ENTIDADES.concat(["mapa", "outbox", "cursores", "conflictos", "blobs"]);
      return bd.transaccion(todas, "readwrite", function (t) { return Promise.all(todas.map(function (s) { return t.vaciar(s); })); });
    };
    bd.cerrar = function () { try { idb.close(); } catch (e) { /* ya */ } };
    return bd;
  }

  global.SyncDB = { abrir: abrir, abrirSeguro: abrirSeguro, clasificarFallo: clasificar, ALMACEN_MENSAJES: ALMACEN_MENSAJES, nombre: NOMBRE, nombreDispositivo: NOMBRE_DISPOSITIVO, version: VERSION, ENTIDADES: ENTIDADES, OTRAS: OTRAS, nombreParaSesion: nombreParaSesion, uuid: uuid };
})(typeof window !== "undefined" ? window : this);
