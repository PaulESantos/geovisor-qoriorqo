import { setupIFCLoader, disposeThreeGroup } from './ifc-loader.js';
import { setupAuthUI } from './auth-ui.js';
import { setupPuntos } from './puntos.js';
import { setupSimbologia } from './simbologia.js';
import { getSession, isAdmin } from './auth.js';
import { BASE } from './env.js';
import { cargarApariencia, guardarApariencia } from './apariencia.js';
import { createBIMLayer, BIM_LAYER_ID } from './bim-layer.js';
import { applyStyleToAllModels, persistStyle, restoreStyle } from './bim-style.js';
import { showToast } from './toast.js';
import { searchEncuestas, getModelosConEncuestas } from './buscador.js';
import { escHtml as esc } from './sanitize.js';
import ifcCatalog from './ifc-models-catalog.json';

export function setupUI(state) {

  // ── Tabs ──────────────────────────────────────────────────────────────────────
  const tabs = document.querySelectorAll('.tab');
  const contents = document.querySelectorAll('.tab-content');
  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      tabs.forEach(t => t.classList.remove('active'));
      contents.forEach(c => c.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById('content-' + tab.dataset.tab).classList.add('active');
    });
  });

  // ── Sidebar Collapse ──────────────────────────────────────────────────
  const sidebar = document.getElementById('sidebar');
  const overlay = document.getElementById('sidebar-overlay');
  const appEl = document.getElementById('app');

  const isMobileDrawer = () => window.innerWidth <= 768;

  function syncAppSidebarClass() {
    if (appEl && sidebar) {
      appEl.classList.toggle('sidebar-open', !sidebar.classList.contains('collapsed'));
    }
  }
  syncAppSidebarClass();

  function openSidebar() {
    sidebar.classList.remove('collapsed');
    if (isMobileDrawer() && overlay) overlay.classList.add('active');
    syncAppSidebarClass();
  }

  function closeSidebar() {
    sidebar.classList.add('collapsed');
    if (overlay) overlay.classList.remove('active');
    syncAppSidebarClass();
  }

  document.getElementById('btn-collapse-sidebar')?.addEventListener('click', closeSidebar);
  document.getElementById('btn-toggle-sidebar')?.addEventListener('click', () => {
    if (sidebar.classList.contains('collapsed')) {
      openSidebar();
    } else {
      closeSidebar();
    }
  });

  if (overlay) {
    overlay.addEventListener('click', closeSidebar);
  }

  window.addEventListener('resize', () => {
    if (!isMobileDrawer() && overlay) overlay.classList.remove('active');
  }, { passive: true });

  // ── 3D/2D Toggle ──────────────────────────────────────────────────────────────
  let is3D = true;
  const cubicEase = (t) => t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;

  document.getElementById('btn-toggle-3d')?.addEventListener('click', () => {
    is3D = !is3D;
    state.map.easeTo({
      pitch: is3D ? 65 : 0,
      bearing: is3D ? -15 : 0,
      duration: 1500,
      easing: cubicEase
    });
    const label = document.getElementById('btn-3d-label');
    if (label) label.innerText = is3D ? '3D' : '2D';
    showToast(is3D ? '📐 Perspectiva 3D activada' : '🗺️ Vista ortogonal 2D');
  });

  // ── Fly Home (Centrar en la ciudad de Andahuaylillas) ───────────────────────────
  document.getElementById('btn-fly-home')?.addEventListener('click', () => {
    state.map.flyTo({
      center: [-71.679378, -13.675764],
      zoom: 16.2,
      pitch: is3D ? 45 : 0,
      bearing: 0,
      duration: 1500,
      essential: true
    });
    showToast('🏛️ Vista general de Andahuaylillas', 'info');
  });

  // ── Map Styles (apariencia global: por defecto Calles) ────────────────────────
  const styleBtns = document.querySelectorAll('.map-style-card');
  const GOOGLE_TILES = {
    satellite: 'https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
    streets:   'https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}',
    topo:      'https://mt1.google.com/vt/lyrs=p&x={x}&y={y}&z={z}'
  };
  let currentBaseStyle = 'streets';

  const marcarBotonBase = (style) => {
    styleBtns.forEach(b => b.classList.toggle('active', b.dataset.style === style));
  };

  function applyBaseTiles() {
    const src = state.map.getSource('basemap');
    if (!src) return;
    if (currentBaseStyle === 'white') {
      state.map.setPaintProperty('basemap-layer', 'raster-opacity', 0);
      return;
    }
    src.setTiles([GOOGLE_TILES[currentBaseStyle]]);
    state.map.setPaintProperty('basemap-layer', 'raster-opacity',
      parseFloat(document.getElementById('basemap-opacity')?.value || 1));
    const isStreets = currentBaseStyle === 'streets';
    try {
      state.map.setPaintProperty('basemap-layer', 'raster-saturation', isStreets ? -0.35 : 0);
      state.map.setPaintProperty('basemap-layer', 'raster-contrast', isStreets ? -0.04 : 0);
    } catch (_) {}
  }

  function setBaseStyle(style) {
    if (style !== 'white' && !GOOGLE_TILES[style]) style = 'streets';
    currentBaseStyle = style;
    marcarBotonBase(style);
    applyBaseTiles();
  }

  styleBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      setBaseStyle(btn.dataset.style);
      // Solo el administrador publica el mapa base para todo el público
      if (isAdmin()) {
        guardarApariencia({ basemap: currentBaseStyle }).catch(() => {});
      }
    });
  });

  // ── Restaurar estilo persistido (aristas · wireframe · X-ray · opacidad) ──────
  // El usuario espera que su estilo sobreviva a las recargas y a la carga de
  // modelos nuevos: aquí se recupera y se refleja en los controles.
  restoreStyle(state);
  document.getElementById('toggle-wireframe')?.classList.toggle('active', !!state.wireframe);
  document.getElementById('toggle-transparent')?.classList.toggle('active', !!state.xray);

  // ── Aristas Toggle ────────────────────────────────────────────────────────────
  const toggleEdgesRow = document.getElementById('toggle-edges-row');
  const toggleEdgesKnob = document.getElementById('toggle-edges');
  if (toggleEdgesRow) {
    toggleEdgesKnob?.classList.toggle('active', state.edges !== false);
    toggleEdgesRow.addEventListener('click', (e) => {
      e.preventDefault();
      state.edges = !(state.edges !== false);
      toggleEdgesKnob?.classList.toggle('active', state.edges);
      applyStyleToAllModels(state);
      persistStyle(state);
      if (state.requestRepaint) state.requestRepaint();
      state.map.triggerRepaint();
    });
  }

  // ── Wireframe Toggle ──────────────────────────────────────────────────────────
  const toggleWireframeRow = document.getElementById('toggle-wireframe-row');
  const toggleWireframeKnob = document.getElementById('toggle-wireframe');
  if (toggleWireframeRow) {
    toggleWireframeRow.addEventListener('click', (e) => {
      e.preventDefault();
      state.wireframe = !state.wireframe;
      toggleWireframeKnob?.classList.toggle('active', state.wireframe);
      applyStyleToAllModels(state);
      persistStyle(state);
      if (state.requestRepaint) state.requestRepaint();
      state.map.triggerRepaint();
    });
  }

  // ── Transparencia Toggle ──────────────────────────────────────────────────────
  const toggleTransparentRow = document.getElementById('toggle-transparent-row');
  const toggleTransparentKnob = document.getElementById('toggle-transparent');
  if (toggleTransparentRow) {
    toggleTransparentRow.addEventListener('click', (e) => {
      e.preventDefault();
      state.xray = !state.xray;
      toggleTransparentKnob?.classList.toggle('active', state.xray);
      applyStyleToAllModels(state);
      persistStyle(state);
      if (state.requestRepaint) state.requestRepaint();
      state.map.triggerRepaint();
    });
  }

  // ── Opacidad Slider ───────────────────────────────────────────────────────────
  const opacitySlider = document.getElementById('opacity-slider');
  const opacityLabel = document.getElementById('opacity-value');
  // Reflejar el valor restaurado (o el del HTML) en slider y etiqueta
  if (opacitySlider) {
    const inicial = (typeof state.opacity === 'number' && state.opacity > 0)
      ? state.opacity
      : (parseFloat(opacitySlider.value) || 1);
    opacitySlider.value = String(inicial);
    if (opacityLabel) opacityLabel.innerText = `${Math.round(inicial * 100)}%`;
  }
  opacitySlider?.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    if (opacityLabel) opacityLabel.innerText = `${Math.round(val * 100)}%`;
    state.opacity = Number.isFinite(val) ? val : 1;
    // Mientras X-ray esté activo manda el 0.35; al apagarlo mandará el slider.
    applyStyleToAllModels(state);
    if (state.requestRepaint) state.requestRepaint();
    state.map.triggerRepaint();
  });
  opacitySlider?.addEventListener('change', () => persistStyle(state));

  // ── Renderizado y Gestión del Catálogo de Modelos IFC ─────────────────────────
  let activeFilter = 'all';
  let searchQuery = '';
  // Catálogo empaquetado SIN archivados: mientras responde el servidor ya se
  // muestran solo modelos activos (luego lo reemplaza /api/catalogo).
  let activeCatalog = ifcCatalog.filter(e => e?.estado !== 'archivado');

  function catalogEntryKey(entry) {
    return String(entry?.codigoRegistro || entry?.src || entry?.file || entry?.name || '').trim();
  }

  function getModelGroup(entry) {
    const key = catalogEntryKey(entry);
    if (!key) return null;
    return state.models.find(g =>
      g.userData?.srcKey === key ||
      (entry.codigoRegistro && g.userData?.codigoRegistro === entry.codigoRegistro) ||
      (entry.file && g.userData?.file === entry.file) ||
      (entry.src && (g.userData?.src === entry.src || g.userData?.srcKey === entry.src))
    ) || null;
  }

  function isModelLoaded(entry) {
    if (typeof entry === 'string') {
      return state.models.some(m => m.name === entry || m.userData?.file === entry);
    }
    return !!getModelGroup(entry);
  }

  function buildLoadedModelsIndex() {
    const map = new Map();
    for (const g of state.models) {
      const ud = g.userData || {};
      if (ud.srcKey) map.set(ud.srcKey, g);
      if (ud.codigoRegistro) map.set(ud.codigoRegistro, g);
      if (ud.file) map.set(ud.file, g);
      if (ud.src) map.set(ud.src, g);
    }
    return map;
  }

  function findInModelsIndex(index, entry) {
    const key = catalogEntryKey(entry);
    return (
      (key && index.get(key)) ||
      (entry.codigoRegistro && index.get(entry.codigoRegistro)) ||
      (entry.file && index.get(entry.file)) ||
      (entry.src && index.get(entry.src)) ||
      null
    );
  }

  function syncCatalogCard(card, entry, modelsIndex = null) {
    if (!card || !entry) return;
    const key = catalogEntryKey(entry);
    const group = modelsIndex ? findInModelsIndex(modelsIndex, entry) : getModelGroup(entry);
    const loading = !!state.ifcLoadingKeys?.has(key);
    const failed = !!state.ifcFailedKeys?.has(key);
    const visible = !!group && group.visible !== false;
    const checkbox = card.querySelector('.catalog-card-checkbox');
    const status = card.querySelector('.catalog-card-state');

    card.classList.toggle('is-loaded', !!group);
    card.classList.toggle('is-hidden-model', !!group && !visible);
    card.classList.toggle('is-loading', loading);
    card.classList.toggle('is-failed', !group && failed);

    if (checkbox) {
      checkbox.checked = visible;
      checkbox.indeterminate = loading;
      checkbox.disabled = loading;
      checkbox.title = loading
        ? `Cargando ${entry.name}…`
        : group
          ? (visible ? `Ocultar ${entry.name}` : `Mostrar ${entry.name}`)
          : failed
            ? `Reintentar ${entry.name}`
            : `Cargar ${entry.name}`;
    }
    if (status) {
      status.textContent = loading ? 'Cargando…' : group ? (visible ? 'Visible' : 'Oculto') : failed ? 'No disponible' : 'Pendiente';
    }
  }

  function syncCatalogStates() {
    const modelsIndex = buildLoadedModelsIndex();
    document.querySelectorAll('.catalog-card').forEach(card => {
      if (card.__entry) syncCatalogCard(card, card.__entry, modelsIndex);
    });
    updateConjuntoUI();
  }

  function renderCatalogList() {
    const listContainer = document.getElementById('demo-files-list');
    if (!listContainer) return;

    const filtered = activeCatalog.filter(item => {
      const matchCat = activeFilter === 'all' || item.group === activeFilter;
      const matchSearch = !searchQuery ||
        item.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.file.toLowerCase().includes(searchQuery.toLowerCase()) ||
        item.category.toLowerCase().includes(searchQuery.toLowerCase());
      return matchCat && matchSearch;
    });

    const countLabel = document.getElementById('catalog-filtered-count');
    if (countLabel) countLabel.innerText = `${filtered.length} de ${activeCatalog.length}`;

    if (filtered.length === 0) {
      listContainer.innerHTML = `
        <div class="empty-hint" style="padding:1rem 0;">
          <span>No se encontraron modelos con "${searchQuery}"</span>
        </div>
      `;
      return;
    }

    const modelsIndex = buildLoadedModelsIndex();
    const frag = document.createDocumentFragment();
    filtered.forEach(entry => {
      const card = document.createElement('div');
      card.className = 'catalog-card';
      card.dataset.src = entry.src;
      card.dataset.name = entry.name;
      card.dataset.file = entry.file;
      card.dataset.key = catalogEntryKey(entry);
      card.__entry = entry;

      card.innerHTML = `
        <label class="catalog-card-check" onclick="event.stopPropagation()">
          <input type="checkbox" class="catalog-card-checkbox" aria-label="Mostrar u ocultar ${esc(entry.name)}" />
          <span class="catalog-card-spinner" aria-hidden="true"></span>
        </label>
        <div class="catalog-card-info">
          <div class="catalog-card-header">
            <span class="catalog-card-name" title="${esc(entry.name)}">${esc(entry.name)}</span>
            <span class="catalog-card-state">Pendiente</span>
          </div>
          <div class="catalog-card-meta">
            <span class="catalog-card-file mono">${esc(entry.file)}</span>
            <span class="catalog-card-dot">·</span>
            <span class="catalog-card-size">${entry.sizeMB} MB</span>
            <span class="catalog-card-badge ${esc(entry.group)}">${esc(entry.category)}</span>
          </div>
        </div>
      `;

      const checkbox = card.querySelector('.catalog-card-checkbox');
      checkbox?.addEventListener('change', () => {
        const group = getModelGroup(entry);
        if (checkbox.checked) {
          if (group) {
            group.visible = true;
          } else {
            state.loadBatch?.([entry], { fit: false, silent: true });
          }
        } else if (group) {
          group.visible = false;
        }
        state.map?.triggerRepaint();
        syncCatalogStates();
        updateUIStats({ skipCatalogSync: true });
      });

      syncCatalogCard(card, entry, modelsIndex);
      frag.appendChild(card);
    });
    listContainer.replaceChildren(frag);
  }

  // ── Conjunto 3D: check maestro, progreso y visibilidad ──────────────────────
  const conjuntoChk = document.getElementById('chk-conjunto-3d');
  const conjuntoStatus = document.getElementById('conjunto-status');
  const conjuntoProgress = document.getElementById('conjunto-progress');
  const conjuntoProgressBar = document.getElementById('conjunto-progress-bar');
  const btnStopConjunto = document.getElementById('btn-stop-conjunto');
  let conjuntoUserVisible = true;

  function loadableCatalogEntries() {
    const failed = state.ifcFailedKeys || new Set();
    return activeCatalog.filter(entry => {
      if (!entry?.src || String(entry.src).includes('undefined')) return false;
      return !failed.has(catalogEntryKey(entry));
    });
  }

  function updateConjuntoUI(detail = null) {
    if (!conjuntoChk) return;
    const progress = detail || state.ifcProgress || {};
    const running = !!(progress.running || state.ifcLoadingKeys?.size);
    const entries = loadableCatalogEntries();
    const loadedEntries = entries.filter(isModelLoaded);
    const visibleCount = loadedEntries.filter(e => getModelGroup(e)?.visible !== false).length;
    const total = entries.length;
    const done = progress.done || 0;
    const totalProgress = progress.total || 0;
    const percent = totalProgress ? Math.min(100, Math.round((done / totalProgress) * 100)) : 0;

    if (running) {
      conjuntoChk.checked = conjuntoUserVisible;
      conjuntoChk.indeterminate = conjuntoUserVisible;
      conjuntoChk.disabled = false;
      if (conjuntoStatus) {
        conjuntoStatus.textContent = totalProgress
          ? `Cargando ${Math.min(done + 1, totalProgress)}/${totalProgress}${progress.current ? ' · ' + progress.current : ''}`
          : 'Preparando carga…';
      }
      conjuntoProgress?.classList.remove('hidden');
      if (conjuntoProgressBar) conjuntoProgressBar.style.width = `${Math.max(4, percent)}%`;
      btnStopConjunto?.classList.remove('hidden');
      const sb = document.getElementById('sb-status');
      if (sb && totalProgress) sb.innerText = `Conjunto 3D: ${done}/${totalProgress}`;
    } else {
      conjuntoChk.disabled = false;
      conjuntoChk.checked = conjuntoUserVisible && (loadedEntries.length > 0 ? visibleCount === loadedEntries.length : true);
      conjuntoChk.indeterminate = conjuntoUserVisible && loadedEntries.length > 0 && (visibleCount < loadedEntries.length || loadedEntries.length < total);
      if (conjuntoStatus) {
        const failed = state.ifcFailedKeys?.size || 0;
        if (!loadedEntries.length) {
          conjuntoStatus.textContent = failed
            ? `${failed} modelo(s) no disponible(s)`
            : (conjuntoUserVisible ? 'Preparando carga automática…' : 'Conjunto oculto');
        } else {
          conjuntoStatus.textContent = `${visibleCount} de ${total} visibles${failed ? ` · ${failed} no disponible(s)` : ''}`;
        }
      }
      conjuntoProgress?.classList.add('hidden');
      if (conjuntoProgressBar) conjuntoProgressBar.style.width = '0%';
      btnStopConjunto?.classList.add('hidden');
      const sb = document.getElementById('sb-status');
      if (sb && loadedEntries.length) sb.innerText = `Conjunto 3D: ${loadedEntries.length} modelos`;
    }

    const badge = document.getElementById('catalog-total-badge');
    if (badge) badge.textContent = `${total || activeCatalog.length} IFCs`;
  }

  window.addEventListener('bim-ifc-progress', (e) => updateConjuntoUI(e.detail));

  conjuntoChk?.addEventListener('change', () => {
    conjuntoUserVisible = conjuntoChk.checked;
    if (conjuntoChk.checked) {
      state.conjuntoAutoloadCancelled = false;
      state.setConjuntoVisible?.(true);
      const missing = activeCatalog.filter(entry =>
        entry?.src && !String(entry.src).includes('undefined') &&
        !isModelLoaded(entry) && !state.ifcFailedKeys?.has(catalogEntryKey(entry))
      );
      if (missing.length) state.loadBatch?.(missing, { fit: false, silent: true });
    } else {
      if (state.ifcProgress?.running) state.stopBatchLoad?.();
      state.conjuntoAutoloadCancelled = true;
      state.setConjuntoVisible?.(false);
    }
    syncCatalogStates();
    updateUIStats({ skipCatalogSync: true });
  });

  btnStopConjunto?.addEventListener('click', () => state.stopBatchLoad?.());
  document.getElementById('btn-fit-conjunto')?.addEventListener('click', () => state.fitToConjunto?.());


  // ── Botones de Carga Masiva (Batch) ───────────────────────────────────────────
  document.getElementById('btn-load-all-ifc')?.addEventListener('click', () => {
    if (state.loadBatch) {
      const entries = activeCatalog.filter(e => e?.src && !String(e.src).includes('undefined'));
      state.loadBatch(entries, { fit: true });
    }
  });

  document.getElementById('btn-load-manzanas')?.addEventListener('click', () => {
    const manzanas = activeCatalog.filter(i => i.group === 'manzanas');
    if (state.loadBatch) state.loadBatch(manzanas, { fit: true });
  });

  document.getElementById('btn-load-zonas')?.addEventListener('click', () => {
    const zonas = activeCatalog.filter(i => i.group === 'zonas');
    if (state.loadBatch) state.loadBatch(zonas, { fit: true });
  });

  document.getElementById('btn-load-modulos')?.addEventListener('click', () => {
    const modulos = activeCatalog.filter(i => i.group === 'modulos');
    if (state.loadBatch) state.loadBatch(modulos, { fit: true });
  });

  function updateCatalogCounts() {
    const n = activeCatalog.length;
    const badge = document.getElementById('catalog-total-badge');
    if (badge) badge.textContent = `${n} IFCs`;
    const btnLabel = document.getElementById('btn-load-all-label');
    if (btnLabel) btnLabel.textContent = `Cargar Todos (${n})`;
    const mz = activeCatalog.filter(i => i.group === 'manzanas').length;
    const zn = activeCatalog.filter(i => i.group === 'zonas').length;
    const md = activeCatalog.filter(i => i.group === 'modulos').length;
    const btnMz = document.getElementById('btn-load-manzanas');
    const btnZn = document.getElementById('btn-load-zonas');
    const btnMd = document.getElementById('btn-load-modulos');
    if (btnMz) btnMz.textContent = `Manzanas`;
    if (btnZn) btnZn.textContent = `Zonas`;
    if (btnMd) btnMd.textContent = `Módulos`;
    // Si un grupo no tiene modelos visibles en el catálogo, se desactiva su
    // botón (evita "Módulos (0)" que al pulsarlo no hace nada).
    if (btnMz) {
      btnMz.disabled = mz === 0;
      btnMz.style.display = mz === 0 ? 'none' : '';
      btnMz.title = mz ? `Cargar Manzanas A-Z+ (${mz})` : 'Sin manzanas en el catálogo';
    }
    if (btnZn) {
      btnZn.disabled = zn === 0;
      btnZn.style.display = zn === 0 ? 'none' : '';
      btnZn.title = zn ? `Cargar Zonas Z1-Z37 (${zn})` : 'Sin zonas en el catálogo';
    }
    if (btnMd) {
      btnMd.disabled = md === 0;
      btnMd.style.display = md === 0 ? 'none' : '';
      btnMd.title = md ? `Cargar Módulos (${md})` : 'Sin módulos en el catálogo';
    }
    // Si un grupo quedó vacío (p. ej. se eliminaron las zonas del servidor),
    // su píldora de filtro se oculta para no mostrar una lista siempre vacía.
    const pillZonas = document.querySelector('.catalog-filter-pill[data-filter="zonas"]');
    if (pillZonas) {
      const ocultar = zn === 0;
      pillZonas.style.display = ocultar ? 'none' : '';
      if (ocultar && activeFilter === 'zonas') {
        activeFilter = 'all';
        document.querySelectorAll('.catalog-filter-pill').forEach(p => {
          p.classList.toggle('active', p.dataset.filter === 'all');
        });
        renderCatalogList();
      }
    }
    const filtered = document.getElementById('catalog-filtered-count');
    if (filtered) filtered.textContent = `${n} de ${n}`;
  }

  // ── Filtros y Buscador del Catálogo ───────────────────────────────────────────
  const filterPills = document.querySelectorAll('.catalog-filter-pill');
  filterPills.forEach(pill => {
    pill.addEventListener('click', () => {
      filterPills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');
      activeFilter = pill.dataset.filter || 'all';
      renderCatalogList();
    });
  });

  const searchInput = document.getElementById('input-catalog-search');
  let catalogSearchTimer = null;
  searchInput?.addEventListener('input', (e) => {
    searchQuery = e.target.value.trim();
    clearTimeout(catalogSearchTimer);
    catalogSearchTimer = setTimeout(renderCatalogList, 120);
  });

  document.getElementById('btn-clear-search')?.addEventListener('click', () => {
    if (searchInput) {
      searchInput.value = '';
      searchQuery = '';
      renderCatalogList();
    }
  });

  // ── Búsqueda de Encuestas (GeoJSON) ───────────────────────────────────────
  const encSearchInput = document.getElementById('input-element-search');
  const encResults = document.getElementById('element-results');
  const encStats = document.getElementById('element-stats');
  const encTypePills = document.getElementById('element-type-pills');
  let encQuery = '';
  let encFilterModel = null;
  let searchDebounce = null;

  function updateEncStats() {
    const fc = state.geojsonData || state.cachedFichasGeoJSON;
    const visible = fc?.features?.length || 0;
    const total = state.cachedFichasGeoJSON?.features?.length || visible;
    const modelos = getModelosConEncuestas(state);
    if (encStats) {
      encStats.textContent = visible === total
        ? `${total} encuestas en ${modelos.length} modelo(s)`
        : `${visible} de ${total} encuestas · ${modelos.length} modelo(s)`;
    }

    // Pills: modelos con encuestas
    if (encTypePills && total > 0) {
      encTypePills.innerHTML = '<button type="button" class="catalog-filter-pill active" data-modelo="">Todos</button>';
      modelos.forEach(m => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'catalog-filter-pill';
        btn.dataset.modelo = m.id;
        btn.textContent = `Manzana #${m.id} (${m.count})`;
        encTypePills.appendChild(btn);
      });
      encTypePills.querySelectorAll('.catalog-filter-pill').forEach(pill => {
        pill.addEventListener('click', () => {
          encTypePills.querySelectorAll('.catalog-filter-pill').forEach(p => p.classList.remove('active'));
          pill.classList.add('active');
          encFilterModel = pill.dataset.modelo || null;
          runEncSearch();
        });
      });
    }
  }

  function renderEncResults(results) {
    if (!encResults) return;
    if (!results.length) {
      const hint = encQuery.length < 2
        ? 'Escribe al menos 2 caracteres para buscar encuestas'
        : 'No se encontraron encuestas con esa búsqueda';
      encResults.innerHTML = '<div class="empty-hint" style="padding:.5rem 0;font-size:.72rem;">' + hint + '</div>';
      return;
    }

    encResults.innerHTML = '';
    const shown = results.slice(0, 50);
    shown.forEach(r => {
      const row = document.createElement('div');
      row.className = 'element-result';
      const nombre = r.apellidos || r.entrevistado || r.codigo || 'Sin nombre';
      const sub = [r.codigo, r.modelo ? 'Mz#' + r.modelo : '', r.fecha].filter(Boolean).join(' · ');
      row.innerHTML =
        '<div class="element-result-icon">📍</div>' +
        '<div class="element-result-info">' +
          '<div class="element-result-name">' + esc(nombre) + '</div>' +
          '<div class="element-result-meta">' + esc(sub) + (r.descripcion ? ' · ' + esc(r.descripcion.substring(0, 60)) : '') + '</div>' +
        '</div>' +
        '<button class="element-result-zoom" title="Ir al punto" aria-label="Zoom a ' + esc(nombre) + '">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" width="12" height="12"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>' +
        '</button>';

      // Click: volar + abrir popup
      row.addEventListener('click', () => {
        encResults.querySelectorAll('.element-result').forEach(el => el.classList.remove('highlighted'));
        row.classList.add('highlighted');
        state.map.flyTo({ center: [r.lng, r.lat], zoom: 18.5, pitch: 60, duration: 1000 });
        // Abrir popup después del flyTo
        setTimeout(() => {
          if (typeof state._openPuntoPopup === 'function') {
            state._openPuntoPopup(r.feature);
          }
        }, 600);
        showToast('📍 ' + nombre, 'success');
      });

      encResults.appendChild(row);
    });

    if (results.length > 50) {
      const more = document.createElement('div');
      more.className = 'empty-hint';
      more.style.cssText = 'padding:.3rem;font-size:.65rem;text-align:center;';
      more.textContent = '+ ' + (results.length - 50) + ' resultados más';
      encResults.appendChild(more);
    }
  }

  function runEncSearch() {
    if (!encQuery || encQuery.length < 2) {
      renderEncResults([]);
      return;
    }
    const filters = {};
    if (encFilterModel) filters.modelo = encFilterModel;
    const results = searchEncuestas(state, encQuery, filters);
    renderEncResults(results);
  }

  encSearchInput?.addEventListener('input', (e) => {
    encQuery = e.target.value.trim();
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(runEncSearch, 200);
  });

  document.getElementById('btn-clear-element-search')?.addEventListener('click', () => {
    if (encSearchInput) {
      encSearchInput.value = '';
      encQuery = '';
      renderEncResults([]);
    }
  });

  state.refreshEncStats = updateEncStats;

  // ── Lista de modelos cargados ─────────────────────────────────────────────────
  const updateUIStats = (options = {}) => {
    const countEl = document.getElementById('models-count');
    const emptyEl = document.getElementById('models-empty');
    const list    = document.getElementById('models-list');

    if (countEl) countEl.innerText = state.models.length;
    if (emptyEl) emptyEl.classList.toggle('hidden', state.models.length > 0);

    // Sincronizar solo las tarjetas visibles (sin re-renderizar todo el catálogo
    // por cada modelo cargado: con 60 IFC eso reiniciaba scroll y era muy lento).
    if (!options.skipCatalogSync) syncCatalogStates();
    else updateConjuntoUI();

    // Actualizar estadísticas de encuestas
    if (state.refreshEncStats) state.refreshEncStats();

    // Reconstruir lista de modelos
    if (list) {
      list.querySelectorAll('.model-item').forEach(el => el.remove());
      list.querySelector('.btn-clear')?.remove();

      state.models.forEach((group, i) => {
        const item = document.createElement('div');
        item.className = 'model-item';
        item.dataset.index = i;

        const iconEl = document.createElement('div');
        iconEl.className = 'model-item-icon';
        iconEl.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.29 7 12 12 20.71 7"/><line x1="12" y1="22" x2="12" y2="12"/></svg>`;

        const nameEl = document.createElement('span');
        nameEl.className = 'model-item-name';
        nameEl.title = group.name || `Modelo ${i + 1}`;
        nameEl.textContent = group.name || `Modelo ${i + 1}`;

        const actions = document.createElement('div');
        actions.className = 'model-item-actions';

        // Botón visibilidad (eye)
        const visBtn = document.createElement('button');
        visBtn.className = 'model-vis-btn';
        visBtn.title = 'Mostrar / Ocultar';
        visBtn.setAttribute('aria-label', 'Alternar visibilidad');
        visBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`;
        let visible = group.visible !== false;
        visBtn.classList.toggle('hidden-model', !visible);
        visBtn.addEventListener('click', () => {
          visible = !visible;
          group.visible = visible;
          visBtn.classList.toggle('hidden-model', !visible);
          visBtn.title = visible ? 'Ocultar' : 'Mostrar';
          // Al mostrar un modelo, se convierte en el área de trabajo activa
          if (visible) {
            const a = group.userData?.anchor;
            if (a && Number.isFinite(a[0])) {
              state.focusAnchor = [a[0], a[1]];
              state.map.easeTo({ center: [a[0], a[1]], zoom: Math.max(state.map.getZoom(), 17), duration: 900 });
            }
          }
          state.map.triggerRepaint();
          syncCatalogStates();
          updateConjuntoUI();
        });

        // Botón centrar (zoom to layer): vuela a LA UBICACIÓN DEL MODELO,
        // no al ancla global — cada modelo puede estar en un punto distinto.
        const flyBtn = document.createElement('button');
        flyBtn.className = 'model-vis-btn';
        flyBtn.title = 'Zoom al modelo (su ubicación)';
        flyBtn.setAttribute('aria-label', 'Centrar vista');
        flyBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><line x1="22" y1="12" x2="18" y2="12"/><line x1="6" y1="12" x2="2" y2="12"/><line x1="12" y1="6" x2="12" y2="2"/><line x1="12" y1="22" x2="12" y2="18"/></svg>`;
        flyBtn.addEventListener('click', () => {
          // Preferir geoCenter (centroide geométrico real calculado al cargar)
          // sobre anchor (origen IFC que puede ser un punto arbitrario lejos del edificio).
          const gc = group.userData?.geoCenter;
          const a  = group.userData?.anchor;
          const lng = (gc && Number.isFinite(gc[0])) ? gc[0]
                    : (a  && Number.isFinite(a[0]))  ? a[0]
                    : state.origin[0];
          const lat = (gc && Number.isFinite(gc[1])) ? gc[1]
                    : (a  && Number.isFinite(a[1]))  ? a[1]
                    : state.origin[1];
          state.focusAnchor = [lng, lat];
          state.map.flyTo({ center: [lng, lat], zoom: 18.5, pitch: 65, duration: 1200 });
        });

        // Botón eliminar
        const delBtn = document.createElement('button');
        delBtn.className = 'model-del-btn';
        delBtn.title = 'Eliminar modelo';
        delBtn.setAttribute('aria-label', 'Eliminar modelo');
        delBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>`;
        delBtn.addEventListener('click', () => {
          item.style.opacity = '0';
          item.style.transform = 'translateX(8px)';
          item.style.transition = 'opacity .2s, transform .2s';
          setTimeout(() => {
            if (state.scene) state.scene.remove(group);
            disposeThreeGroup(group);
            state.models.splice(i, 1);
            if (state.models.length === 0 && state.map.getLayer(BIM_LAYER_ID)) {
              state.map.removeLayer(BIM_LAYER_ID);
            }
            state.map.triggerRepaint();
            updateUIStats();
            showToast('Modelo eliminado');
          }, 200);
        });

        actions.appendChild(flyBtn);
        actions.appendChild(visBtn);
        actions.appendChild(delBtn);
        item.appendChild(iconEl);
        item.appendChild(nameEl);
        item.appendChild(actions);
        list.appendChild(item);
      });

      // Botón limpiar todos
      if (state.models.length > 0) {
        const clearBtn = document.createElement('button');
        clearBtn.className = 'btn-clear';
        clearBtn.textContent = '✕ Limpiar todos los modelos';
        clearBtn.addEventListener('click', () => {
          if (!confirm('¿Eliminar todos los modelos cargados?')) return;
          state.models.forEach(g => {
            if (state.scene) state.scene.remove(g);
            disposeThreeGroup(g);
          });
          state.models.length = 0;
          if (state.map.getLayer(BIM_LAYER_ID)) state.map.removeLayer(BIM_LAYER_ID);
          state.map.triggerRepaint();
          updateUIStats();
          showToast('Todos los modelos eliminados', 'default');
        });
        list.appendChild(clearBtn);
      }
    }
  };

  // ── Georef ────────────────────────────────────────────────────────────────────
  const pickBanner = document.getElementById('pick-banner');
  const btnPick    = document.getElementById('btn-pick-location');

  btnPick?.addEventListener('click', () => {
    state.pickMode = true;
    pickBanner?.classList.remove('hidden');
    state.map.getCanvas().style.cursor = 'crosshair';
    btnPick.classList.add('active');
  });

  document.getElementById('btn-cancel-pick')?.addEventListener('click', () => {
    state.pickMode = false;
    pickBanner?.classList.add('hidden');
    state.map.getCanvas().style.cursor = '';
    btnPick?.classList.remove('active');
  });

  state.map.on('click', (e) => {
    if (state.pickMode) {
      const latInput = document.getElementById('input-lat');
      const lngInput = document.getElementById('input-lng');
      if (latInput) latInput.value = e.lngLat.lat.toFixed(6);
      if (lngInput) lngInput.value = e.lngLat.lng.toFixed(6);
      state.pickMode = false;
      pickBanner?.classList.add('hidden');
      state.map.getCanvas().style.cursor = '';
      btnPick?.classList.remove('active');
      showToast('📍 Ubicación capturada del mapa', 'success');
    }
  });

  document.getElementById('btn-apply-georef')?.addEventListener('click', () => {
    const lat = parseFloat(document.getElementById('input-lat')?.value);
    const lng = parseFloat(document.getElementById('input-lng')?.value);
    const alt = parseFloat(document.getElementById('input-alt')?.value) || 0;
    const rot = parseFloat(document.getElementById('input-rotation')?.value) || 0;
    const scl = parseFloat(document.getElementById('input-scale')?.value) || 1;

    if (isNaN(lat) || isNaN(lng)) {
      showToast('⚠️ Coordenadas inválidas', 'error');
      return;
    }

    state.origin   = [lng, lat, alt];
    state.rotation = rot;
    state.scale    = scl;
    state.map.triggerRepaint();
    showToast('✅ Georreferenciación aplicada', 'success');
  });

  // ── Sync sliders con inputs numéricos ────────────────────────────────────────
  const syncInputs = (inputId, sliderId) => {
    const inp = document.getElementById(inputId);
    const sld = document.getElementById(sliderId);
    if (!inp || !sld) return;
    inp.addEventListener('input', () => { sld.value = inp.value; });
    sld.addEventListener('input', () => { inp.value = sld.value; });
  };
  syncInputs('input-rotation', 'slider-rotation');
  syncInputs('input-scale', 'slider-scale');

  // ── Apariencia global: mapa base + transparencia (publicada por el admin) ───
  const basemapSlider = document.getElementById('basemap-opacity');
  const basemapValue = document.getElementById('basemap-opacity-value');
  const applyBasemapOpacity = (val) => {
    try { state.map.setPaintProperty('basemap-layer', 'raster-opacity', val); } catch (e) {}
    if (basemapValue) basemapValue.innerText = `${Math.round(val * 100)}%`;
  };

  let guardarOpacidadTimer = null;
  if (basemapSlider) {
    basemapSlider.addEventListener('input', (e) => {
      const v = parseFloat(e.target.value);
      applyBasemapOpacity(v);
      localStorage.setItem('bim_basemap_opacity', String(v));
      // Solo el administrador publica la transparencia para todo el público
      if (isAdmin()) {
        clearTimeout(guardarOpacidadTimer);
        guardarOpacidadTimer = setTimeout(() => guardarApariencia({ basemapOpacity: v }).catch(() => {}), 600);
      }
    });
  }

  // Cargar la apariencia publicada (servidor → caché local) y aplicarla
  cargarApariencia().then(cfg => {
    const aplicar = () => {
      setBaseStyle(cfg.basemap || 'streets');
      if (basemapSlider && Number.isFinite(cfg.basemapOpacity)) {
        basemapSlider.value = String(cfg.basemapOpacity);
        applyBasemapOpacity(cfg.basemapOpacity);
      }
      applyBaseTiles();
    };
    if (state.map.isStyleLoaded?.()) aplicar();
    else state.map.once('load', aplicar);
  }).catch(() => {});

  // ── Render inicial del catálogo ───────────────────────────────────────────────
  renderCatalogList();
  updateCatalogCounts();
  updateConjuntoUI();

  // ── Sincronización del catálogo con el servidor (Gestor IFC) ─────────────────
  // El Gestor IFC puede cambiar archivos/nombres (reemplazos, archivados).
  // Si el backend está corriendo se usa su catálogo; si no, queda el empaquetado.
  async function refrescarCatalogoServidor() {
    try {
      const res = await fetch(BASE + '/api/catalogo');
      if (!res.ok) return;
      const list = await res.json();
      if (!Array.isArray(list) || !list.length) return;
      activeCatalog = list;
      renderCatalogList();
      updateCatalogCounts();
      updateConjuntoUI();

      // La cola puede haber arrancado con el catálogo empaquetado (antes de que
      // respondiera el servidor): se descartan los modelos que aquí no existen.
      const descartados = state.prunePendingToCatalog?.(list) || 0;
      if (descartados) {
        console.log(`[IFC] ${descartados} modelo(s) no están en el servidor: fuera de la cola`);
      }

      // Carga selectiva al iniciar: si aún no hay modelos en cola o cargados,
      // encolar únicamente el subconjunto inicial prioritario (no los 62 IFCs de golpe).
      if (
        !state.conjuntoAutoloadCancelled &&
        typeof state.loadBatch === 'function' &&
        state.models.length === 0 &&
        !state.ifcProgress?.running &&
        !state.ifcLoadingKeys?.size
      ) {
        const initial = typeof state.selectInitialAutoloadEntries === 'function'
          ? state.selectInitialAutoloadEntries(list)
          : [];
        if (initial.length) state.loadBatch(initial, { fit: false, silent: true });
      }
    } catch { /* backend no disponible: se mantiene el catálogo empaquetado */ }
  }
  state.getActiveCatalog = () => activeCatalog;
  state.catalogReady = refrescarCatalogoServidor();
  window.addEventListener('bim-ifc-updated', refrescarCatalogoServidor);

  // Permite que el selector de Histórico (por año) reemplace la lista mostrada
  // sin afectar los modelos ya cargados en el mapa.
  state.setHistoricalCatalog = (list) => {
    activeCatalog = (Array.isArray(list) && list.length)
      ? list
      : ifcCatalog.filter(e => e?.estado !== 'archivado');
    renderCatalogList();
    updateCatalogCounts();
    updateConjuntoUI();
  };
  state.getBaseCatalog = () => ifcCatalog;

  // ── Inicializar IFC Loader ────────────────────────────────────────────────────
  // Gancho de depuración: escribe "bimState" en la consola del navegador para
  // inspeccionar modelos, filtros, catálogo y progreso de carga.
  window.bimState = state;
  setupAuthUI(state); // chip de sesión en esquina + modal de login moderno
  setupSimbologia(state); // motor de colores/filtros de encuestas (antes de pintar puntos)
  setupPuntos(state); // puntos de encuesta uno-a-muchos sobre el mapa
  setupIFCLoader(state, updateUIStats, ifcCatalog);

  // ── Toggle de puntos de encuesta ──
  const togglePuntosRow = document.getElementById('toggle-puntos-row');
  const togglePuntosKnob = document.getElementById('toggle-puntos');
  if (togglePuntosRow) {
    togglePuntosRow.addEventListener('click', (e) => {
      e.preventDefault();
      state.showPuntos = !(state.showPuntos !== false);
      togglePuntosKnob?.classList.toggle('active', state.showPuntos);
      state.setPuntosVisible?.(state.showPuntos);
    });
  }
}

