// ── src/sanitize.js ─────────────────────────────────────────────────────────
// Módulo de seguridad y sanitización centralizado (anti-XSS, escape HTML,
// normalización de atributos y URLs seguras).

/**
 * Escapa caracteres HTML peligrosos para prevenir ataques de Cross-Site Scripting (XSS).
 * @param {any} str - Texto a escapar
 * @returns {string} Texto seguro para insertar en innerHTML o atributos
 */
export function escHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str).replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

/**
 * Alias corto para compatibilidad con módulos existentes
 */
export const esc = escHtml;

/**
 * Sanitiza una URL para prevenir inyecciones de esquemas javascript:, data:, vbscript:
 * @param {string} url - URL a validar
 * @param {string} fallback - URL de respaldo si es inválida
 * @returns {string} URL segura
 */
export function sanitizeUrl(url, fallback = '#') {
  if (!url || typeof url !== 'string') return fallback;
  const clean = url.trim();
  const lower = clean.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:text/html')
  ) {
    console.warn('[Seguridad] Intento de URL no segura bloqueado:', url);
    return fallback;
  }
  return clean;
}

/**
 * Normaliza y limpia códigos de registro o IDs alfanuméricos.
 * @param {string} raw - Código sin procesar
 * @returns {string} Código seguro alfanumérico en mayúsculas
 */
export function sanitizeCodigo(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .substring(0, 60);
}

/**
 * Sanitiza nombres de archivos para prevenir ataques de Path Traversal (../)
 * @param {string} name - Nombre de archivo original
 * @returns {string} Nombre limpio
 */
export function sanitizeFilename(name) {
  return String(name || 'archivo')
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/\.\./g, '_')
    .trim()
    .substring(0, 100);
}
