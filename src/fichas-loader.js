// ── Fichas de la Biblioteca de Memorias (Encuesta) ──────────────────────────
// Carga un GeoJSON con una Feature por vivienda encuestada y expone sus datos
// indexados por "codigoRegistro" — el mismo código que usa cada entrada del
// catálogo IFC (src/ifc-models-catalog.json) para vincularse a su ficha.
//
// ESCALABILIDAD: para añadir una vivienda nueva no se toca código:
//   1) Agregar su .ifc al catálogo con un "codigoRegistro" único.
//   2) Agregar una Feature con ese mismo "codigoRegistro" a fichas.geojson
//      (o a cualquier otro .geojson listado en FICHAS_SOURCES).
//   3) Recargar la página. Listo.

const FICHAS_SOURCES = [
  '/data/fichas.geojson'
  // Se pueden listar más archivos aquí (p.ej. exportaciones por año o barrio)
  // y se fusionan todos en el mismo índice.
];

let fichasIndex = null; // Map<codigoRegistro, fichaNormalizada>
let loadPromise = null;

function normalizeFicha(feature) {
  const p = feature.properties || {};
  const [lng, lat] = feature.geometry?.coordinates || [null, null];

  const getArr = (...keys) => {
    for (const k of keys) {
      const v = p[k];
      if (Array.isArray(v)) return v;
      if (typeof v === 'string' && v.trim()) {
        if (v.includes(',')) return v.split(',').map(s => s.trim()).filter(Boolean);
        if (v.includes(';')) return v.split(';').map(s => s.trim()).filter(Boolean);
        return [v.trim()];
      }
    }
    return [];
  };

  return {
    codigoRegistro: p.codigoRegistro || p.codigo_registro || p.codigo || p.ID || p.id || null,
    idModelo: p.idModelo != null ? p.idModelo : (p.id_modelo != null ? p.id_modelo : null),
    sectorComunidad: p.sectorComunidad || p.sector_comunidad || p.sector || p.comunidad || null,
    fechaRecojo: p.fechaRecojo || p.fecha_recojo || p.fecha || p.CreationDate || null,
    estudiante: p.estudiante || p.encuestador || p.observador || null,
    lat, lng,

    // 1. Identificación y familia
    apellidosFamilia: p.apellidosFamilia || p.apellidos_familia || p.familia || null,
    entrevistado: p.entrevistado || p.nombre_entrevistado || p.informante || null,
    dni: p.dni || p.DNI || null,
    nombreFamiliaVisible: p.nombreFamiliaVisible || p.nombre_familia_visible || null,

    // 2. Características físicas de la edificación
    usoActual: getArr('usoActual', 'uso_actual', 'uso_lote', 'uso'),
    materialMuros: p.materialMuros || p.material_muros || p.muros || null,
    materialMurosOtro: p.materialMurosOtro || p.material_muros_otro || null,
    materialTecho: p.materialTecho || p.material_techo || p.techo || null,
    materialTechoOtro: p.materialTechoOtro || p.material_techo_otro || null,
    materialPuertas: p.materialPuertas || p.material_puertas || p.puertas || null,
    materialPuertasOtro: p.materialPuertasOtro || p.material_puertas_otro || null,
    materialVentanas: p.materialVentanas || p.material_ventanas || p.ventanas || null,
    materialVentanasOtro: p.materialVentanasOtro || p.material_ventanas_otro || null,
    acabadoFachada: p.acabadoFachada || p.acabado_fachada || p.fachada || null,
    acabadoFachadaOtro: p.acabadoFachadaOtro || p.acabado_fachada_otro || null,
    colorMuros: p.colorMuros || p.color_muros || p.color_fachada || null,
    colorPuertas: p.colorPuertas || p.color_puertas || null,
    colorVentanas: p.colorVentanas || p.color_ventanas || null,
    alturaEdificacion: p.alturaEdificacion || p.altura_edificacion || p.pisos || p.altura || null,

    // 3. Estado de conservación
    estadoConservacion: p.estadoConservacion || p.estado_conservacion || p.conservacion || null,
    danosVisibles: getArr('danosVisibles', 'danos_visibles', 'danos', 'patologias'),
    observacionesDanos: p.observacionesDanos || p.observaciones_danos || p.danos_obs || null,

    // 4. Elementos arquitectónicos representativos
    elementosValor: getArr('elementosValor', 'elementos_valor', 'elementos_patrimoniales', 'elementos'),
    elementosValorOtro: p.elementosValorOtro || p.elementos_valor_otro || null,

    // 5. Entorno y paisaje
    avisoPublicitario: p.avisoPublicitario || p.aviso_publicitario || null,
    avisoDescripcion: p.avisoDescripcion || p.aviso_descripcion || null,
    relacionCalle: p.relacionCalle || p.relacion_calle || p.alineamiento || null,
    relacionCalleOtro: p.relacionCalleOtro || p.relacion_calle_otro || null,

    // 6. Organización interna
    tienePatio: p.tienePatio || p.tiene_patio || null,
    tieneHuerto: p.tieneHuerto || p.tiene_huerto || null,

    // 7. Observaciones adicionales y memorias
    observacionesAdicionales: p.observacionesAdicionales || p.observaciones_adicionales || p.observaciones || null,
    antiguedad: p.antiguedad || null,
    anioConstruccion: p.anioConstruccion || p.anio_construccion || null,
    constructorConocido: p.constructorConocido ?? null,
    constructorNombre: p.constructorNombre || null,
    tuvoCambios: p.tuvoCambios ?? null,
    cambiosDetalle: p.cambiosDetalle || null,
    tieneHistoria: p.tieneHistoria ?? null,
    historiaTexto: p.historiaTexto || p.descripcion || null,
    costumbres: getArr('costumbres'),
    archivoFamiliar: getArr('archivoFamiliar'),
    historiaFutura: p.historiaFutura || null,
    autorizaciones: getArr('autorizaciones'),

    // Multimedia
    audioHistoriaUrl: p.audioHistoriaUrl || null,
    fotos: Array.isArray(p.fotos) ? p.fotos : [],
    videos: Array.isArray(p.videos) ? p.videos : (p.videoUrl ? [{ url: p.videoUrl, label: 'Video' }] : []),
    pdfs: Array.isArray(p.pdfs) ? p.pdfs : (p.pdfUrl ? [{ url: p.pdfUrl, label: 'Documento' }] : [])
  };
}

