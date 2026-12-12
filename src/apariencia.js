// ── apariencia.js ───────────────────────────────────────────────────────────
// Apariencia GLOBAL del visor (mapa base + estilo de encuestas).
//
//  • El administrador la publica desde la web; se guarda en el SERVIDOR
//    (/api/apariencia) para que TODOS los visitantes la vean igual.
//  • El público solo la lee: mapa base por defecto "Calles" y el estilo de
//    simbología que el admin haya publicado.
//  • localStorage queda como caché/fallback si el backend no responde.

import { BASE } from './env.js';
import { authFetch } from './auth.js';

const CACHE_KEY = 'bim_apariencia_cache_v1';

export const APARIENCIA_DEFAULTS = {
  basemap: 'streets',   // Calles
  basemapOpacity: 1,
  surveyStyle: null,
  actualizadoEn: null
};

export const BASEMAPS_VALIDOS = ['streets', 'satellite', 'topo', 'white'];

let cache = null;

function normalizar(raw) {
  const out = { ...APARIENCIA_DEFAULTS };
  if (raw && typeof raw === 'object') {
    if (BASEMAPS_VALIDOS.includes(raw.basemap)) out.basemap = raw.basemap;
    if (typeof raw.basemapOpacity === 'number' && Number.isFinite(raw.basemapOpacity)) {
      out.basemapOpacity = Math.min(1, Math.max(0.15, raw.basemapOpacity));
    }
    if (raw.surveyStyle && typeof raw.surveyStyle === 'object') out.surveyStyle = raw.surveyStyle;
    out.actualizadoEn = raw.actualizadoEn || null;
  }
  return out;
}

/** Devuelve la apariencia en memoria (o los valores por defecto). */
export function aparienciaActual() {
  return cache || { ...APARIENCIA_DEFAULTS };
}

/** Carga la apariencia publicada (servidor → caché local → defaults). */
export async function cargarApariencia() {
  try {
    const res = await fetch(`${BASE}/api/apariencia`, { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      if (data && data.ok !== false) {
        cache = normalizar(data);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (_) {}
        return cache;
      }
    }
  } catch (_) { /* backend caído: se usa la caché */ }

  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) { cache = normalizar(JSON.parse(raw)); return cache; }
  } catch (_) {}

  cache = { ...APARIENCIA_DEFAULTS };
  return cache;
}

/** Publica un cambio global (solo con sesión de admin). */
export async function guardarApariencia(parcial) {
  cache = normalizar({ ...(cache || APARIENCIA_DEFAULTS), ...(parcial || {}) });
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (_) {}
  try {
    const res = await authFetch(`${BASE}/api/apariencia`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parcial || {})
    });
    const data = await res.json().catch(() => ({}));
    return res.ok && data.ok !== false;
  } catch (_) {
    return false;
  }
}
