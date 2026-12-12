// ── Configuración dinámica de base URL para despliegue sub-path ───────────────
// Detecta automáticamente si está corriendo en:
// - /geovisor/ (Servidor de producción Webempresa: https://grupoqoriorqo.org/geovisor/)
// - /bim/ (Entorno local o subruta de desarrollo)
// - / (Raíz de dominio o subdominio dedicado)

export const BASE = (() => {
  if (typeof window !== 'undefined' && window.location && window.location.pathname) {
    const p = window.location.pathname;
    if (p.includes('/geovisor')) return '/geovisor';
    if (p.includes('/bim')) return '/bim';
  }
  const meta = (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
  return meta === '.' ? '' : meta;
})();
