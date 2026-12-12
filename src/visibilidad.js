// ── visibilidad.js ─────────────────────────────────────────────────────────
// Visibilidad del CONTENIDO por encuesta (el "ojito" del editor de cada ficha).
//
//  • properties.visiblePublico:
//        true  (o ausente) → el público ve toda la información de la encuesta
//        false             → el público ve el punto, pero SOLO fotos y la
//                            pestaña "Ficha catastral"; el resto es solo admin
//  • El punto NUNCA se borra del mapa por apagar el ojito.
//  • Solo el administrador puede cambiar este valor (isAdmin()).

import { isAdmin } from './auth.js';

/** ¿El contenido completo es visible para el público? (por defecto true) */
export function esVisiblePublico(feature) {
  const p = feature?.properties || {};
  const v = p.visiblePublico;
  if (v === false || v === 0 || v === '0' || v === 'false' || v === 'no') return false;
  return true;
}

/** ¿Puede esta sesión cambiar el ojito? (solo admin) */
export function puedeConfigurarVisibilidad() {
  return isAdmin();
}

/** Texto corto para tooltips/toasts. */
export function etiquetaVisibilidad(visible) {
  return visible ? 'Contenido visible para el público' : 'Contenido oculto (solo fotos + ficha catastral)';
}
