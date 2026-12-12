// ── buscador.js — Búsqueda y filtrado de encuestas (puntos GeoJSON) ────────
// Busca por nombre, código, familia, descripción en las fichas subidas.
// Resalta el punto encontrado y abre su popup.

function normalize(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// ── Buscar encuestas que coincidan con el texto ──
export function searchEncuestas(state, query, filters = {}) {
  const q = normalize(query);
  if (!q || q.length < 2) return [];

  const fc = state.geojsonData;
  if (!fc || !fc.features) return [];

  const maxResults = filters.limit || 50;
  const results = [];

  for (const f of fc.features) {
    if (results.length >= maxResults) break;
    const p = f.properties || {};

    // Buscar en todos los campos de texto relevantes
    const fields = [
      p.entrevistado,
      p.apellidosFamilia,
      p.codigoRegistro,
      p.descripcion,
      p.historiaTexto,
      p.fechaRecojo,
      p.anioRegistro,
      p.fuente,
      String(p.idModelo ?? ''),
    ].filter(Boolean).map(normalize);

    const match = fields.some(f => f.includes(q));
    if (!match) continue;

    // Filtro por modelo
    if (filters.modelo && String(p.idModelo) !== String(filters.modelo)) continue;

    const [lng, lat] = f.geometry?.coordinates || [];
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;

    results.push({
      feature: f,
      lng, lat,
      entrevistado: p.entrevistado || '',
      apellidos: p.apellidosFamilia || '',
      codigo: p.codigoRegistro || '',
      descripcion: p.descripcion || p.historiaTexto || '',
      modelo: p.idModelo ?? '',
      fecha: p.fechaRecojo || '',
      year: p.anioRegistro || '',
      score: (normalize(p.entrevistado || '')).startsWith(q) ? 4
           : (normalize(p.apellidosFamilia || '')).startsWith(q) ? 3
           : (normalize(p.codigoRegistro || '')).startsWith(q) ? 3
           : 1
    });
  }

  // Ordenar: relevancia + alfabético
  results.sort((a, b) => b.score - a.score || a.apellidos.localeCompare(b.apellidos));
  return results;
}

// ── Obtener lista de modelos con encuestas ──
export function getModelosConEncuestas(state) {
  const fc = state.geojsonData;
  if (!fc || !fc.features) return [];
  const mapa = new Map();
  for (const f of fc.features) {
    const id = f.properties?.idModelo;
    if (id == null) continue;
    if (!mapa.has(id)) mapa.set(id, { id, count: 0 });
    mapa.get(id).count++;
  }
  return [...mapa.values()].sort((a, b) => a.id - b.id);
}

// ── Resaltar un punto en el mapa ──
export function highlightEncuesta(state, result) {
  if (!state.map || !result) return;
  // Zoom al punto
  state.map.flyTo({
    center: [result.lng, result.lat],
    zoom: 18.5,
    pitch: 60,
    duration: 1000
  });
}

// ── Abrir popup de una encuesta ──
export function openEncuestaPopup(state, result) {
  if (!state.map || !result) return;
  // Disparar un clic en el punto usando el feature
  const event = {
    features: [result.feature],
    lngLat: { lng: result.lng, lat: result.lat }
  };
  // Llamar al handler de puntos si existe
  if (state._openPuntoPopup) {
    state._openPuntoPopup(result.feature);
  }
}
