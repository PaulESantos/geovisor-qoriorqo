import { setFichas } from './fichas-loader.js';
import { authFetch } from './auth.js';
import { BASE } from './env.js';

// ── Histórico por año (botones) ──────────────────────────────────────────
// Por defecto se muestra el año más reciente ("Actual"). Al pulsar un botón
// de año pasado, se piden al servidor las versiones de catálogo y fichas tal
// como existían ese año (reconstrucción "point-in-time") y se reemplazan en
// la UI, sin perder los modelos que ya estén cargados en la escena 3D.
//
// Si el servidor de subida no está corriendo, la barra de botones simplemente
// no aparece — la app sigue funcionando normal con los datos estáticos actuales.

export async function setupHistorico(state) {
  const bar = document.getElementById('historico-anios-bar');
  const botonesWrap = document.getElementById('historico-anios-botones');
  const banner = document.getElementById('historico-banner');
  const bannerText = document.getElementById('historico-banner-text');
  const btnVolver = document.getElementById('btn-historico-volver');
  if (!bar || !botonesWrap) return;

  let anios = [];
  try {
    const res = await fetch(BASE + '/api/anios');
    if (!res.ok) throw new Error('sin servidor de histórico');
    anios = await res.json();
  } catch {
    // Sin servidor de subida corriendo: ocultar la barra, no romper la app.
    bar.classList.add('hidden');
    return;
  }

  if (!anios.length) return;
  const anioActual = anios[0]; // el más reciente
  let anioSeleccionado = anioActual;

  function renderBotones() {
    botonesWrap.innerHTML = anios
      .map((y) => {
        const activo = y === anioSeleccionado ? ' activo' : '';
        const label = y === anioActual ? `${y}` : `${y}`;
        return `<button type="button" class="btn-anio${activo}" data-anio="${y}">${label}</button>`;
      })
      .join('');
  }

  async function mostrarAnio(anio) {
    anio = Number(anio);
    const esActual = anio === anioActual;
    anioSeleccionado = anio;
    renderBotones();

    try {
      const [fichasRes, catalogoRes] = await Promise.all([
        authFetch(BASE + `/api/fichas?anio=${anio}`),
        authFetch(BASE + `/api/catalogo?anio=${anio}`)
      ]);
      const fichasGeojson = await fichasRes.json();
      const catalogo = await catalogoRes.json();

      setFichas(fichasGeojson);
      state.setHistoricalCatalog?.(catalogo);

      // Actualizar dinámicamente los puntos en el mapa 3D para el año seleccionado
      if (state.map?.getSource('encuestas')) {
        state.map.getSource('encuestas').setData(fichasGeojson);
      }
      state.cachedFichasGeoJSON = fichasGeojson;

      if (esActual) {
        banner.classList.add('hidden');
      } else {
        bannerText.textContent = `Viendo el histórico de ${anio} · ${fichasGeojson.features?.length || 0} ficha(s) registradas`;
        banner.classList.remove('hidden');
      }
    } catch (err) {
      console.warn('[Histórico] No se pudo cargar el año', anio, err);
    }
  }

  renderBotones();
  bar.classList.remove('hidden');

  botonesWrap.addEventListener('click', (e) => {
    const btn = e.target.closest('.btn-anio');
    if (!btn) return;
    mostrarAnio(btn.dataset.anio);
  });

  btnVolver?.addEventListener('click', () => mostrarAnio(anioActual));
}
