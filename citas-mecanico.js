/* ============================================================================
 * ENTIMOTORS OS · citas-mecanico.js  (3.17.1)
 * ----------------------------------------------------------------------------
 * Citas del mecánico en Mi Trabajo: arma las operaciones de la cola (agendar, mover,
 * cancelar → RPC de sync-17b-citas-fotos.sql) y agrupa la agenda del taller por día.
 * Mismo contrato que SyncFinanzas.construir: { rpc, params, meta }; el motor pone p_op
 * (meta.op_id) al encolar. Valida con los MISMOS textos que el servidor.
 * Pura: sin DOM ni red; recibe «hoy» (YYYY-MM-DD del negocio) para poder probarla.
 * ==========================================================================*/
(function (global) {
  "use strict";
  var HORA = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
  var DIAS = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
  var MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

  function uuid() {
    if (global.crypto && typeof global.crypto.randomUUID === "function") return global.crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16);
    });
  }
  function texto(v) { return String(v == null ? "" : v).trim(); }
  function falla(msg) { throw new Error(msg); }

  function validarFechaHora(fecha, hora, hoy) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || "")) return "Falta la fecha";
    if (fecha < hoy) return "La fecha ya pasó";
    if (!HORA.test(hora || "")) return "La hora debe ser HH:MM (por ejemplo 09:30)";
    return null;
  }
  /** validarCita({fecha, hora, motivo, nombre}, hoy) → null | "mensaje" */
  function validarCita(o, hoy) {
    var e = validarFechaHora(o.fecha, o.hora, hoy);
    if (e) return e;
    var m = texto(o.motivo);
    if (m.length < 3 || m.length > 200) return "Escribe el motivo (de 3 a 200 letras)";
    var n = texto(o.nombre);
    if (n.length < 2 || n.length > 80) return "Escribe el nombre del cliente";
    return null;
  }

  function agendar(o, hoy) {
    var e = validarCita(o, hoy); if (e) falla(e);
    var tel = texto(o.telefono);
    if (tel.length > 20) falla("El teléfono admite hasta 20 caracteres");
    var uid = o.uid || uuid();
    return { rpc: "agendar_cita_mecanico", meta: { entidad: "citas", uid: uid, op_id: uuid(), crea: true }, params: {
      p_id: uid, p_fecha: o.fecha, p_hora: o.hora, p_motivo: texto(o.motivo), p_nombre: texto(o.nombre), p_telefono: tel || null,
      p_para_mi: !!o.paraMi, p_device: o.deviceId || null,
    } };
  }
  function mover(o, hoy) {
    if (!o.uid) falla("La cita todavía no tiene identidad en la nube");
    var e = validarFechaHora(o.fecha, o.hora, hoy); if (e) falla(e);
    return { rpc: "mover_cita_mecanico", meta: { entidad: "citas", uid: o.uid, op_id: uuid() }, params: {
      p_id: o.uid, p_fecha: o.fecha, p_hora: o.hora, p_device: o.deviceId || null,
    } };
  }
  function cancelar(o) {
    if (!o.uid) falla("La cita todavía no tiene identidad en la nube");
    var m = texto(o.motivo);
    if (m.length < 3 || m.length > 200) falla("Escribe el motivo de la cancelación");
    return { rpc: "cancelar_cita_mecanico", meta: { entidad: "citas", uid: o.uid, op_id: uuid() }, params: {
      p_id: o.uid, p_motivo: m, p_device: o.deviceId || null,
    } };
  }

  function sumarDia(iso, n) {
    var d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
  }
  function etiquetaDia(iso, hoy) {
    if (iso === hoy) return "Hoy";
    if (iso === sumarDia(hoy, 1)) return "Mañana";
    var d = new Date(iso + "T12:00:00Z");
    return DIAS[d.getUTCDay()] + " " + d.getUTCDate() + " " + MESES[d.getUTCMonth()];
  }
  /** agruparAgenda(citas, hoy) → [{ fecha, etiqueta, citas: [{ …cita, puedoEditar }] }] por fecha y hora */
  function agruparAgenda(citas, hoy) {
    var orden = (citas || []).slice().sort(function (a, b) { return (a.fecha + a.hora).localeCompare(b.fecha + b.hora); });
    var grupos = [];
    orden.forEach(function (c) {
      var g = grupos.length && grupos[grupos.length - 1].fecha === c.fecha ? grupos[grupos.length - 1] : null;
      if (!g) { g = { fecha: c.fecha, etiqueta: etiquetaDia(c.fecha, hoy), citas: [] }; grupos.push(g); }
      g.citas.push(Object.assign({}, c, { puedoEditar: !!c.esMia }));
    });
    return grupos;
  }

  global.CitasMecanico = { validarCita: validarCita, agendar: agendar, mover: mover, cancelar: cancelar, agruparAgenda: agruparAgenda, etiquetaDia: etiquetaDia };
})(typeof window !== "undefined" ? window : this);
