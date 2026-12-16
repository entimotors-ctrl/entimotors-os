/* ============================================================================
 * ENTIMOTORS OS · finanzas-calc.js  (3.15.0 · Bloque 5)
 * ----------------------------------------------------------------------------
 * Indicadores de EFECTIVO calculados con lo que el dispositivo ya tiene (caché
 * de la nube o base local), sin red. Misma regla, línea por línea, que
 * public.finanzas_resumen() de sync-15e (las pruebas exigen que den igual):
 *
 *   COBRADO   = ingresos reales de caja (sin fondo de apertura/cierre)
 *               − devoluciones − compensaciones de ingresos (reversos),
 *               por el DÍA EMPRESARIAL de Honduras del movimiento.
 *               Una orden entregada sin cobrar NO es cobrado; un crédito
 *               solo por sus abonos (nunca su total además de los abonos).
 *   GASTOS    = egresos reales (sin fondo ni devoluciones) − compensaciones
 *               de egresos.
 *   POR COBRAR = saldo vivo de los créditos no anulados.
 *   ENTREGADO SIN COBRAR = órdenes entregadas, sin finalizar, sin anular y
 *               sin crédito: trabajo hecho que no es dinero ni deuda todavía.
 *
 * El costo histórico y la utilidad bruta NO se calculan aquí: necesitan las
 * devoluciones renglón por renglón (tabla reversos), que el dispositivo no
 * tiene. Esos los da el servidor (finanzas_resumen); sin red, la pantalla lo
 * dice en lugar de inventar un número.
 * ==========================================================================*/
