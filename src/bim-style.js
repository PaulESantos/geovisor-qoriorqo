// ── bim-style.js ──────────────────────────────────────────────────────────────
// Estilo BIM compartido (aristas · wireframe · X-ray · opacidad).
// Un SOLO punto de verdad: los toggles de la UI, la carga de modelos, la
// reconstrucción desde caché y el fundido de entrada usan estas funciones,
// de modo que el estilo elegido por el usuario NUNCA se pierde al cargar
// un modelo nuevo ni al terminar el fundido de aparición.
// Además se persiste en localStorage para que sobreviva a las recargas.

const STYLE_KEY = 'geovisor-bim-estilo';

/**
 * Opacidad que debe tener un material según el estilo actual:
 *   - X-ray activo        → 0.35
 *   - slider < 100%       → valor del slider
 *   - por defecto         → opacidad nativa del IFC (baseOpacity)
 */
export function effectiveOpacity(state, material) {
  if (state.xray) return 0.35;
  if (typeof state.opacity === 'number' && state.opacity < 0.995) return state.opacity;
  const base = material?.userData?.baseOpacity;
  return typeof base === 'number' ? base : 1;
}

/** Aplica el estilo actual a un grupo de modelos (mallas + líneas de aristas). */
export function applyStyleToGroup(state, group) {
  if (!group) return;
  group.traverse(child => {
    if (child.userData?.isEdges) {
      child.visible = state.edges !== false;
      return;
    }
    if (child.isMesh && child.material) {
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        m.wireframe = !!state.wireframe;
        const op = effectiveOpacity(state, m);
        m.opacity = op;
        m.transparent = op < 0.995;
      }
    }
  });
}

/** Aplica el estilo actual a TODOS los modelos cargados. */
export function applyStyleToAllModels(state) {
  for (const g of state.models || []) applyStyleToGroup(state, g);
}

/** Guarda el estilo en localStorage (llamar tras cada cambio de toggle/slider). */
export function persistStyle(state) {
  try {
    localStorage.setItem(STYLE_KEY, JSON.stringify({
      edges: state.edges !== false,
      wireframe: !!state.wireframe,
      xray: !!state.xray,
      opacity: typeof state.opacity === 'number' ? state.opacity : 1
    }));
  } catch (e) { /* sin almacenamiento: el estilo sigue funcionando en la sesión */ }
}

/** Restaura el estilo guardado al iniciar (true si había algo guardado). */
export function restoreStyle(state) {
  try {
    const raw = localStorage.getItem(STYLE_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw);
    if (!s || typeof s !== 'object') return false;
    if (typeof s.edges === 'boolean') state.edges = s.edges;
    if (typeof s.wireframe === 'boolean') state.wireframe = s.wireframe;
    if (typeof s.xray === 'boolean') state.xray = s.xray;
    if (typeof s.opacity === 'number' && s.opacity > 0 && s.opacity <= 1) {
      state.opacity = s.opacity;
    }
    return true;
  } catch (e) {
    return false;
  }
}