async function fetchGeoJSON(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    console.warn(`[Fichas] No se pudo leer ${url}:`, err);
    return null;
  }
}

// Carga (una sola vez, cacheado) todas las fuentes y arma el índice.
export function loadFichas() {
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    const index = new Map();

    for (const url of FICHAS_SOURCES) {
      const geojson = await fetchGeoJSON(url);
      if (!geojson || !Array.isArray(geojson.features)) continue;

      for (const feature of geojson.features) {
        const ficha = normalizeFicha(feature);
        if (!ficha.codigoRegistro) continue;
        index.set(ficha.codigoRegistro, ficha);
      }
    }

    fichasIndex = index;
    console.log(`[Fichas] ${index.size} ficha(s) cargada(s)`);
    return index;
  })();

  return loadPromise;
}

// Reemplaza el índice en memoria con un GeoJSON ya cargado (usado por el
// selector de Histórico para mostrar el estado de un año pasado sin
// re-disparar un fetch a los archivos estáticos actuales).
export function setFichas(geojson) {
  const index = new Map();
  if (geojson && Array.isArray(geojson.features)) {
    for (const feature of geojson.features) {
      const ficha = normalizeFicha(feature);
      if (!ficha.codigoRegistro) continue;
      index.set(ficha.codigoRegistro, ficha);
    }
  }
  fichasIndex = index;
  return index;
}

// Acceso síncrono (usar después de que loadFichas() haya resuelto,
// p.ej. tras el evento 'load' del mapa).
export function getFicha(codigoRegistro) {
  if (!fichasIndex || !codigoRegistro) return null;
  return fichasIndex.get(codigoRegistro) || null;
}
