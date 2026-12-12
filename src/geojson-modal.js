// ── geojson-modal.js ─────────────────────────────────────────────────────────
// Gestor de Encuestas y Puntos GeoJSON (solo con sesión iniciada). Tres pestañas:
//
//   1. 📍 Catálogo de Puntos → ver lista completa de puntos de encuesta,
//      buscar por texto, filtrar por sector o IFC, ubicar en mapa, editar ficha,
//      eliminar individualmente o en lote con respaldo y exportar a GeoJSON.
//   2. 📤 Subir / Importar   → arrastrar archivos .geojson (Survey123 / QGIS),
//      detectar atributos y vincular a modelos IFC (existente, nuevo o sin modelo).
//   3. 📜 Histórico de Puntos → carpetas por fecha con puntos eliminados y respaldos;
//      restaurar cualquier punto al mapa con 1 clic.
//   4. 📄 CSV                → exportar catálogo de encuestas a archivo CSV (Excel).
//
// Regla de oro: nada se borra sin respaldo restaurable en el histórico.

import { showToast } from './toast.js';
import { getSession, authFetch, isAdmin } from './auth.js';
import { BASE } from './env.js';
import { escHtml as esc } from './sanitize.js';
import { esVisiblePublico, etiquetaVisibilidad } from './visibilidad.js';

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function setupGeojsonModal(state) {
  const overlay  = document.getElementById('geojson-modal-overlay');
  const btnOpen  = document.getElementById('btn-quick-geojson');
  const btnClose = document.getElementById('btn-gm-close');
  const btnCancel = document.getElementById('btn-gm-cancel');

  if (!overlay || !btnOpen) return;

  // ── Estado interno del Gestor ──────────────────────────────────────────
  let puntosCache = [];         // lista de features cargadas
  let modelosMap = {};          // { idModelo / codigoRegistro: nombre }
  let puntosSeleccionados = new Set();
  let historicoData = null;
  let activeTab = 'catalogo';

  // Estado pestaña subir
  let parsedGeojson = null;
  let geojsonFile = null;
  let selectedIfcId = null;
  let selectedIfcLabel = '';
  let newIfcFile = null;

  // ── Abrir / Cerrar ────────────────────────────────────────────────────
  function openModal(defaultTab = 'catalogo') {
    if (!getSession()) {
      showToast('🔒 Inicia sesión para gestionar encuestas y puntos GeoJSON', 'warning');
      document.getElementById('auth-chip-btn')?.click();
      return;
    }
    overlay.classList.remove('hidden');
    requestAnimationFrame(() => overlay.classList.add('gm-visible'));
    switchTab(defaultTab);
  }

  function closeModal() {
    overlay.classList.remove('gm-visible');
    setTimeout(() => overlay.classList.add('hidden'), 240);
  }

  btnOpen.addEventListener('click', () => openModal('catalogo'));
  btnClose?.addEventListener('click', closeModal);
  btnCancel?.addEventListener('click', closeModal);
  overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !overlay.classList.contains('hidden')) {
      const dlg = document.getElementById('ifcm-dialog-overlay');
      if (dlg && !dlg.classList.contains('hidden')) return; // dejar que el diálogo maneje el escape
      closeModal();
    }
  });

  // ── Cambio de pestañas ────────────────────────────────────────────────
  function switchTab(tabName) {
    activeTab = tabName;
    overlay.querySelectorAll('.gm-tab').forEach(t => {
      t.classList.toggle('active', t.dataset.gmTab === tabName);
    });
    document.getElementById('gm-panel-catalogo')?.classList.toggle('hidden', tabName !== 'catalogo');
    document.getElementById('gm-panel-subir')?.classList.toggle('hidden', tabName !== 'subir');
    document.getElementById('gm-panel-historico')?.classList.toggle('hidden', tabName !== 'historico');

    if (tabName === 'catalogo') {
      cargarPuntosYModelos();
    } else if (tabName === 'subir') {
      cargarIfcList();
    } else if (tabName === 'historico') {
      cargarHistoricoPuntos();
    }
  }

  overlay.querySelectorAll('.gm-tab[data-gm-tab]').forEach(t => {
    t.addEventListener('click', () => switchTab(t.dataset.gmTab));
  });

  // ══════════════════════════════════════════════════════════════════════
  // PESTAÑA 1: CATÁLOGO DE PUNTOS & ENCUESTAS
  // ══════════════════════════════════════════════════════════════════════

  async function cargarPuntosYModelos(force = false) {
    const tbody = document.getElementById('gm-points-tbody');
    const emptyEl = document.getElementById('gm-cat-empty');
    if (tbody && !puntosCache.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;padding:24px;color:#6b7280;">Cargando puntos de encuesta…</td></tr>';
    }

    try {
      // 1) Cargar catálogo de modelos para mapear nombres
      try {
        let rMod = await fetch(BASE + '/api/catalogo');
        if (rMod.ok) {
          const cat = await rMod.json();
          if (Array.isArray(cat)) {
            modelosMap = {};
            cat.forEach(m => {
              const id = m.idModelo != null ? String(m.idModelo) : (m.codigoRegistro || m.file);
              modelosMap[id] = m.name || m.nombre || m.file || `Modelo #${id}`;
              if (m.codigoRegistro) modelosMap[m.codigoRegistro] = m.name || m.nombre || m.file;
            });
          }
        }
      } catch (e) { /* silencioso */ }

      // 2) Cargar puntos (fichas.geojson) — con sesión para que el admin vea
      //    también las encuestas ocultas al público
      const res = await authFetch(BASE + '/api/fichas?_t=' + Date.now());
      if (!res.ok) throw new Error('Error al cargar datos del servidor');
      const data = await res.json();
      puntosCache = Array.isArray(data.features) ? data.features : [];

      // Actualizar contador del tab
      const tabCount = document.getElementById('gm-tab-count');
      if (tabCount) tabCount.textContent = puntosCache.length;

      // Actualizar select de sectores
      actualizarSelectSectores();

      // Renderizar tabla
      renderTablaPuntos();

    } catch (err) {
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:20px;color:#ef4444;">❌ Error: ${esc(err.message)}</td></tr>`;
      }
    }
  }

  function actualizarSelectSectores() {
    const sel = document.getElementById('gm-filter-sector');
    if (!sel) return;
    const actual = sel.value;
    const sectores = new Set();
    puntosCache.forEach(f => {
      const p = f.properties || {};
      const s = p.sectorComunidad || p.sector_comunidad || p.sector;
      if (s && String(s).trim()) sectores.add(String(s).trim());
    });

    const ordenados = Array.from(sectores).sort();
    sel.innerHTML = '<option value="">🏘️ Todos los sectores (' + ordenados.length + ')</option>' +
      ordenados.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    if (actual && sectores.has(actual)) sel.value = actual;
  }

  function getPuntosFiltrados() {
    const q = (document.getElementById('gm-cat-search')?.value || '').toLowerCase().trim();
    const sec = document.getElementById('gm-filter-sector')?.value || '';
    const ifcMode = document.getElementById('gm-filter-ifc')?.value || '';

    return puntosCache.filter(f => {
      const p = f.properties || {};
      const cod = String(p.codigoRegistro || p.codigo || '').toLowerCase();
      const nom = String(p.entrevistado || p.apellidosFamilia || p.estudiante || p.nombre || '').toLowerCase();
      const sector = String(p.sectorComunidad || p.sector_comunidad || p.sector || '');
      const mat = String(p.materialMuros || p.material_muros || '').toLowerCase();

      // Filtro de texto
      if (q) {
        const match = cod.includes(q) || nom.includes(q) || sector.toLowerCase().includes(q) || mat.includes(q);
        if (!match) return false;
      }

      // Filtro de sector
      if (sec && sector !== sec) return false;

      // Filtro de IFC
      const tieneIfc = p.idModelo != null || p.codigoModelo != null;
      if (ifcMode === 'con-ifc' && !tieneIfc) return false;
      if (ifcMode === 'sin-ifc' && tieneIfc) return false;

      return true;
    });
  }

  function renderTablaPuntos() {
    const tbody = document.getElementById('gm-points-tbody');
    const emptyEl = document.getElementById('gm-cat-empty');
    if (!tbody) return;

    const filtrados = getPuntosFiltrados();

    if (!filtrados.length) {
      tbody.innerHTML = '';
      emptyEl?.classList.remove('hidden');
      actualizarContadorSeleccion();
      return;
    }

    emptyEl?.classList.add('hidden');

    const admin = isAdmin();
    tbody.innerHTML = filtrados.map(f => {
      const p = f.properties || {};
      const cod = p.codigoRegistro || p.codigo || 'SIN-CODIGO';
      const sector = p.sectorComunidad || p.sector_comunidad || p.sector || 'Sin sector';
      const familia = p.apellidosFamilia || p.entrevistado || p.nombre || '—';
      const ifcId = p.idModelo != null ? String(p.idModelo) : (p.codigoModelo || null);
      const ifcNombre = ifcId ? (modelosMap[ifcId] || `IFC #${ifcId}`) : null;
      const isSel = puntosSeleccionados.has(cod);
      const visible = esVisiblePublico(f);

      return `
        <tr class="${isSel ? 'row-selected' : ''}" data-cod="${esc(cod)}">
          <td style="text-align:center;">
            <input type="checkbox" class="gm-chk-row" data-cod="${esc(cod)}" ${isSel ? 'checked' : ''} />
          </td>
          <td>
            <span class="gm-code-badge">${esc(cod)}</span>
          </td>
          <td>
            <span style="font-weight:600;color:#1e293b;">${esc(sector)}</span>
          </td>
          <td>
            <span>${esc(familia)}</span>
          </td>
          <td>
            ${ifcNombre
              ? `<span class="gm-ifc-badge">🏢 ${esc(ifcNombre)}</span>`
              : `<span class="gm-ifc-badge sin-ifc">Sin modelo</span>`}
          </td>
          <td class="gm-actions-cell">
            ${admin ? `<button type="button" class="btn-tbl-action action-vis ${visible ? '' : 'is-hidden'}" data-action="vis" data-cod="${esc(cod)}" title="${etiquetaVisibilidad(visible)} (clic para cambiar)">${visible ? '👁️' : '🙈'}</button>` : ''}
            <button type="button" class="btn-tbl-action action-fly" data-action="fly" data-cod="${esc(cod)}" title="Ubicar en el mapa">📍</button>
            <button type="button" class="btn-tbl-action action-edit" data-action="edit" data-cod="${esc(cod)}" title="Editar ficha de encuesta">✏️</button>
            <button type="button" class="btn-tbl-action action-delete" data-action="delete" data-cod="${esc(cod)}" title="Eliminar punto con respaldo">🗑️</button>
          </td>
        </tr>
      `;
    }).join('');

    actualizarContadorSeleccion();
  }

  // Eventos de la tabla
  document.getElementById('gm-points-tbody')?.addEventListener('click', e => {
    const btn = e.target.closest('.btn-tbl-action');
    if (btn) {
      const cod = btn.dataset.cod;
      const act = btn.dataset.action;
      if (act === 'fly') ubicarPuntoEnMapa(cod);
      else if (act === 'edit') editarFichaPunto(cod);
      else if (act === 'vis') toggleVisibilidadPunto(cod);
      else if (act === 'delete') eliminarPuntoIndividual(cod);
      return;
    }

    const chk = e.target.closest('.gm-chk-row');
    if (chk) {
      const cod = chk.dataset.cod;
      if (chk.checked) puntosSeleccionados.add(cod);
      else puntosSeleccionados.delete(cod);
      const tr = chk.closest('tr');
      if (tr) tr.classList.toggle('row-selected', chk.checked);
      actualizarContadorSeleccion();
    }
  });

  // Checkbox seleccionar todos
  document.getElementById('gm-chk-all')?.addEventListener('change', e => {
    const checkAll = e.target.checked;
    const visibles = getPuntosFiltrados();
    visibles.forEach(f => {
      const cod = f.properties?.codigoRegistro || f.properties?.codigo;
      if (cod) {
        if (checkAll) puntosSeleccionados.add(cod);
        else puntosSeleccionados.delete(cod);
      }
    });
    renderTablaPuntos();
  });

  function actualizarContadorSeleccion() {
    const totalVisibles = getPuntosFiltrados().length;
    const cant = puntosSeleccionados.size;
    const counterEl = document.getElementById('gm-sel-counter');
    const btnDel = document.getElementById('btn-gm-delete-selected');
    const chkAll = document.getElementById('gm-chk-all');

    if (counterEl) counterEl.textContent = `${cant} seleccionado${cant === 1 ? '' : 's'}`;
    if (btnDel) {
      btnDel.disabled = cant === 0;
      btnDel.innerHTML = `<span>🗑️</span> <span>Eliminar seleccionados (${cant})</span>`;
    }
    if (chkAll) {
      chkAll.checked = totalVisibles > 0 && cant >= totalVisibles;
      chkAll.indeterminate = cant > 0 && cant < totalVisibles;
    }
  }

  // Filtros de búsqueda en tiempo real
  document.getElementById('gm-cat-search')?.addEventListener('input', () => renderTablaPuntos());
  document.getElementById('gm-filter-sector')?.addEventListener('change', () => renderTablaPuntos());
  document.getElementById('gm-filter-ifc')?.addEventListener('change', () => renderTablaPuntos());

  // ── Acciones de un punto: Ubicar, Editar, Eliminar ─────────────────────
  function ubicarPuntoEnMapa(codigo) {
    const feature = puntosCache.find(f => (f.properties?.codigoRegistro || f.properties?.codigo) === codigo);
    if (!feature || !feature.geometry?.coordinates) {
      showToast('No se encontraron coordenadas para este punto', 'warning');
      return;
    }

    const [lng, lat] = feature.geometry.coordinates;
    closeModal();

    if (state.map) {
      state.map.flyTo({
        center: [lng, lat],
        zoom: 19.5,
        pitch: 55,
        bearing: 0,
        essential: true,
        duration: 1600
      });
      showToast(`📍 Enfocando punto ${codigo}`, 'info');

      // Intentar resaltar el punto en el mapa emitiendo el evento
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('bim-focus-punto', { detail: { codigo } }));
      }, 800);
    }
  }

  function editarFichaPunto(codigo) {
    closeModal();
    // Abrir el editor de ficha (upload-panel.js escucha "codigoRegistro")
    window.dispatchEvent(new CustomEvent('bim-open-editor-modal', {
      detail: { codigo, codigoRegistro: codigo }
    }));
  }

  // ── Ojito: mostrar/ocultar UNA encuesta para el público (solo admin) ──────
  async function toggleVisibilidadPunto(codigo) {
    if (!isAdmin()) {
      showToast('🔐 Solo el administrador puede cambiar la visibilidad', 'warning');
      return;
    }
    const feature = puntosCache.find(f => (f.properties?.codigoRegistro || f.properties?.codigo) === codigo);
    if (!feature) return;
    const nuevo = !esVisiblePublico(feature);
    try {
      const res = await authFetch(BASE + '/api/punto/multimedia', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codigoRegistro: codigo, ficha: { visiblePublico: nuevo } })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Error al guardar');
      if (feature.properties) feature.properties.visiblePublico = nuevo;
      renderTablaPuntos();
      showToast(
        nuevo ? `👁️ ${codigo}: visible para el público` : `🙈 ${codigo}: oculto para el público`,
        'success'
      );
      // Refresca mapa, balizas 3D y el catálogo (los administradores siguen viéndola)
      window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
    } catch (err) {
      showToast('Error: ' + err.message, 'error');
    }
  }

  function eliminarPuntoIndividual(codigo) {
    const feature = puntosCache.find(f => (f.properties?.codigoRegistro || f.properties?.codigo) === codigo);
    const p = feature?.properties || {};
    const nombre = p.entrevistado || p.apellidosFamilia || p.nombre || codigo;
    const sector = p.sectorComunidad || p.sector_comunidad || 'Andahuaylillas';

    const hoy = new Date().toLocaleDateString('en-CA');
    const html = `
      <p class="ifcm-dialog-text">El punto <strong class="mono">${esc(codigo)}</strong> (${esc(nombre)} · ${esc(sector)}) se quitará del mapa y se guardará respaldado en el histórico de hoy:</p>
      <p class="ifcm-dialog-path mono">public/ifc/historico/${hoy}/punto-${esc(codigo.toLowerCase())}-*.geojson</p>
      <p class="ifcm-dialog-text"><strong>Nada se borra:</strong> podrás restaurarlo en cualquier momento desde la pestaña <strong>📜 Histórico de Puntos</strong> con un clic.</p>
      <label class="ifcm-dialog-label" for="gm-del-motivo" style="display:block;margin-top:10px;font-size:0.75rem;font-weight:600;color:#374151;">Motivo / nota (opcional):</label>
      <input type="text" class="gm-input" id="gm-del-motivo" placeholder="Ej: Encuesta duplicada, punto de prueba, corrección de lote…" style="margin-top:4px;" />
    `;

    if (window.bimDialogo) {
      window.bimDialogo({
        titulo: `Eliminar punto "${esc(codigo)}"`,
        icono: '🗑️',
        html,
        botones: [
          { etiqueta: 'Cancelar' },
          {
            etiqueta: '🗑️ Eliminar y Respaldar',
            clase: 'btn-gm-danger',
            onClick: async (cerrar) => {
              const motivo = document.getElementById('gm-del-motivo')?.value.trim() || '';
              cerrar();
              try {
                const res = await authFetch(BASE + '/api/punto/eliminar', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ codigoRegistro: codigo, motivo })
                });
                const data = await res.json();
                if (!res.ok || !data.ok) throw new Error(data.error || 'Error al eliminar');

                showToast(`🗑️ Punto ${codigo} movido al histórico (respaldado)`, 'success');
                puntosSeleccionados.delete(codigo);
                await cargarPuntosYModelos(true);
                window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
              } catch (err) {
                showToast('Error: ' + err.message, 'error');
              }
            }
          }
        ]
      });
    } else {
      if (confirm(`¿Eliminar el punto ${codigo} y moverlo al histórico de respaldo?`)) {
        authFetch(BASE + '/api/punto/eliminar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ codigoRegistro: codigo, motivo: 'Eliminado desde gestor' })
        }).then(r => r.json()).then(d => {
          if (d.ok) {
            showToast(`🗑️ Punto ${codigo} eliminado con respaldo`, 'success');
            cargarPuntosYModelos(true);
            window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
          } else {
            showToast(d.error || 'Error al eliminar', 'error');
          }
        });
      }
    }
  }

  // ── Eliminación Masiva de Puntos Seleccionados ────────────────────────
  document.getElementById('btn-gm-delete-selected')?.addEventListener('click', () => {
    const seleccionados = Array.from(puntosSeleccionados);
    if (!seleccionados.length) return;

    const cant = seleccionados.length;
    const hoy = new Date().toLocaleDateString('en-CA');
    const html = `
      <p class="ifcm-dialog-text">Estás a punto de eliminar <strong>${cant}</strong> punto(s) de encuesta seleccionados.</p>
      <div style="max-height:100px;overflow-y:auto;background:#f8fafc;padding:6px 10px;border-radius:8px;border:1px solid #e2e8f0;margin:8px 0;font-size:0.7rem;" class="mono">
        ${seleccionados.map(c => esc(c)).join(', ')}
      </div>
      <p class="ifcm-dialog-text"><strong>Seguridad garantizada:</strong> antes de eliminarse se creará un archivo de respaldo GeoJSON con todos los puntos en el histórico de hoy (<code>public/ifc/historico/${hoy}/</code>), restaurable con 1 solo clic.</p>
      <label class="ifcm-dialog-label" for="gm-del-batch-motivo" style="display:block;margin-top:10px;font-size:0.75rem;font-weight:600;color:#374151;">Motivo / nota de eliminación:</label>
      <input type="text" class="gm-input" id="gm-del-batch-motivo" placeholder="Ej: Depuración de encuestas de prueba del 02/11/2026…" style="margin-top:4px;" />
    `;

    if (window.bimDialogo) {
      window.bimDialogo({
        titulo: `Eliminar ${cant} puntos seleccionados`,
        icono: '🗑️',
        html,
        botones: [
          { etiqueta: 'Cancelar' },
          {
            etiqueta: `🗑️ Eliminar ${cant} puntos`,
            clase: 'btn-gm-danger',
            onClick: async (cerrar) => {
              const motivo = document.getElementById('gm-del-batch-motivo')?.value.trim() || '';
              cerrar();

              try {
                // Intentar endpoint masivo atómico
                let res = await authFetch(BASE + '/api/puntos/eliminar-masivo', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ codigos: seleccionados, motivo })
                });

                // Si no existe eliminar-masivo (fallback de seguridad: llamada secuencial)
                if (res.status === 404) {
                  let okCount = 0;
                  for (const cod of seleccionados) {
                    const r = await authFetch(BASE + '/api/punto/eliminar', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ codigoRegistro: cod, motivo })
                    });
                    if (r.ok) okCount++;
                  }
                  showToast(`🗑️ ${okCount} puntos eliminados y respaldados en el histórico`, 'success');
                } else {
                  const data = await res.json();
                  if (!res.ok || !data.ok) throw new Error(data.error || 'Error al eliminar puntos');
                  showToast(`🗑️ ${data.totalEliminados || cant} puntos eliminados y respaldados en el histórico`, 'success');
                }

                puntosSeleccionados.clear();
                await cargarPuntosYModelos(true);
                window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
              } catch (err) {
                showToast('Error en eliminación masiva: ' + err.message, 'error');
              }
            }
          }
        ]
      });
    }
  });

  // ── Exportar GeoJSON ──────────────────────────────────────────────────
  document.getElementById('btn-gm-export-filtered')?.addEventListener('click', () => {
    const visibles = getPuntosFiltrados();
    const paraExportar = puntosSeleccionados.size > 0
      ? visibles.filter(f => puntosSeleccionados.has(f.properties?.codigoRegistro || f.properties?.codigo))
      : visibles;

    if (!paraExportar.length) {
      showToast('No hay puntos para exportar', 'warning');
      return;
    }

    const geojson = {
      type: 'FeatureCollection',
      name: 'encuestas_andahuaylillas',
      features: paraExportar
    };

    const blob = new Blob([JSON.stringify(geojson, null, 2)], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `encuestas_${paraExportar.length}_puntos_${new Date().toISOString().slice(0, 10)}.geojson`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`📥 ${paraExportar.length} puntos exportados a GeoJSON`, 'success');
  });

  // ── Exportar a CSV (Excel) ───────────────────────────────────────────
  document.getElementById('btn-gm-export-csv')?.addEventListener('click', exportarPuntosCSV);

  function exportarPuntosCSV() {
    if (!puntosCache.length) {
      showToast('No hay puntos para exportar', 'warning');
      return;
    }

    const campos = [
      { key: 'codigoRegistro', label: 'Codigo' },
      { key: 'sectorComunidad', label: 'Sector' },
      { key: 'entrevistado', label: 'Entrevistado' },
      { key: 'apellidosFamilia', label: 'Familia' },
      { key: 'estudiante', label: 'Estudiante_Encuestador' },
      { key: 'materialMuros', label: 'Material_Muros' },
      { key: 'materialTecho', label: 'Material_Techo' },
      { key: 'estadoConservacion', label: 'Estado_Conservacion' },
      { key: 'alturaEdificacion', label: 'Altura_Pisos' },
      { key: 'idModelo', label: 'ID_Modelo_IFC' },
      { key: 'anioRegistro', label: 'Anio_Registro' },
      { key: '_lng', label: 'Longitud' },
      { key: '_lat', label: 'Latitud' },
    ];

    const escapeCsv = (val) => {
      if (val == null) return '';
      const s = String(Array.isArray(val) ? val.join('; ') : val).replace(/"/g, '""');
      return `"${s}"`;
    };

    const lineas = [campos.map(c => `"${c.label}"`).join(',')];

    puntosCache.forEach(f => {
      const p = f.properties || {};
      const coords = f.geometry?.coordinates || [];
      const fila = campos.map(c => {
        if (c.key === '_lng') return coords[0] != null ? coords[0] : '';
        if (c.key === '_lat') return coords[1] != null ? coords[1] : '';
        return escapeCsv(p[c.key]);
      });
      lineas.push(fila.join(','));
    });

    const csvContent = '\uFEFF' + lineas.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `catalogo_encuestas_${puntosCache.length}_puntos_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`📄 ${puntosCache.length} encuestas exportadas a CSV`, 'success');
  }

  // ══════════════════════════════════════════════════════════════════════
  // PESTAÑA 2: SUBIR / IMPORTAR GEOJSON
  // ══════════════════════════════════════════════════════════════════════

  function resetSubida() {
    parsedGeojson = null;
    geojsonFile = null;
    selectedIfcId = null;
    selectedIfcLabel = '';
    newIfcFile = null;
    showDropZone(true);
    document.getElementById('gm-attrs-preview')?.classList.add('hidden');
    document.getElementById('gm-progress-area')?.classList.add('hidden');
    document.getElementById('gm-selected-ifc')?.classList.add('hidden');
    const btn = document.getElementById('btn-gm-import');
    if (btn) { btn.disabled = true; btn.innerHTML = '<span>🚀 Importar y Vincular</span>'; }
    const inp = document.getElementById('gm-file-input');
    if (inp) inp.value = '';
    const srch = document.getElementById('gm-ifc-search');
    if (srch) srch.value = '';
  }

  function showDropZone(showEmpty) {
    document.getElementById('gm-drop-inner')?.classList.toggle('hidden', !showEmpty);
    document.getElementById('gm-file-loaded')?.classList.toggle('hidden', showEmpty);
  }

  const dropZone  = document.getElementById('gm-drop-zone');
  const fileInput = document.getElementById('gm-file-input');

  document.getElementById('btn-gm-select')?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.[0]) processFile(fileInput.files[0]);
  });

  dropZone?.addEventListener('dragover', e => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  });
  dropZone?.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone?.addEventListener('drop', e => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    if (e.dataTransfer.files?.[0]) processFile(e.dataTransfer.files[0]);
  });

  document.getElementById('gm-clear-file')?.addEventListener('click', () => {
    resetSubida();
  });

  async function processFile(file) {
    geojsonFile = file;
    try {
      const text = await file.text();
      parsedGeojson = JSON.parse(text);

      if (parsedGeojson.type !== 'FeatureCollection' || !Array.isArray(parsedGeojson.features)) {
        throw new Error('El archivo no es un FeatureCollection GeoJSON válido');
      }

      const pts = parsedGeojson.features.filter(f => f.geometry?.type === 'Point');
      const sectores = new Set();
      pts.forEach(f => {
        const s = f.properties?.sector_comunidad || f.properties?.sectorComunidad || f.properties?.sector;
        if (s) sectores.add(s);
      });

      showDropZone(false);
      const nameEl = document.getElementById('gm-file-name');
      const statsEl = document.getElementById('gm-file-stats');
      if (nameEl) nameEl.textContent = file.name;
      if (statsEl) statsEl.textContent = `📍 ${pts.length} puntos · 🏘️ ${sectores.size || 1} sector(es) · ${(file.size / 1024).toFixed(0)} KB`;

      if (pts.length > 0) {
        const attrs = Object.keys(pts[0].properties || {}).slice(0, 12);
        const chipsEl = document.getElementById('gm-attrs-chips');
        if (chipsEl) {
          chipsEl.innerHTML = attrs.map(a => `<span class="gm-attr-chip">${esc(a)}</span>`).join('');
        }
        document.getElementById('gm-attrs-preview')?.classList.remove('hidden');
      }

      document.getElementById('btn-gm-import').disabled = false;
      showToast(`GeoJSON listo: ${pts.length} puntos de encuesta`, 'success');
    } catch (err) {
      showToast('Error al leer el archivo: ' + err.message, 'error');
      geojsonFile = null;
      parsedGeojson = null;
    }
  }

  async function cargarIfcList(query = '') {
    const listEl = document.getElementById('gm-ifc-list');
    if (!listEl) return;
    try {
      let res = await fetch(BASE + '/api/catalogo');
      if (!res.ok) res = await authFetch(BASE + '/api/catalogo');
      if (!res.ok) { listEl.innerHTML = '<span class="gm-list-empty">Sin conexión al catálogo</span>'; return; }
      const catalog = await res.json();
      const items = Array.isArray(catalog) ? catalog.filter(m => {
        if (!query) return true;
        return (m.name || '').toLowerCase().includes(query.toLowerCase()) ||
               (m.file || '').toLowerCase().includes(query.toLowerCase()) ||
               String(m.idModelo || '').includes(query);
      }) : [];

      listEl.innerHTML = items.length
        ? items.map(m => {
            const id = m.idModelo != null ? m.idModelo : (m.file || m.name);
            const lbl = m.name || m.file || `IFC #${id}`;
            const isSel = selectedIfcId == id;
            return `<div class="gm-ifc-item ${isSel ? 'selected' : ''}" data-id="${esc(String(id))}" data-label="${esc(lbl)}">
              <span class="gm-ifc-item-icon">🏢</span>
              <div class="gm-ifc-item-info">
                <strong>${esc(lbl)}</strong>
                <small>${esc(m.category || 'Modelo')}${m.file ? ' · ' + esc(m.file) : ''}${m.idModelo != null ? ' · ID #' + m.idModelo : ''}</small>
              </div>
              ${isSel ? '<span class="gm-ifc-check">✓</span>' : ''}
            </div>`;
          }).join('')
        : '<span class="gm-list-empty">Sin modelos IFC disponibles</span>';

      listEl.querySelectorAll('.gm-ifc-item').forEach(item => {
        item.addEventListener('click', () => {
          selectedIfcId = item.dataset.id;
          selectedIfcLabel = item.dataset.label;
          cargarIfcList(document.getElementById('gm-ifc-search')?.value || '');
          const selDiv = document.getElementById('gm-selected-ifc');
          const selName = document.getElementById('gm-selected-ifc-name');
          if (selDiv) selDiv.classList.remove('hidden');
          if (selName) selName.textContent = selectedIfcLabel;
        });
      });
    } catch (e) {
      listEl.innerHTML = '<span class="gm-list-empty">Error al cargar lista de IFCs</span>';
    }
  }

  document.getElementById('gm-ifc-search')?.addEventListener('input', e => {
    cargarIfcList(e.target.value);
  });

  document.getElementById('gm-desel-ifc')?.addEventListener('click', () => {
    selectedIfcId = null;
    selectedIfcLabel = '';
    document.getElementById('gm-selected-ifc')?.classList.add('hidden');
    cargarIfcList();
  });

  document.querySelectorAll('input[name="gm-ifc-mode"]').forEach(r => {
    r.addEventListener('change', () => {
      const v = r.value;
      document.getElementById('gm-ifc-existente')?.classList.toggle('hidden', v !== 'existente');
      document.getElementById('gm-ifc-nuevo')?.classList.toggle('hidden', v !== 'nuevo');
    });
  });

  const newIfcInput = document.getElementById('gm-new-ifc-input');
  document.getElementById('btn-gm-new-ifc')?.addEventListener('click', () => newIfcInput?.click());
  newIfcInput?.addEventListener('change', () => {
    newIfcFile = newIfcInput.files?.[0] || null;
    const nameEl = document.getElementById('gm-new-ifc-name');
    if (nameEl) nameEl.textContent = newIfcFile
      ? `📦 ${newIfcFile.name} (${(newIfcFile.size / 1024 / 1024).toFixed(1)} MB)`
      : 'Ningún archivo';
  });

  document.getElementById('btn-gm-import')?.addEventListener('click', async () => {
    if (!parsedGeojson || !geojsonFile) {
      showToast('Selecciona un archivo GeoJSON primero', 'warning');
      return;
    }

    const session = getSession();
    if (!session) {
      showToast('Inicia sesión para importar encuestas', 'info');
      closeModal();
      document.getElementById('auth-chip-btn')?.click();
      return;
    }

    const mode = document.querySelector('input[name="gm-ifc-mode"]:checked')?.value || 'ninguno';
    const btn = document.getElementById('btn-gm-import');
    const progressArea = document.getElementById('gm-progress-area');
    const progressBar = document.getElementById('gm-progress-bar');
    const progressMsg = document.getElementById('gm-progress-msg');

    btn.disabled = true;
    progressArea?.classList.remove('hidden');
    if (progressMsg) progressMsg.textContent = 'Preparando datos…';
    if (progressBar) progressBar.style.width = '15%';

    try {
      const payload = {
        geojson: {
          filename: geojsonFile.name,
          base64: await fileToBase64(geojsonFile)
        },
        anioRegistro: new Date().getFullYear(),
        idModelo: mode === 'existente' ? selectedIfcId : null,
        nuevoIfc: null
      };

      if (progressBar) progressBar.style.width = '40%';
      if (progressMsg) progressMsg.textContent = 'Subiendo al servidor…';

      if (mode === 'nuevo') {
        if (!newIfcFile) throw new Error('Selecciona un archivo .IFC para subir');
        payload.nuevoIfc = {
          filename: newIfcFile.name,
          base64: await fileToBase64(newIfcFile),
          nombre: document.getElementById('gm-new-ifc-nombre')?.value.trim() || 'Nueva Manzana',
          categoria: 'Manzanas'
        };
      }

      if (progressBar) progressBar.style.width = '70%';
      const res = await authFetch(BASE + '/api/geojson/importar-masivo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (progressBar) progressBar.style.width = '90%';
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Error al importar');

      if (progressBar) progressBar.style.width = '100%';
      if (progressMsg) progressMsg.textContent = `✅ ${data.importados || data.totalPuntos} puntos importados`;

      showToast(`✅ ${data.importados || data.totalPuntos} puntos importados correctamente`, 'success');

      window.dispatchEvent(new CustomEvent('bim-fichas-updated'));

      resetSubida();
      // Conmutar automáticamente al Catálogo para ver los nuevos puntos
      setTimeout(() => {
        switchTab('catalogo');
      }, 700);

    } catch (err) {
      if (progressMsg) progressMsg.textContent = '❌ ' + err.message;
      if (progressBar) { progressBar.style.width = '100%'; progressBar.style.background = '#f43f5e'; }
      showToast('Error: ' + err.message, 'error');
      btn.disabled = false;
      setTimeout(() => {
        progressArea?.classList.add('hidden');
        if (progressBar) { progressBar.style.width = '0'; progressBar.style.background = ''; }
      }, 3500);
    }
  });

  // ══════════════════════════════════════════════════════════════════════
  // PESTAÑA 3: HISTÓRICO & PAPELERA DE PUNTOS
  // ══════════════════════════════════════════════════════════════════════

  async function cargarHistoricoPuntos() {
    const listEl = document.getElementById('gm-hist-list');
    const emptyEl = document.getElementById('gm-hist-empty');
    if (!listEl) return;

    listEl.innerHTML = '<div style="text-align:center;padding:20px;color:#6b7280;">Cargando histórico de puntos…</div>';

    try {
      const res = await authFetch(BASE + '/api/puntos/historico');
      if (!res.ok) throw new Error('Error al consultar el histórico');
      const data = await res.json();
      historicoData = Array.isArray(data.fechas) ? data.fechas : [];

      renderHistoricoPuntos();
    } catch (err) {
      listEl.innerHTML = `<div style="text-align:center;padding:16px;color:#ef4444;">❌ Error: ${esc(err.message)}</div>`;
    }
  }

  function renderHistoricoPuntos() {
    const listEl = document.getElementById('gm-hist-list');
    const emptyEl = document.getElementById('gm-hist-empty');
    const q = (document.getElementById('gm-hist-search')?.value || '').toLowerCase().trim();

    if (!listEl) return;

    if (!historicoData || !historicoData.length) {
      listEl.innerHTML = '';
      emptyEl?.classList.remove('hidden');
      return;
    }

    emptyEl?.classList.add('hidden');

    const htmlGrupos = historicoData.map(f => {
      const archivosFiltrados = (f.archivos || []).filter(a => {
        if (!q) return true;
        const e = a.evento || {};
        const cod = String(e.punto?.codigoRegistro || a.nombre || '').toLowerCase();
        const mot = String(e.motivo || '').toLowerCase();
        const usr = String(e.usuario || '').toLowerCase();
        return cod.includes(q) || mot.includes(q) || usr.includes(q) || f.fecha.includes(q);
      });

      if (!archivosFiltrados.length) return '';

      return `
        <div class="gm-hist-folder">
          <div class="gm-hist-folder-head">
            <span>📅 ${esc(f.fecha)}</span>
            <span style="font-size:0.68rem;background:#e2e8f0;padding:2px 7px;border-radius:999px;">${archivosFiltrados.length} respaldo(s)</span>
          </div>
          <div class="gm-hist-items">
            ${archivosFiltrados.map(a => {
              const e = a.evento || {};
              const esLote = e.accion === 'puntos-eliminados';
              const cod = e.punto?.codigoRegistro || (esLote ? `Lote (${e.totalPuntos || '?'} puntos)` : a.nombre);
              const nom = e.punto?.nombre || '';
              const sec = e.punto?.sector || '';
              const usuario = e.usuario ? `por ${esc(e.usuario)}` : '';
              const motivo = e.motivo ? `"${esc(e.motivo)}"` : 'Sin motivo registrado';
              const hora = a.fechaArchivo ? new Date(a.fechaArchivo).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' }) : '';

              return `
                <div class="gm-hist-item">
                  <div class="gm-hist-item-info">
                    <strong>${esLote ? '📦 ' : '📍 '}${esc(cod)}</strong>
                    ${nom ? `<span style="color:#475569;"> — ${esc(nom)} (${esc(sec)})</span>` : ''}
                    <small>🕒 ${esc(hora)} ${usuario} · 📝 ${motivo} · 💾 ${a.sizeMB || '0.01'} MB</small>
                  </div>
                  <div class="gm-hist-item-actions">
                    <button type="button" class="btn-gm-restore" data-restore-fecha="${esc(f.fecha)}" data-restore-archivo="${esc(a.nombre)}" title="Restaurar este punto al mapa">
                      <span>♻️</span> <span>Restaurar</span>
                    </button>
                    ${a.ruta ? `<a href="${esc(BASE + a.ruta)}" download class="btn-tbl-action" style="text-decoration:none;" title="Descargar archivo .geojson">📥</a>` : ''}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }).filter(Boolean).join('');

    if (!htmlGrupos) {
      listEl.innerHTML = '<div style="text-align:center;padding:20px;color:#94a3b8;">No se encontraron registros que coincidan con la búsqueda</div>';
    } else {
      listEl.innerHTML = htmlGrupos;
    }
  }

  // Evento restaurar en histórico
  document.getElementById('gm-hist-list')?.addEventListener('click', async e => {
    const btn = e.target.closest('[data-restore-fecha]');
    if (!btn) return;
    const fecha = btn.dataset.restoreFecha;
    const archivo = btn.dataset.restoreArchivo;

    btn.disabled = true;
    btn.innerHTML = '<span>⏳</span> <span>Restaurando…</span>';

    try {
      const res = await authFetch(BASE + '/api/punto/restaurar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ carpeta: fecha, archivo })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Error al restaurar');

      const cant = data.restaurados || 1;
      showToast(`♻️ ${cant} punto(s) restaurados exitosamente al mapa`, 'success');

      // Refrescar mapa y catálogo
      window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
      await cargarHistoricoPuntos();
      await cargarPuntosYModelos(true);

    } catch (err) {
      showToast('Error al restaurar: ' + err.message, 'error');
      btn.disabled = false;
      btn.innerHTML = '<span>♻️</span> <span>Restaurar</span>';
    }
  });

  document.getElementById('gm-hist-search')?.addEventListener('input', () => renderHistoricoPuntos());
  document.getElementById('btn-gm-hist-refresh')?.addEventListener('click', () => cargarHistoricoPuntos());

  // Escuchar evento global de actualización de fichas
  window.addEventListener('bim-fichas-updated', () => {
    if (!overlay.classList.contains('hidden') && activeTab === 'catalogo') {
      cargarPuntosYModelos(true);
    }
  });
}
