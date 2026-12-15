/* ============================================================================
 * ENTIMOTORS OS · fotos-migrar.js  (3.17.1)
 * ----------------------------------------------------------------------------
 * Fotos de órdenes que el Taller guardó en ESTE teléfono (base64) hasta 3.17.0:
 * cuáles faltan por subir a la nube y cómo cambiar cada una por su ruta.
 *
 * Cada foto tiene un id ESTABLE (sale de su contenido, su orden y su destino):
 * tocar «Subir» dos veces, cerrar la app a la mitad o repetir otro día usa la
 * misma ruta y la misma operación, así que nunca queda duplicada en la orden.
 * La copia del teléfono se quita solo cuando el servidor confirmó la foto.
 * ==========================================================================*/
(function (global) {
  "use strict";
  // destino → [lista de este teléfono, lista de la nube]
  var LISTAS = { avance: ["fotos", "fotosNube"], presupuesto: ["fotosPresupuesto", "fotosPresupuestoNube"] };
  function esLocal(f) { return typeof f === "string" && /^data:/i.test(f); }

  function dataUrlABlob(url) {
    var coma = url.indexOf(","), cab = url.slice(0, coma), datos = url.slice(coma + 1);
    var tipo = (cab.match(/^data:([^;,]+)/i) || [])[1] || "image/jpeg";
    var bin = /;base64/i.test(cab) ? global.atob(datos) : decodeURIComponent(datos);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: tipo });
  }

  /** Una orden sin `uid` nunca llegó a la nube y una anulada ya no admite fotos: se saltan (la foto sigue en el teléfono). */
  function fotosLocalesPendientes(ordenes) {
    var res = [];
    (ordenes || []).forEach(function (o) {
      if (!o || !o.uid || o.anulada) return;
      Object.keys(LISTAS).forEach(function (destino) {
        (o[LISTAS[destino][0]] || []).forEach(function (f, i) {
          if (esLocal(f)) res.push({ ordenId: o.id, ordenUid: o.uid, destino: destino, indice: i, dataUrl: f });
        });
      });
    });
    return res;
  }

  function idEstable(f) {
    return global.crypto.subtle.digest("SHA-256", new TextEncoder().encode(f.ordenUid + "|" + f.destino + "|" + f.dataUrl)).then(function (h) {
      var b = Array.prototype.slice.call(new Uint8Array(h), 0, 16);
      b[6] = (b[6] & 0x0f) | 0x80; b[8] = (b[8] & 0x3f) | 0x80;   // uuid versión 8 (contenido propio)
      var x = b.map(function (n) { return (n < 16 ? "0" : "") + n.toString(16); }).join("");
      return [x.slice(0, 8), x.slice(8, 12), x.slice(12, 16), x.slice(16, 20), x.slice(20)].join("-");
    });
  }

  /** Cambia en la orden la copia del teléfono por la ruta ya ligada. Devuelve si quitó algo. */
  function cambiarPorNube(o, destino, dataUrl, path) {
    var l = LISTAS[destino], antes = o[l[0]] || [];
    o[l[0]] = antes.filter(function (f) { return f !== dataUrl; });
    agregarNube(o, destino, path);
    return o[l[0]].length < antes.length;
  }
  function agregarNube(o, destino, path) {
    var c = LISTAS[destino][1];
    if ((o[c] || []).indexOf(path) < 0) o[c] = (o[c] || []).concat([path]);
  }
  function quitarNube(o, destino, path) {
    var c = LISTAS[destino][1];
    o[c] = (o[c] || []).filter(function (p) { return p !== path; });
  }

  global.FotosMigrar = { dataUrlABlob: dataUrlABlob, fotosLocalesPendientes: fotosLocalesPendientes, idEstable: idEstable,
    cambiarPorNube: cambiarPorNube, agregarNube: agregarNube, quitarNube: quitarNube };
})(typeof window !== "undefined" ? window : this);
