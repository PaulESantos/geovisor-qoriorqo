import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import './style.css';
import './styles/ui-enhancements.css';
import { setupUI } from './ui.js';
import { getSession } from './auth.js';

// Estado global de la aplicación
export const state = {
  map: null,
  scene: null,
  camera: null,
  renderer: null,
  models: [],
  origin: [-71.679378, -13.675764, 0], // Coord IFC nativas (lon, lat, alt) Andahuaylillas
  rotation: 0,     // Sin rotación — orientación original del IFC
  scale: 1,        // Escala 1:1 en metros reales
  pickMode: false,
  wireframe: false,
  xray: false,
  opacity: 1,   // opacidad del slider (1 = opacidad nativa del IFC)
  edges: false  // copia FIEL del IFC (igual que ThatOpen): sin aristas por defecto; el toggle las activa
};

const mapStyle = {
  version: 8,
  glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
  sources: {
    basemap: {
      type: 'raster',
      tiles: ['https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}'],
      tileSize: 256,
      maxzoom: 20
    }
  },
  layers: [
    {
      id: 'basemap-layer',
      type: 'raster',
      source: 'basemap',
      minzoom: 0,
      maxzoom: 22,
      paint: {
        'raster-saturation': -0.35,
        'raster-contrast': -0.04
      }
    }
  ]
};

state.map = new maplibregl.Map({
  container: 'map',
  style: mapStyle,
  center: [state.origin[0], state.origin[1]], // Centra en el IFC automáticamente
  zoom: 17,
  pitch: 60,
  maxPitch: 85,
  bearing: 0,
  // v5: el antialias vive dentro de canvasContextAttributes
  canvasContextAttributes: { antialias: true }
});

state.map.addControl(new maplibregl.ScaleControl({ maxWidth: 110, unit: 'metric' }), 'bottom-left');

const sbCoordsEl = document.getElementById('sb-coords');
const sbZoomEl = document.getElementById('sb-zoom');

state.map.on('load', () => {
  document.getElementById('sb-status').innerText = 'Mapa listo';
  if (sbCoordsEl) {
    sbCoordsEl.textContent = `Lat: ${state.origin[1].toFixed(5)} | Lon: ${state.origin[0].toFixed(5)}`;
  }
  if (sbZoomEl) {
    sbZoomEl.textContent = `Zoom: ${state.map.getZoom().toFixed(1)}`;
  }
  setupUI(state);

  let adminPanelsLoaded = false;
  let adminPanelsPromise = null;
  const ensureAdminPanels = async () => {
    if (adminPanelsLoaded) return;
    if (!adminPanelsPromise) {
      adminPanelsPromise = Promise.all([
        import('./upload-panel.js'),
        import('./geojson-modal.js'),
        import('./ifc-manager.js'),
      ]).then(([up, geo, mgr]) => {
        up.setupUploadPanel(state);
        geo.setupGeojsonModal(state);
        mgr.setupIfcManager(state);
        adminPanelsLoaded = true;
      }).catch((err) => {
        adminPanelsPromise = null;
        console.warn('[Admin] Error cargando paneles bajo demanda:', err);
      });
    }
    return adminPanelsPromise;
  };

  if (getSession()) {
    ensureAdminPanels();
  }
  window.addEventListener('bim-auth-changed', () => {
    if (getSession()) ensureAdminPanels();
  });

  // ── Niebla atmosférica sutil (profundidad de horizonte, estilo ThatOpen)
  try {
    state.map.setFog({
      color: 'rgba(210,228,244,0.75)',
      'high-color': 'rgba(70,120,190,0.20)',
      'horizon-blend': 0.12,
      range: [1.5, 9]
    });
  } catch (e) { /* fog opcional */ }

  // ── Brújula de norte (rota con el mapa; clic = restaurar norte) ───────────
  try {
    const compass = document.createElement('div');
    compass.id = 'north-compass';
    compass.title = 'Restaurar norte';
    compass.innerHTML = `
      <svg viewBox="0 0 40 40">
        <circle cx="20" cy="20" r="17" fill="rgba(15,23,42,0.72)" stroke="rgba(255,255,255,0.35)"/>
        <path d="M20 7 L24.5 21 L20 18 L15.5 21 Z" fill="#e74c3c"/>
        <path d="M20 33 L15.5 19 L20 22 L24.5 19 Z" fill="#ecf0f5"/>
      </svg>`;
    document.getElementById('map').appendChild(compass);
    const updCompass = () => {
      compass.style.transform = `rotate(${-state.map.getBearing()}deg)`;
    };
    state.map.on('rotate', updCompass);
    updCompass();
    compass.addEventListener('click', () => state.map.easeTo({ bearing: 0, duration: 700 }));
  } catch (e) { /* brújula decorativa opcional */ }

  // ── Herramientas de navegación inteligente ────────────────────────────────
  try {
    const tools = document.createElement('div');
    tools.id = 'map-tools';

    const mkBtn = (title, svg) => {
      const b = document.createElement('button');
      b.className = 'map-tool-btn';
      b.title = title;
      b.setAttribute('aria-label', title);
      b.innerHTML = svg;
      return b;
    };

    // ⛶ Pantalla Completa: Amplía / agranda el visor todo entero en la pantalla
    const btnFullscreen = mkBtn('Pantalla completa (Agrandar visor)',
      `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <polyline points="15 3 21 3 21 9"/>
        <polyline points="9 21 3 21 3 15"/>
        <line x1="21" y1="3" x2="14" y2="10"/>
        <line x1="3" y1="21" x2="10" y2="14"/>
      </svg>`);

    const updateFullscreenIcon = () => {
      if (document.fullscreenElement) {
        btnFullscreen.title = 'Salir de pantalla completa';
        btnFullscreen.setAttribute('aria-label', 'Salir de pantalla completa');
        btnFullscreen.innerHTML = `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="4 14 10 14 10 20"/>
            <polyline points="20 10 14 10 14 4"/>
            <line x1="14" y1="10" x2="21" y2="3"/>
            <line x1="3" y1="21" x2="10" y2="14"/>
          </svg>`;
      } else {
        btnFullscreen.title = 'Pantalla completa (Agrandar visor)';
        btnFullscreen.setAttribute('aria-label', 'Pantalla completa (Agrandar visor)');
        btnFullscreen.innerHTML = `
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="15 3 21 3 21 9"/>
            <polyline points="9 21 3 21 3 15"/>
            <line x1="21" y1="3" x2="14" y2="10"/>
            <line x1="3" y1="21" x2="10" y2="14"/>
          </svg>`;
      }
    };

    btnFullscreen.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });

    document.addEventListener('fullscreenchange', updateFullscreenIcon);

    tools.appendChild(btnFullscreen);
    document.getElementById('map').appendChild(tools);
  } catch (e) { /* herramientas opcionales */ }
});

let coordsRafPending = false;
let lastLngLat = null;

state.map.on('mousemove', (e) => {
  lastLngLat = e.lngLat;
  if (coordsRafPending || !sbCoordsEl) return;
  coordsRafPending = true;
  requestAnimationFrame(() => {
    coordsRafPending = false;
    if (lastLngLat && sbCoordsEl) {
      sbCoordsEl.textContent = `Lat: ${lastLngLat.lat.toFixed(5)} | Lon: ${lastLngLat.lng.toFixed(5)}`;
    }
  });
});

state.map.on('zoom', () => {
  if (sbZoomEl) sbZoomEl.textContent = `Zoom: ${state.map.getZoom().toFixed(1)}`;
});