(function (global) {
  "use strict";

  var FONDO = ["Apertura de caja", "Cierre de caja"];
  function r2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  /** Naturaleza de un movimiento de caja: cobro | devolucion | gasto | fondo | cobro_revertido | gasto_revertido. */
  function clase(m, porUid) {
    if (!m.reversoDe) {
      if (FONDO.indexOf(m.categoria) !== -1) return "fondo";
      if (m.tipo === "ingreso") return "cobro";
      if (m.categoria === "Devolución") return "devolucion";
      return "gasto";
    }
    var o = porUid[m.reversoDe];
    if (o && FONDO.indexOf(o.categoria) !== -1) return "fondo";
    return m.tipo === "egreso" ? "cobro_revertido" : "gasto_revertido";
  }

  /**
   * Caja por día empresarial.
   * @param {object} p { movs, desde, hasta ("YYYY-MM-DD"), ahora (ms, opcional), F (FechaNegocio) }
   */
  function caja(p) {
    var F = p.F || global.FechaNegocio;
    var hoy = F.hoy(p.ahora), mes = hoy.slice(0, 7);
    var desde = p.desde || (mes + "-01"), hasta = p.hasta || hoy;
    var porUid = {};
    (p.movs || []).forEach(function (m) { if (m.uid) porUid[m.uid] = m; });
    var t = { cobradoHoy: 0, cobradoMes: 0, cobrado: 0, cobradoBruto: 0, devuelto: 0, gastos: 0, movimientosFondo: 0 };
    (p.movs || []).forEach(function (m) {
      var dia = F.diaDe(m.fechaISO);
      if (!dia) return;
      var c = clase(m, porUid), monto = Number(m.monto) || 0;
      var enRango = dia >= desde && dia <= hasta;
      var signo = c === "cobro" ? 1 : (c === "devolucion" || c === "cobro_revertido") ? -1 : 0;
      if (signo) {
        if (dia === hoy) t.cobradoHoy += signo * monto;
        if (dia.slice(0, 7) === mes) t.cobradoMes += signo * monto;
        if (enRango) { t.cobrado += signo * monto; if (signo > 0) t.cobradoBruto += monto; else t.devuelto += monto; }
      }
      if (enRango && c === "gasto") t.gastos += monto;
      if (enRango && c === "gasto_revertido") t.gastos -= monto;
      if (enRango && c === "fondo") t.movimientosFondo++;
    });
    Object.keys(t).forEach(function (k) { if (k !== "movimientosFondo") t[k] = r2(t[k]); });
    t.hoy = hoy; t.mes = mes; t.desde = desde; t.hasta = hasta;
    return t;
  }

  /** Saldo vivo de los créditos no anulados. */
  function porCobrar(creditos) {
    var s = 0, n = 0;
    (creditos || []).forEach(function (c) { if (!c.anulado && (Number(c.saldo) || 0) > 0.001) { s += Number(c.saldo); n++; } });
    return { saldo: r2(s), creditos: n };
  }

  /** Órdenes entregadas, sin finalizar, sin anular y SIN crédito (el crédito ya es «por cobrar»). */
  function entregadoSinCobrar(ordenes, creditos) {
    var conCredito = {};
    (creditos || []).forEach(function (c) { if (!c.anulado && c.ordenId != null) conCredito[c.ordenId] = true; });
    var total = 0, n = 0;
    (ordenes || []).forEach(function (o) {
      if (o.estado !== "entregado" || o.finalizada || o.anulada || o.deletedAt || o.creditoId != null || conCredito[o.id]) return;
      total += (o.items || []).reduce(function (s, it) { return s + (Number(it.cantidad) || 0) * (Number(it.precio) || 0); }, 0);
      n++;
    });
    return { total: r2(total), ordenes: n };
  }

  /** Todo lo que se puede saber sin red, en un objeto. */
  function resumenLocal(p) {
    var c = caja(p), pc = porCobrar(p.creditos), ep = entregadoSinCobrar(p.ordenes, p.creditos);
    c.porCobrar = pc.saldo; c.creditosConSaldo = pc.creditos;
    c.entregadoSinCobrar = ep.total; c.ordenesEntregadasSinCobrar = ep.ordenes;
    return c;
  }

  /**
   * Cómo quedó (o va a quedar) cobrada una orden. Ya finalizada manda la NUBE (o.cobroNube): lo que se toque después en el teléfono no
   * cambia el dinero. `perdido` = se eligió «Crédito» DESPUÉS de cobrarla de contado: ese crédito no existe y hay que avisarlo.
   */
  function cobroOrden(o, opc) {
    var total = r2((o.items || []).reduce(function (s, it) { return s + (Number(it.cantidad) || 0) * (Number(it.precio) || 0); }, 0));
    var local = { tipo: o.tipoCobro === "credito" ? "credito" : "contado", metodo: o.metodoPago, abonoMetodo: o.abonoMetodo, abono: Number(o.abonoInicial) || 0 };
    var deNube = !!o.finalizada && o.cobroNube && o.cobroNube.tipo ? o.cobroNube : null;
    // registro guardado por una versión anterior, sin cobroNube: si no existe su crédito, la nube la cobró de contado
    if (!deNube && o.finalizada && opc && opc.sinCredito && local.tipo === "credito") deNube = { tipo: "contado", metodo: local.metodo, abono: 0 };
    var c = deNube || local, credito = c.tipo === "credito";
    var abono = credito ? r2(Math.min(Math.max(0, Number(c.abono) || 0), total)) : 0;
    var abonoLocal = r2(Math.min(Math.max(0, local.abono), total));
    return {
      registrado: !!o.finalizada, tipo: credito ? "credito" : "contado", metodo: (credito ? c.abonoMetodo : c.metodo) || "efectivo",
      total: total, abono: abono, saldo: credito ? r2(total - abono) : 0,
      perdido: deNube && !credito && local.tipo === "credito" ? { abono: abonoLocal, saldo: r2(total - abonoLocal) } : null,
    };
  }

  /** Cierre de caja de UN día empresarial ("YYYY-MM-DD"), con las mismas clases de movimiento que `caja`. La apertura no es una venta. */
  function cierre(movs, dia, F) {
    F = F || global.FechaNegocio;
    var porUid = {}, cat = {}, metodos = { efectivo: 0, transferencia: 0, tarjeta: 0 };
    (movs || []).forEach(function (m) { if (m.uid) porUid[m.uid] = m; });
    var t = { dia: dia, apertura: 0, ingresos: 0, devuelto: 0, egresos: 0, efectivoEnCaja: 0 };
    var delDia = (movs || []).filter(function (m) { return F.diaDe(m.fechaISO) === dia; })
      .sort(function (a, b) { return String(a.fechaISO).localeCompare(String(b.fechaISO)); });
    delDia.forEach(function (m) {
      var c = clase(m, porUid), monto = Number(m.monto) || 0, met = metodos[m.metodoPago] === undefined ? "efectivo" : m.metodoPago;
      var cobro = c === "cobro" ? monto : (c === "devolucion" || c === "cobro_revertido") ? -monto : 0;
      if (c === "cobro") t.ingresos += monto;
      else if (cobro) t.devuelto += monto;
      if (c === "gasto") t.egresos += monto;
      if (c === "gasto_revertido") t.egresos -= monto;
      if (cobro) {
        metodos[met] += cobro;
        var nombre = (m.reversoDe && porUid[m.reversoDe] ? porUid[m.reversoDe].categoria : m.categoria) || "Sin categoría";
        cat[nombre] = (cat[nombre] || 0) + cobro;
      }
      var original = m.reversoDe ? porUid[m.reversoDe] : m, esCierre = !!original && original.categoria === "Cierre de caja";
      if (c === "fondo" && !esCierre) t.apertura += m.tipo === "ingreso" ? monto : -monto;
      if (met === "efectivo" && !esCierre) t.efectivoEnCaja += m.tipo === "ingreso" ? monto : -monto;
    });
    t.neto = t.ingresos - t.devuelto - t.egresos;
    Object.keys(t).forEach(function (k) { if (k !== "dia") t[k] = r2(t[k]); });
    Object.keys(metodos).forEach(function (k) { metodos[k] = r2(metodos[k]); });
    t.porMetodo = metodos; t.movs = delDia;
    t.porCategoria = Object.keys(cat).map(function (k) { return { categoria: k, monto: r2(cat[k]) }; }).sort(function (a, b) { return b.monto - a.monto; });
    return t;
  }

  /** Mano de obra y repuestos por separado (pedido 14). Un renglón viejo sin tipo ni producto NO se adivina: «sin clasificar». */
  function desglose(items) {
    var t = { manoObra: 0, repuestos: 0, sinClasificar: 0, total: 0 };
    (items || []).forEach(function (it) {
      var m = (Number(it.cantidad) || 0) * (Number(it.precio) || 0);
      var rep = it.tipo === "repuesto_inventario" || it.tipo === "repuesto_manual" || (!it.tipo && (it.inventarioUid || it.inventarioId != null || it.origenInventarioId != null));
      t[it.tipo === "mano_obra" ? "manoObra" : rep ? "repuestos" : "sinClasificar"] += m; t.total += m;
    });
    Object.keys(t).forEach(function (k) { t[k] = r2(t[k]); });
    return t;
  }

  /** 3.17.2 (pedidos 19 y 21): de qué lado cae cada renglón de una venta rápida o de un crédito de mostrador. El repuesto (del
      inventario o comprado fuera) es del NEGOCIO; la mano de obra es del TALLER. Un renglón SIN tipo y sin producto (todo lo anterior a
      3.17.1, cuando «Cobrar servicio» se usaba también para vender cosas; y el trabajo rápido confirmado, que llega sin tipo) NO se
      adivina: devuelve null y quien llama decide con lo que sabe de la venta (a nombre de un mecánico o nacida de un trabajo rápido =
      trabajo; si no, se queda donde siempre estuvo). En producción (2026-12-16) eran 83 renglones viejos, L 18 291: moverlos solos al
      taller habría cambiado las cifras pasadas sin saber qué eran. */
  function ladoRenglonVenta(it) {
    if (!it) return null;
    if (it.tipo === "repuesto_inventario" || it.tipo === "repuesto_manual") return "negocio";
    if (it.tipo === "mano_obra") return "taller";
    return (it.inventarioUid || it.inventarioId != null || it.origenInventarioId != null) ? "negocio" : null;
  }

  /** Costo de compra nuevo frente al anterior, y lo que se gana por unidad con el precio de venta de hoy (pedido 16). */
  function cambioCosto(antes, ahora, precioVenta) {
    antes = Number(antes) || 0; ahora = Number(ahora) || 0;
    var d = r2(ahora - antes), g = r2((Number(precioVenta) || 0) - ahora);
    return { sentido: !(antes > 0) ? "nuevo" : d > 0 ? "subio" : d < 0 ? "bajo" : "igual", diferencia: Math.abs(d),
      porcentaje: antes > 0 ? Math.round(Math.abs(d) / antes * 1000) / 10 : null, ganancia: g, pierde: g < 0 };
  }
  function costoUnitario(totalPagado, cantidad) { return Number(cantidad) > 0 && Number(totalPagado) >= 0 ? r2(Number(totalPagado) / Number(cantidad)) : null; }

  global.FinanzasCalc = { desglose: desglose, ladoRenglonVenta: ladoRenglonVenta, cambioCosto: cambioCosto, costoUnitario: costoUnitario, cobroOrden: cobroOrden, cierre: cierre, FONDO: FONDO, clase: clase, caja: caja, porCobrar: porCobrar, entregadoSinCobrar: entregadoSinCobrar, resumenLocal: resumenLocal };
})(typeof window !== "undefined" ? window : this);
