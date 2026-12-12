import { showToast } from './toast.js';
import { getSession, login, clearSession, authFetch, isAdmin } from './auth.js';
import { openFichaPopup, centrarFoco3D } from './puntos.js';
import { BASE } from './env.js';
import { escHtml as esc } from './sanitize.js';
import { esVisiblePublico } from './visibilidad.js';

// ── upload-panel.js ──────────────────────────────────────────────────────────
// Panel Integral de Encuestas:
//   1. 🚀 Carga Masiva GeoJSON (Survey123 / QGIS) con vinculación 1-a-Muchos a IFC
//   2. 📸 Editor de Multimedia por Punto (Fotos, Audios WhatsApp, Videos, PDFs)
//   3. ✍️ Ficha Individual Manual

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export function setupUploadPanel(state) {
  // ── Límites de tamaño por tipo (deben coincidir con el servidor) ───────────────
  const FILE_LIMITS = {
    image: 20,   // MB
    audio: 50,
    video: 200,
    pdf:   30,
    ifc:   300
  };
  function checkFileSize(file, type) {
    const limitMB = FILE_LIMITS[type] || 50;
    const fileMB  = file.size / (1024 * 1024);
    if (fileMB > limitMB) {
      showToast(
        `⚠️ "${file.name}" tiene ${fileMB.toFixed(1)} MB — máximo ${limitMB} MB por ${type === 'image' ? 'foto' : type}`,
        'error'
      );
      return false;
    }
    return true;
  }

  // Switcher de Modos (compatibilidad con llamadas internas)
  function switchMode(mode, selectedCod = null) {
    document.querySelectorAll('.ficha-mode-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.fmode === mode);
    });
    const pMasivo = document.getElementById('fpanel-masivo');
    const pEditor = document.getElementById('fpanel-editor');
    const pManual = document.getElementById('fpanel-manual');
    if (pMasivo) pMasivo.classList.toggle('hidden', mode !== 'masivo');
    if (pEditor) pEditor.classList.toggle('hidden', mode !== 'editor');
    if (pManual) pManual.classList.toggle('hidden', mode !== 'manual');

    if (mode === 'editor') {
      poblarPuntosSelect(selectedCod || activeCodigoRegistro);
    } else if (mode === 'masivo') {
      poblarIfcPicker();
    }
  }

  document.querySelectorAll('.ficha-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => switchMode(btn.dataset.fmode));
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── MODO 1: CARGA MASIVA GEOJSON ───────────────────────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════
  let masivoGeojsonFile = null;
  let parsedGeojson = null;
  let selectedIfcId = null;
  let selectedIfcLabel = '';
  let selectedNewIfcFile = null;

  const geojsonInput = document.getElementById('masivo-geojson-input');
  const btnSelectGj = document.getElementById('btn-select-geojson');
  const gjNameLabel = document.getElementById('masivo-geojson-name');
  const statsBox = document.getElementById('masivo-geojson-stats');
  const dropZoneGj = document.getElementById('drop-geojson-zone');

  btnSelectGj?.addEventListener('click', () => geojsonInput?.click());

  // Drag & drop
  dropZoneGj?.addEventListener('dragover', (e) => { e.preventDefault(); dropZoneGj.classList.add('dragover'); });
  dropZoneGj?.addEventListener('dragleave', () => dropZoneGj.classList.remove('dragover'));
  dropZoneGj?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZoneGj.classList.remove('dragover');
    if (e.dataTransfer.files?.[0]) processGeojsonFile(e.dataTransfer.files[0]);
  });

  geojsonInput?.addEventListener('change', () => {
    if (geojsonInput.files?.[0]) processGeojsonFile(geojsonInput.files[0]);
  });

  async function processGeojsonFile(file) {
    masivoGeojsonFile = file;
    if (gjNameLabel) gjNameLabel.textContent = `📄 ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
    try {
      const text = await file.text();
      parsedGeojson = JSON.parse(text);
      if (parsedGeojson.type !== 'FeatureCollection' || !Array.isArray(parsedGeojson.features)) {
        throw new Error('El archivo no es un FeatureCollection');
      }

      const pts = parsedGeojson.features.filter(f => f.geometry?.type === 'Point');
      const sectores = new Set();
      pts.forEach(f => {
        const s = f.properties?.sector_comunidad || f.properties?.sectorComunidad || f.properties?.sector;
        if (s) sectores.add(s);
      });

      const ptCountEl = document.getElementById('masivo-puntos-count');
      const secCountEl = document.getElementById('masivo-sectores-count');
      const statDetEl = document.getElementById('masivo-stats-detail');
      if (ptCountEl) ptCountEl.textContent = `📍 ${pts.length} puntos`;
      if (secCountEl) secCountEl.textContent = `🏘️ ${sectores.size || 1} sector(es)`;
      if (statDetEl) {
        statDetEl.textContent = `Atributos detectados: ${Object.keys(pts[0]?.properties || {}).slice(0, 6).join(', ')}…`;
      }
      statsBox?.classList.remove('hidden');
      showToast(`GeoJSON cargado: ${pts.length} puntos`, 'info');
    } catch (err) {
      showToast('Error al leer GeoJSON: ' + err.message, 'error');
      statsBox?.classList.add('hidden');
    }
  }

  // Radio toggle: Existente vs Nuevo IFC
  const ifcModeRadios = document.querySelectorAll('input[name="masivo-ifc-mode"]');
  const optExistente = document.getElementById('masivo-opt-existente');
  const optNuevo = document.getElementById('masivo-opt-nuevo');

  ifcModeRadios.forEach(r => {
    r.addEventListener('change', () => {
      const isExist = r.value === 'existente';
      optExistente?.classList.toggle('hidden', !isExist);
      optNuevo?.classList.toggle('hidden', isExist);
    });
  });

  // Lista desplegable de IFCs
  const pickerList = document.getElementById('masivo-ifc-picker-list');
  const ifcSearchInput = document.getElementById('masivo-ifc-search');
  const selectedIfcBadge = document.getElementById('masivo-selected-ifc-badge');
  const selectedIfcLabelEl = document.getElementById('masivo-selected-ifc-label');

  async function poblarIfcPicker() {
    if (!pickerList) return;
    try {
      let res = await fetch(BASE + '/api/catalogo');
      if (!res.ok) res = await authFetch(BASE + '/api/catalogo');
      const catalog = await res.json();
      const query = (ifcSearchInput?.value || '').toLowerCase().trim();

      const items = (Array.isArray(catalog) ? catalog : []).filter(m => {
        if (!query) return true;
        return (m.name || '').toLowerCase().includes(query) ||
               (m.file || '').toLowerCase().includes(query) ||
               String(m.idModelo || '').includes(query);
      });

      pickerList.innerHTML = items.length
        ? items.map(m => {
            const id = m.idModelo != null ? m.idModelo : (m.file || m.name);
            const lbl = m.name || m.file || `IFC #${id}`;
            const isSel = selectedIfcId === id;
            return `
              <div class="ifc-picker-item ${isSel ? 'selected' : ''}" data-id="${esc(id)}" data-label="${esc(lbl)}">
                <span class="ifc-item-icon">🏢</span>
                <div class="ifc-item-info">
                  <strong>${esc(lbl)}</strong>
                  <small>${esc(m.category || 'Modelo')}${m.file ? ' · ' + esc(m.file) : ''}${m.idModelo != null ? ' · ID #' + m.idModelo : ''}</small>
                </div>
                ${isSel ? '<span class="ifc-item-check">✓</span>' : ''}
              </div>
            `;
          }).join('')
        : '<div class="gm-list-empty" style="padding:12px;text-align:center;color:#94a3b8;">Sin modelos IFC disponibles</div>';

      pickerList.querySelectorAll('.ifc-picker-item').forEach(item => {
        item.addEventListener('click', () => {
          selectedIfcId = item.dataset.id;
          selectedIfcLabel = item.dataset.label;
          poblarIfcPicker();
          if (selectedIfcBadge && selectedIfcLabelEl) {
            selectedIfcBadge.classList.remove('hidden');
            selectedIfcLabelEl.textContent = selectedIfcLabel;
          }
        });
      });
    } catch (e) {
      console.warn('[IFC Picker]', e);
    }
  }

  ifcSearchInput?.addEventListener('input', poblarIfcPicker);

  // Escoger IFC haciendo clic en el mapa 3D
  const btnPickIfcMap = document.getElementById('btn-pick-ifc-map');
  btnPickIfcMap?.addEventListener('click', () => {
    showToast('Haz clic en el modelo 3D de la manzana en el mapa', 'info');
    const pickHandler = () => {
      if (state.models?.length) {
        const targetModel = state.models[0];
        selectedIfcId = targetModel.userData?.idModelo || targetModel.name;
        selectedIfcLabel = targetModel.name || `Modelo IFC (${selectedIfcId})`;
        if (selectedIfcBadge && selectedIfcLabelEl) {
          selectedIfcBadge.classList.remove('hidden');
          selectedIfcLabelEl.textContent = selectedIfcLabel;
        }
        showToast(`Manzana seleccionada: ${selectedIfcLabel}`, 'success');
      }
      state.map?.off('click', pickHandler);
    };
    state.map?.once('click', pickHandler);
  });

  // Nuevo IFC input
  const newIfcInput = document.getElementById('masivo-new-ifc-input');
  const btnSelectNewIfc = document.getElementById('btn-select-new-ifc');
  const newIfcNameLabel = document.getElementById('masivo-new-ifc-filename');
  btnSelectNewIfc?.addEventListener('click', () => newIfcInput?.click());
  newIfcInput?.addEventListener('change', () => {
    selectedNewIfcFile = newIfcInput.files?.[0] || null;
    if (newIfcNameLabel) {
      newIfcNameLabel.textContent = selectedNewIfcFile
        ? `📦 ${selectedNewIfcFile.name} (${(selectedNewIfcFile.size / 1024 / 1024).toFixed(2)} MB)`
        : 'Ningún archivo seleccionado';
    }
  });

  // Botón Ejecutar Importación Masiva
  const btnEjecutar = document.getElementById('btn-ejecutar-importacion');
  const importStatus = document.getElementById('masivo-import-status');

  btnEjecutar?.addEventListener('click', async () => {
    if (!masivoGeojsonFile) {
      showToast('Selecciona primero un archivo GeoJSON', 'warning');
      return;
    }

    const mode = document.querySelector('input[name="masivo-ifc-mode"]:checked')?.value;
    btnEjecutar.disabled = true;
    if (importStatus) importStatus.textContent = 'Procesando e importando puntos…';

    try {
      const payload = {
        geojson: {
          filename: masivoGeojsonFile.name,
          base64: await fileToBase64(masivoGeojsonFile)
        },
        anioRegistro: new Date().getFullYear(),
        idModelo: mode === 'existente' ? selectedIfcId : null,
        nuevoIfc: null
      };

      if (mode === 'nuevo') {
        if (!selectedNewIfcFile) throw new Error('Selecciona el archivo .IFC a subir');
        payload.nuevoIfc = {
          filename: selectedNewIfcFile.name,
          base64: await fileToBase64(selectedNewIfcFile),
          nombre: document.getElementById('masivo-new-ifc-nombre')?.value.trim() || 'Nueva Manzana',
          categoria: document.getElementById('masivo-new-ifc-cat')?.value || 'Manzanas'
        };
      }

      const res = await authFetch(BASE + '/api/geojson/importar-masivo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Error al importar');

      showToast(`✅ ${data.importados || data.totalPuntos} puntos importados y vinculados`, 'success');
      if (importStatus) importStatus.textContent = `Completado: ${data.importados} nuevos, ${data.actualizados} actualizados.`;

      // Refrescar mapa
      window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
      setTimeout(() => {
        switchMode('editor');
      }, 1000);
    } catch (err) {
      console.error('[Import Masivo]', err);
      showToast('Error: ' + err.message, 'error');
      if (importStatus) importStatus.textContent = '';
    } finally {
      btnEjecutar.disabled = false;
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── MODO 2: EDITOR DE FICHA Y MULTIMEDIA POR PUNTO ─────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════
  let activeFeature = null;
  let activeCodigoRegistro = null;
  let editorFotos = [];
  let editorAudios = [];
  let editorVideos = [];
  let editorPdfs = [];

  const puntoSelect = document.getElementById('editor-punto-select');
  const puntoCard = document.getElementById('editor-punto-card');
  const mediaForms = document.getElementById('editor-media-forms');

  function getCodeFromFeature(f) {
    if (!f || !f.properties) return null;
    const p = f.properties;
    return p.codigoRegistro || p.codigo_registro || p.codigo || p.ID || p.id || null;
  }

  async function poblarPuntosSelect(selectedCodigo = null) {
    if (!puntoSelect) return;
    try {
      let fc = state.cachedFichasGeoJSON;
      if (!fc || !fc.features?.length) {
        const res = await fetch('/data/fichas.geojson?t=' + Date.now());
        if (res.ok) fc = await res.json();
      }
      if (!fc?.features?.length) return;
      state.cachedFichasGeoJSON = fc;

      const normSel = selectedCodigo ? String(selectedCodigo).trim().toUpperCase() : null;

      puntoSelect.innerHTML = '<option value="">-- Elige un punto o haz clic en el mapa --</option>' +
        fc.features.map(f => {
          const p = f.properties || {};
          const cod = getCodeFromFeature(f) || 'Sin código';
          const tit = p.entrevistado || p.nombre_entrevistado || p.informante || p.apellidosFamilia || p.apellidos_familia || p.sectorComunidad || p.sector || cod;
          const isSel = (normSel && String(cod).trim().toUpperCase() === normSel);
          return `<option value="${esc(cod)}" ${isSel ? 'selected' : ''}>${esc(cod)} - ${esc(tit)}</option>`;
        }).join('');

      const targetCod = selectedCodigo || activeCodigoRegistro || getCodeFromFeature(fc.features[0]);
      if (targetCod) {
        seleccionarPuntoPorCodigo(targetCod, !!selectedCodigo);
      }
    } catch (e) {
      console.warn('[Puntos Select]', e);
    }
  }

  async function seleccionarPuntoPorCodigo(cod, shouldCenter = true) {
    if (!cod) return;
    let fc = state.cachedFichasGeoJSON;
    if (!fc || !Array.isArray(fc.features)) {
      try {
        const res = await fetch('/data/fichas.geojson?t=' + Date.now());
        if (res.ok) fc = await res.json();
        state.cachedFichasGeoJSON = fc;
      } catch (_) {}
    }
    if (!fc || !Array.isArray(fc.features)) return;

    const normCod = String(cod).trim().toUpperCase();
    const feat = fc.features.find(f => {
      const c = getCodeFromFeature(f);
      return c && String(c).trim().toUpperCase() === normCod;
    });
    if (!feat) return;

    activeFeature = feat;
    activeCodigoRegistro = getCodeFromFeature(feat) || cod;
    const p = feat.properties || {};

    // Sincronizar select
    if (puntoSelect) {
      puntoSelect.value = activeCodigoRegistro;
    }

    // Mostrar card del punto y formulario completo
    puntoCard?.classList.remove('hidden');
    mediaForms?.classList.remove('hidden');

    const codeEl = document.getElementById('editor-card-code');
    const ifcEl = document.getElementById('editor-card-ifc');
    const titEl = document.getElementById('editor-card-title');
    const subEl = document.getElementById('editor-card-sub');
    if (codeEl) codeEl.textContent = activeCodigoRegistro;
    if (ifcEl) ifcEl.textContent = p.idModelo != null ? `IFC #${p.idModelo}` : 'Sin IFC';
    if (titEl) titEl.textContent = p.entrevistado || p.nombre_entrevistado || p.apellidosFamilia || p.apellidos_familia || 'Vivienda';
    if (subEl) subEl.textContent = p.sectorComunidad || p.sector_comunidad || p.fechaRecojo || 'Registrado';

    // Rellenar campos de texto de la encuesta
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val ?? '';
    };

    setVal('editor-field-entrevistado', p.entrevistado || p.nombre_entrevistado || p.apellidosFamilia || p.apellidos_familia || '');
    setVal('editor-field-sector', p.sectorComunidad || p.sector_comunidad || p.sector || '');
    setVal('editor-field-estudiante', p.estudiante || p.encuestador || p.observador || '');
    setVal('editor-field-anio', p.anioConstruccion || p.anio_construccion || p.antiguedad || '');

    const selEstado = document.getElementById('editor-field-conservacion');
    if (selEstado) {
      const e = String(p.estadoConservacion || p.estado_conservacion || '').toLowerCase();
      if (e.includes('buen') || e.includes('excel')) selEstado.value = 'Bueno';
      else if (e.includes('mal') || e.includes('crit')) selEstado.value = 'Malo';
      else selEstado.value = 'Regular';
    }

    setVal('editor-field-muros', p.materialMuros || p.material_muros || p.muros || '');
    setVal('editor-field-techo', p.materialTecho || p.material_techo || p.techo || '');
    const usoRaw = p.usoActual || p.uso_actual;
    setVal('editor-field-uso', Array.isArray(usoRaw) ? usoRaw.join(', ') : (usoRaw || ''));
    const danosRaw = p.danosVisibles || p.danos_visibles;
    setVal('editor-field-danos', Array.isArray(danosRaw) ? danosRaw.join(', ') : (danosRaw || p.observacionesDanos || p.observaciones_danos || ''));
    setVal('editor-field-historia', p.historiaTexto || p.historia_texto || p.observacionesAdicionales || p.descripcion || '');

    // Cargar multimedia existente
    editorFotos = Array.isArray(p.fotos) ? p.fotos.map(f => ({ url: f.url, label: f.label || 'Foto' })) : [];
    editorVideos = Array.isArray(p.videos) ? p.videos.map(v => ({ url: v.url, label: v.label || 'Video' })) : [];
    editorPdfs = Array.isArray(p.pdfs) ? p.pdfs.map(d => ({ url: d.url, label: d.label || 'PDF' })) : [];
    const rawEditorAudios = Array.isArray(p.audios) ? p.audios : (p.audioHistoriaUrl ? [{ url: p.audioHistoriaUrl, label: 'Nota de voz' }] : []);
    editorAudios = rawEditorAudios.filter(a => a && (a.url || typeof a === 'string')).map((a, i) => ({
      url: typeof a === 'string' ? a : a.url,
      label: (typeof a === 'object' && a.label) ? a.label : `Audio ${i + 1}`
    }));

    renderEditorFotos();
    renderEditorAudios();
    renderEditorVideos();
    renderEditorPdfs();

    // Centrado inteligente en 3D
    if (shouldCenter && feat.geometry?.coordinates && state.map) {
      centrarFoco3D(state.map, feat.geometry.coordinates);
    }
  }

  puntoSelect?.addEventListener('change', (e) => {
    if (e.target.value) seleccionarPuntoPorCodigo(e.target.value, true);
  });

  // Botón "Clic en cualquier punto del mapa"
  document.getElementById('btn-editor-pick-map')?.addEventListener('click', () => {
    showToast('Haz clic en cualquier punto de la encuesta en el mapa', 'info');
  });

  // Escuchar evento personalizado bim-edit-point (disparado desde popup o mapa)
  window.addEventListener('bim-edit-point', (e) => {
    const cod = e.detail?.codigoRegistro;
    const silent = e.detail?.silent === true;
    if (cod) {
      poblarPuntosSelect(cod);
      seleccionarPuntoPorCodigo(cod, !silent);
    }
  });

  // Post-importación masiva: ir al editor y recargar puntos
  window.addEventListener('bim-switch-to-editor', () => {
    switchMode('editor');
    setTimeout(() => poblarPuntosSelect(), 300);
  });

  window.addEventListener('bim-geojson-imported', (e) => {
    const count = e.detail?.count || 0;
    switchMode('editor');
    setTimeout(() => poblarPuntosSelect(), 300);
    if (count > 0) showToast(`${count} puntos listos para editar`, 'success');
  });

  // Fotos
  const fotosInput = document.getElementById('editor-fotos-input');
  const fotosPreview = document.getElementById('editor-fotos-preview');
  document.getElementById('btn-editor-add-fotos')?.addEventListener('click', () => fotosInput?.click());
  fotosInput?.addEventListener('change', () => {
    Array.from(fotosInput.files || []).forEach((file) => {
      if (!checkFileSize(file, 'image')) return; // rechazar si supera 20 MB
      editorFotos.push({ file, label: `Foto ${editorFotos.length + 1}` });
    });
    renderEditorFotos();
  });

  function renderEditorFotos() {
    if (!fotosPreview) return;
    fotosPreview.innerHTML = editorFotos.map((f, i) => `
      <div class="ficha-foto-item">
        <label class="ficha-foto-cover" title="Foto de portada (aparece grande en el popup)">
          <input type="radio" name="editor-cover" class="editor-cover-radio" data-idx="${i}" ${i === 0 ? 'checked' : ''} />
          <span class="cover-star">${i === 0 ? '⭐' : '☆'}</span>
        </label>
        <span class="ficha-foto-name">${esc(f.file ? f.file.name : (f.label || 'Foto'))}</span>
        <input type="text" class="input input-sm ficha-foto-label" data-idx="${i}" value="${esc(f.label)}" placeholder="Etiqueta" />
        <button type="button" class="btn-remove-media" data-idx="${i}" title="Eliminar">✕</button>
      </div>
    `).join('');

    fotosPreview.querySelectorAll('.ficha-foto-label').forEach(inp => {
      inp.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.idx);
        if (editorFotos[idx]) editorFotos[idx].label = e.target.value;
      });
    });

    fotosPreview.querySelectorAll('.btn-remove-media').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        editorFotos.splice(idx, 1);
        renderEditorFotos();
      });
    });

    fotosPreview.querySelectorAll('.editor-cover-radio').forEach(radio => {
      radio.addEventListener('change', (e) => {
        const idx = Number(e.target.dataset.idx);
        if (idx > 0) {
          const item = editorFotos.splice(idx, 1)[0];
          editorFotos.unshift(item);
          renderEditorFotos();
        }
      });
    });
  }

  // Audio WhatsApp / MP3
  const audioInput = document.getElementById('editor-audio-input');
  const audioPreview = document.getElementById('editor-audio-preview');
  document.getElementById('btn-editor-add-audio')?.addEventListener('click', () => audioInput?.click());
  audioInput?.addEventListener('change', () => {
    Array.from(audioInput.files || []).forEach(file => {
      if (!checkFileSize(file, 'audio')) return;
      editorAudios.push({ file, label: file.name.replace(/\.[^/.]+$/, "") });
    });
    audioInput.value = '';
    renderEditorAudios();
  });

  function renderEditorAudios() {
    if (!audioPreview) return;
    if (!editorAudios.length) {
      audioPreview.innerHTML = '<span class="hint-text">Sin audios registrados</span>';
      return;
    }
    audioPreview.innerHTML = editorAudios.map((a, i) => {
      const src = a.file ? URL.createObjectURL(a.file) : a.url;
      return `
        <div class="ficha-audio-item">
          <div class="ficha-audio-header-row">
            <span class="ficha-audio-badge">🎙️ #${i + 1}</span>
            <input type="text" class="input input-sm editor-audio-label" data-aidx="${i}" value="${esc(a.label)}" placeholder="Etiqueta" style="flex:1;" />
            <button type="button" class="btn-remove-media" data-aidx="${i}" title="Quitar audio">✕</button>
          </div>
          <audio controls preload="none" style="width:100%;height:32px;margin-top:4px;" src="${esc(src)}"></audio>
        </div>
      `;
    }).join('');

    audioPreview.querySelectorAll('.editor-audio-label').forEach(inp => {
      inp.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.aidx);
        if (editorAudios[idx]) editorAudios[idx].label = e.target.value;
      });
    });

    audioPreview.querySelectorAll('.btn-remove-media').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.aidx);
        editorAudios.splice(idx, 1);
        renderEditorAudios();
      });
    });
  }

  // Videos
  const videosInput = document.getElementById('editor-videos-input');
  const videosPreview = document.getElementById('editor-videos-preview');
  document.getElementById('btn-editor-add-videos')?.addEventListener('click', () => videosInput?.click());
  videosInput?.addEventListener('change', () => {
    Array.from(videosInput.files || []).forEach(file => {
      if (!checkFileSize(file, 'video')) return; // rechazar si supera 200 MB
      editorVideos.push({ file, label: file.name });
    });
    renderEditorVideos();
  });

  function renderEditorVideos() {
    if (!videosPreview) return;
    videosPreview.innerHTML = editorVideos.map((v, i) => `
      <div class="ficha-foto-item">
        <span class="ficha-foto-name">🎬 ${esc(v.file ? v.file.name : (v.label || 'Video'))}</span>
        <button type="button" class="btn-remove-media" data-vidx="${i}" title="Eliminar">✕</button>
      </div>
    `).join('');
    videosPreview.querySelectorAll('.btn-remove-media').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.vidx);
        editorVideos.splice(idx, 1);
        renderEditorVideos();
      });
    });
  }

  // PDFs
  const pdfsInput = document.getElementById('editor-pdfs-input');
  const pdfsPreview = document.getElementById('editor-pdfs-preview');
  document.getElementById('btn-editor-add-pdfs')?.addEventListener('click', () => pdfsInput?.click());
  pdfsInput?.addEventListener('change', () => {
    Array.from(pdfsInput.files || []).forEach(file => {
      if (!checkFileSize(file, 'pdf')) return; // rechazar si supera 30 MB
      editorPdfs.push({ file, label: file.name });
    });
    renderEditorPdfs();
  });

  function renderEditorPdfs() {
    if (!pdfsPreview) return;
    pdfsPreview.innerHTML = editorPdfs.map((d, i) => `
      <div class="ficha-foto-item">
        <span class="ficha-foto-name">📄 ${esc(d.file ? d.file.name : (d.label || 'Documento'))}</span>
        <button type="button" class="btn-remove-media" data-pidx="${i}" title="Eliminar">✕</button>
      </div>
    `).join('');
    pdfsPreview.querySelectorAll('.btn-remove-media').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.pidx);
        editorPdfs.splice(idx, 1);
        renderEditorPdfs();
      });
    });
  }

  // Guardar Ficha Completa del Punto (Texto + Multimedia)
  const btnGuardarMedia = document.getElementById('btn-guardar-multimedia-punto');
  const saveMediaStatus = document.getElementById('editor-save-status');

  btnGuardarMedia?.addEventListener('click', async () => {
    if (!activeCodigoRegistro) {
      showToast('Selecciona un punto primero', 'warning');
      return;
    }

    btnGuardarMedia.disabled = true;
    if (saveMediaStatus) saveMediaStatus.textContent = 'Guardando cambios de la ficha…';

    try {
      const getInpVal = (id) => document.getElementById(id)?.value?.trim() || null;

      const payload = {
        codigoRegistro: activeCodigoRegistro,
        ficha: {
          entrevistado: getInpVal('editor-field-entrevistado'),
          sectorComunidad: getInpVal('editor-field-sector'),
          estudiante: getInpVal('editor-field-estudiante'),
          anioConstruccion: getInpVal('editor-field-anio'),
          estadoConservacion: document.getElementById('editor-field-conservacion')?.value || 'Regular',
          materialMuros: getInpVal('editor-field-muros'),
          materialTecho: getInpVal('editor-field-techo'),
          usoActual: getInpVal('editor-field-uso'),
          danosVisibles: getInpVal('editor-field-danos'),
          historiaTexto: getInpVal('editor-field-historia')
        },
        fotos: await Promise.all(editorFotos.map(async f => {
          if (f.file) return { filename: f.file.name, label: f.label, base64: await fileToBase64(f.file) };
          return { url: f.url, label: f.label };
        })),
        audios: await Promise.all(editorAudios.map(async (a, i) => {
          if (a.file) return { filename: a.file.name, label: a.label || `Audio ${i + 1}`, base64: await fileToBase64(a.file) };
          return { url: a.url, label: a.label || `Audio ${i + 1}` };
        })),
        audio: editorAudios.length > 0
          ? (editorAudios[0].file
              ? { filename: editorAudios[0].file.name, base64: await fileToBase64(editorAudios[0].file) }
              : { url: editorAudios[0].url })
          : null,
        videos: await Promise.all(editorVideos.map(async v => {
          if (v.file) return { filename: v.file.name, label: v.label, base64: await fileToBase64(v.file) };
          return { url: v.url, label: v.label };
        })),
        pdfs: await Promise.all(editorPdfs.map(async d => {
          if (d.file) return { filename: d.file.name, label: d.label, base64: await fileToBase64(d.file) };
          return { url: d.url, label: d.label };
        }))
      };

      const res = await authFetch(BASE + '/api/punto/multimedia', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Error al guardar');

      showToast(`✅ Ficha ${activeCodigoRegistro} guardada correctamente`, 'success');
      if (saveMediaStatus) saveMediaStatus.textContent = '¡Ficha y multimedia guardadas!';

      // Actualizar capa en el mapa y reabrir el popup con datos frescos
      window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
      if (activeFeature && data.properties) {
        activeFeature.properties = data.properties;
        openFichaPopup(state, activeFeature);
      }
    } catch (err) {
      showToast('Error: ' + err.message, 'error');
      if (saveMediaStatus) saveMediaStatus.textContent = '';
    } finally {
      btnGuardarMedia.disabled = false;
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── MODO 3: FORMULARIO INDIVIDUAL MANUAL ───────────────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════
  const formManual = document.getElementById('form-ficha');
  formManual?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const codigo = document.getElementById('ficha-codigo')?.value.trim();
    const statusEl = document.getElementById('ficha-status');
    const submitBtn = document.getElementById('btn-guardar-ficha');
    if (!codigo) { showToast('El código es requerido', 'error'); return; }

    submitBtn.disabled = true;
    if (statusEl) statusEl.textContent = 'Guardando…';

    try {
      const payload = {
        codigoRegistro: codigo,
        anioRegistro: Number(document.getElementById('ficha-anio-registro')?.value) || 2026,
        lat: document.getElementById('ficha-lat')?.value || null,
        lng: document.getElementById('ficha-lng')?.value || null,
        ficha: {
          sectorComunidad: document.getElementById('ficha-sector')?.value.trim() || null,
          apellidosFamilia: document.getElementById('ficha-nombre')?.value.trim() || null,
          materialMuros: document.getElementById('ficha-muros')?.value || null,
          materialTecho: document.getElementById('ficha-techo')?.value || null,
          estadoConservacion: document.getElementById('ficha-conservacion')?.value || null,
          historiaTexto: document.getElementById('ficha-historia-texto')?.value.trim() || null
        }
      };

      const res = await authFetch(BASE + '/api/subir-ficha', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Error al guardar');

      showToast(`Ficha ${codigo} guardada`, 'success');
      if (statusEl) statusEl.textContent = '¡Guardado con éxito!';
      window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
    } catch (err) {
      showToast('Error: ' + err.message, 'error');
      if (statusEl) statusEl.textContent = '';
    } finally {
      submitBtn.disabled = false;
    }
  });

  // Usar georef activo
  document.getElementById('btn-ficha-usar-georef')?.addEventListener('click', () => {
    const a = state.models?.[0]?.userData?.anchor || state.origin;
    if (a && Number.isFinite(a[0]) && Number.isFinite(a[1])) {
      document.getElementById('ficha-lat').value = Number(a[1]).toFixed(6);
      document.getElementById('ficha-lng').value = Number(a[0]).toFixed(6);
      showToast('Coordenadas tomadas del modelo activo', 'info');
    }
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // ── 🌟 MODAL FLOTANTE DE EDICIÓN DE PUNTO ─────────────────────────────────
  // ═══════════════════════════════════════════════════════════════════════════
  const pemOverlay = document.getElementById('modal-editar-punto');
  const btnPemClose = document.getElementById('btn-pem-close');
  const btnPemCancel = document.getElementById('btn-pem-cancel');
  const btnPemSave = document.getElementById('btn-pem-save');
  const pemStatus = document.getElementById('pem-save-status');

  let pemActiveFeature = null;
  let pemActiveCodigo = null;
  let pemVisible = true;
  let pemFotos = [];
  let pemAudios = [];
  let pemVideos = [];
  let pemPdfs = [];
  let pemCatastral = null; // {url,label} existente o {file,label} nuevo

  // ── Ojito de visibilidad pública (solo el administrador lo puede cambiar) ──
  function renderPemVisibilidad() {
    const row = document.getElementById('pem-visibilidad-row');
    const eye = document.getElementById('pem-visibilidad-eye');
    const title = document.getElementById('pem-visibilidad-title');
    const hint = document.getElementById('pem-visibilidad-hint');
    const toggle = document.getElementById('pem-visibilidad-toggle');
    const input = document.getElementById('pem-field-visible');
    if (!row) return;

    const admin = isAdmin();
    if (eye) eye.textContent = pemVisible ? '👁️' : '🙈';
    if (title) title.textContent = pemVisible ? 'Visible para el público' : 'Oculto para el público';
    if (hint) {
      hint.textContent = admin
        ? (pemVisible
            ? 'El público ve toda la información. Apaga el ojito para dejar solo fotos + Ficha catastral.'
            : 'El público solo verá fotos y la Ficha catastral. El punto sigue en el mapa.')
        : 'Solo el administrador puede cambiar la visibilidad del contenido.';
    }
    row.classList.toggle('is-hidden', !pemVisible);
    if (toggle) {
      toggle.classList.toggle('active', pemVisible);
      toggle.title = admin
        ? (pemVisible ? 'Contenido visible (clic para ocultar el detalle)' : 'Contenido oculto (clic para mostrar todo)')
        : 'Solo el administrador puede cambiarlo';
      toggle.classList.toggle('disabled', !admin);
      toggle.style.pointerEvents = admin ? '' : 'none';
      toggle.style.opacity = admin ? '' : '0.55';
    }
    if (input) {
      input.checked = pemVisible;
      input.disabled = !admin;
    }
  }

  function closePemModal() {
    if (!pemOverlay) return;
    pemOverlay.classList.remove('pem-visible');
    setTimeout(() => pemOverlay.classList.add('hidden'), 220);
  }

  btnPemClose?.addEventListener('click', closePemModal);
  btnPemCancel?.addEventListener('click', closePemModal);

  // Ojito: solo el administrador puede encenderlo/apagarlo
  document.getElementById('pem-field-visible')?.addEventListener('change', (e) => {
    if (!isAdmin()) {
      e.target.checked = pemVisible;
      showToast('🔐 Solo el administrador puede cambiar la visibilidad', 'warning');
      return;
    }
    pemVisible = !!e.target.checked;
    renderPemVisibilidad();
  });
  pemOverlay?.addEventListener('click', (e) => {
    if (e.target === pemOverlay) closePemModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pemOverlay && !pemOverlay.classList.contains('hidden')) {
      closePemModal();
    }
  });

  // Pestañas internas del modal
  document.querySelectorAll('.pem-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pem-tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.pem-tab-content').forEach(c => {
        c.classList.remove('active');
        c.classList.add('hidden');
      });
      btn.classList.add('active');
      const targetContent = document.getElementById(`pem-tab-${btn.dataset.pemtab}`);
      if (targetContent) {
        targetContent.classList.remove('hidden');
        targetContent.classList.add('active');
      }
    });
  });

  function openPemModal(feature, codigo) {
    if (!pemOverlay || !feature) return;
    pemActiveFeature = feature;
    pemActiveCodigo = codigo || getCodeFromFeature(feature) || 'Sin código';
    const p = feature.properties || {};

    // Ojito de visibilidad pública (por defecto visible si el campo no existe)
    pemVisible = esVisiblePublico(feature);
    renderPemVisibilidad();

    // Header
    const codeBadge = document.getElementById('pem-code');
    const titleEl = document.getElementById('pem-title');
    const subEl = document.getElementById('pem-subtitle');
    if (codeBadge) codeBadge.textContent = pemActiveCodigo;
    if (titleEl) titleEl.textContent = p.entrevistado || p.nombre_entrevistado || p.apellidosFamilia || 'Vivienda';
    if (subEl) subEl.textContent = p.sectorComunidad || p.sector_comunidad || p.sector || 'Andahuaylillas';

    // Resetear a la primera pestaña (Datos)
    document.querySelector('.pem-tab[data-pemtab="datos"]')?.click();

    // Rellenar campos
    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.value = val ?? '';
    };

    setVal('pem-field-entrevistado', p.entrevistado || p.nombre_entrevistado || p.apellidosFamilia || p.apellidos_familia || '');
    setVal('pem-field-sector', p.sectorComunidad || p.sector_comunidad || p.sector || '');
    setVal('pem-field-estudiante', p.estudiante || p.encuestador || p.observador || '');
    setVal('pem-field-anio', p.anioConstruccion || p.anio_construccion || p.antiguedad || '');

    const selEstado = document.getElementById('pem-field-conservacion');
    if (selEstado) {
      const e = String(p.estadoConservacion || p.estado_conservacion || '').toLowerCase();
      if (e.includes('buen') || e.includes('excel')) selEstado.value = 'Bueno';
      else if (e.includes('mal') || e.includes('crit')) selEstado.value = 'Malo';
      else selEstado.value = 'Regular';
    }

    setVal('pem-field-muros', p.materialMuros || p.material_muros || p.muros || '');
    setVal('pem-field-techo', p.materialTecho || p.material_techo || p.techo || '');
    const usoRaw = p.usoActual || p.uso_actual;
    setVal('pem-field-uso', Array.isArray(usoRaw) ? usoRaw.join(', ') : (usoRaw || ''));
    const danosRaw = p.danosVisibles || p.danos_visibles;
    setVal('pem-field-danos', Array.isArray(danosRaw) ? danosRaw.join(', ') : (danosRaw || p.observacionesDanos || ''));
    setVal('pem-field-historia', p.historiaTexto || p.historia_texto || p.observacionesAdicionales || p.descripcion || '');

    // Cargar multimedia
    pemFotos = Array.isArray(p.fotos) ? p.fotos.map(f => ({ url: f.url, label: f.label || 'Foto' })) : [];
    pemVideos = Array.isArray(p.videos) ? p.videos.map(v => ({ url: v.url, label: v.label || 'Video' })) : [];
    pemPdfs = Array.isArray(p.pdfs) ? p.pdfs.map(d => ({ url: d.url, label: d.label || 'PDF' })) : [];
    pemCatastral = (p.fichaCatastralPdf && p.fichaCatastralPdf.url)
      ? { url: p.fichaCatastralPdf.url, label: p.fichaCatastralPdf.label || 'FICHA CATASTRAL' }
      : null;
    
    const rawPemAudios = Array.isArray(p.audios) ? p.audios : (p.audioHistoriaUrl ? [{ url: p.audioHistoriaUrl, label: 'Nota de voz · Historia oral' }] : []);
    pemAudios = rawPemAudios.filter(a => a && (a.url || typeof a === 'string')).map((a, i) => ({
      url: typeof a === 'string' ? a : a.url,
      label: (typeof a === 'object' && a.label) ? a.label : `Nota de voz ${i + 1}`
    }));

    renderPemFotos();
    renderPemAudios();
    renderPemVideos();
    renderPemPdfs();
    renderPemCatastral();

    if (pemStatus) pemStatus.textContent = '';

    // Mostrar overlay
    pemOverlay.classList.remove('hidden');
    requestAnimationFrame(() => pemOverlay.classList.add('pem-visible'));
  }

  // Modal Fotos
  const pemFotosInput = document.getElementById('pem-fotos-input');
  const pemFotosPreview = document.getElementById('pem-fotos-preview');
  document.getElementById('btn-pem-add-fotos')?.addEventListener('click', () => pemFotosInput?.click());
  pemFotosInput?.addEventListener('change', () => {
    Array.from(pemFotosInput.files || []).forEach(file => {
      if (!checkFileSize(file, 'image')) return;
      pemFotos.push({ file, label: `Foto ${pemFotos.length + 1}` });
    });
    renderPemFotos();
  });

  function renderPemFotos() {
    if (!pemFotosPreview) return;
    pemFotosPreview.innerHTML = pemFotos.map((f, i) => `
      <div class="ficha-foto-item">
        <label class="ficha-foto-cover" title="Foto de portada (aparece grande en el popup)">
          <input type="radio" name="pem-cover" class="pem-cover-radio" data-idx="${i}" ${i === 0 ? 'checked' : ''} />
          <span class="cover-star">${i === 0 ? '⭐' : '☆'}</span>
        </label>
        <span class="ficha-foto-name">${esc(f.file ? f.file.name : (f.label || 'Foto'))}</span>
        <input type="text" class="input input-sm pem-foto-label" data-idx="${i}" value="${esc(f.label)}" placeholder="Etiqueta" />
        <button type="button" class="btn-remove-media" data-idx="${i}" title="Eliminar">✕</button>
      </div>
    `).join('');

    pemFotosPreview.querySelectorAll('.pem-foto-label').forEach(inp => {
      inp.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.idx);
        if (pemFotos[idx]) pemFotos[idx].label = e.target.value;
      });
    });

    pemFotosPreview.querySelectorAll('.btn-remove-media').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.idx);
        pemFotos.splice(idx, 1);
        renderPemFotos();
      });
    });

    pemFotosPreview.querySelectorAll('.pem-cover-radio').forEach(radio => {
      radio.addEventListener('change', (e) => {
        const idx = Number(e.target.dataset.idx);
        if (idx > 0) {
          const item = pemFotos.splice(idx, 1)[0];
          pemFotos.unshift(item);
          renderPemFotos();
        }
      });
    });
  }

  // Modal Audio
  const pemAudioInput = document.getElementById('pem-audio-input');
  const pemAudioPreview = document.getElementById('pem-audio-preview');
  document.getElementById('btn-pem-add-audio')?.addEventListener('click', () => pemAudioInput?.click());
  pemAudioInput?.addEventListener('change', () => {
    Array.from(pemAudioInput.files || []).forEach(file => {
      if (!checkFileSize(file, 'audio')) return;
      pemAudios.push({ file, label: file.name.replace(/\.[^/.]+$/, "") });
    });
    pemAudioInput.value = '';
    renderPemAudios();
  });

  function renderPemAudios() {
    if (!pemAudioPreview) return;
    if (!pemAudios.length) {
      pemAudioPreview.innerHTML = '<span class="hint-text" style="padding:8px 0;display:block;">Sin notas de voz registradas. Haz clic en "Añadir notas de voz / audios" para subir grabaciones.</span>';
      return;
    }
    pemAudioPreview.innerHTML = pemAudios.map((a, i) => {
      const src = a.file ? URL.createObjectURL(a.file) : a.url;
      return `
        <div class="ficha-audio-item">
          <div class="ficha-audio-header-row">
            <span class="ficha-audio-badge">🎙️ #${i + 1}</span>
            <input type="text" class="input input-sm pem-audio-label" data-aidx="${i}" value="${esc(a.label)}" placeholder="Título / Testimonio (ej. Entrevista al titular)" style="flex:1;" />
            <button type="button" class="btn-remove-media" data-aidx="${i}" title="Eliminar audio">✕</button>
          </div>
          <div class="ficha-audio-player-wrap">
            <audio controls preload="none" style="width:100%;height:32px;margin-top:4px;" src="${esc(src)}"></audio>
          </div>
        </div>
      `;
    }).join('');

    pemAudioPreview.querySelectorAll('.pem-audio-label').forEach(inp => {
      inp.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.aidx);
        if (pemAudios[idx]) pemAudios[idx].label = e.target.value;
      });
    });

    pemAudioPreview.querySelectorAll('.btn-remove-media').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.aidx);
        pemAudios.splice(idx, 1);
        renderPemAudios();
      });
    });
  }

  // Modal Videos
  const pemVideosInput = document.getElementById('pem-videos-input');
  const pemVideosPreview = document.getElementById('pem-videos-preview');
  document.getElementById('btn-pem-add-videos')?.addEventListener('click', () => pemVideosInput?.click());
  pemVideosInput?.addEventListener('change', () => {
    Array.from(pemVideosInput.files || []).forEach(file => {
      if (!checkFileSize(file, 'video')) return;
      pemVideos.push({ file, label: file.name });
    });
    renderPemVideos();
  });

  function renderPemVideos() {
    if (!pemVideosPreview) return;
    pemVideosPreview.innerHTML = pemVideos.map((v, i) => `
      <div class="ficha-foto-item">
        <span class="ficha-foto-name">🎬 ${esc(v.file ? v.file.name : (v.label || 'Video'))}</span>
        <button type="button" class="btn-remove-media" data-vidx="${i}" title="Eliminar">✕</button>
      </div>
    `).join('');
    pemVideosPreview.querySelectorAll('.btn-remove-media').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.vidx);
        pemVideos.splice(idx, 1);
        renderPemVideos();
      });
    });
  }

  // Modal PDFs
  const pemPdfsInput = document.getElementById('pem-pdfs-input');
  const pemPdfsPreview = document.getElementById('pem-pdfs-preview');
  document.getElementById('btn-pem-add-pdfs')?.addEventListener('click', () => pemPdfsInput?.click());
  pemPdfsInput?.addEventListener('change', () => {
    Array.from(pemPdfsInput.files || []).forEach(file => {
      if (!checkFileSize(file, 'pdf')) return;
      pemPdfs.push({ file, label: file.name });
    });
    renderPemPdfs();
  });

  function renderPemPdfs() {
    if (!pemPdfsPreview) return;
    pemPdfsPreview.innerHTML = pemPdfs.map((d, i) => `
      <div class="ficha-foto-item">
        <span class="ficha-foto-name">📄 ${esc(d.file ? d.file.name : (d.label || 'Documento'))}</span>
        <button type="button" class="btn-remove-media" data-pidx="${i}" title="Eliminar">✕</button>
      </div>
    `).join('');
    pemPdfsPreview.querySelectorAll('.btn-remove-media').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.pidx);
        pemPdfs.splice(idx, 1);
        renderPemPdfs();
      });
    });
  }

  // ── Ficha catastral (un único PDF por encuesta) ──────────────────────────
  const pemCatastralInput = document.getElementById('pem-catastral-input');
  const pemCatastralPreview = document.getElementById('pem-catastral-preview');
  document.getElementById('btn-pem-add-catastral')?.addEventListener('click', () => pemCatastralInput?.click());
  pemCatastralInput?.addEventListener('change', () => {
    const file = pemCatastralInput.files?.[0];
    if (!file) return;
    if (!checkFileSize(file, 'pdf')) { pemCatastralInput.value = ''; return; }
    pemCatastral = { file, label: 'FICHA CATASTRAL' };
    pemCatastralInput.value = '';
    renderPemCatastral();
  });

  function renderPemCatastral() {
    if (!pemCatastralPreview) return;
    if (!pemCatastral) {
      pemCatastralPreview.innerHTML = '<span class="hint-text" style="font-size:0.72rem;color:var(--clr-text-2);">Sin ficha catastral subida.</span>';
      return;
    }
    const nombre = pemCatastral.file ? pemCatastral.file.name : (pemCatastral.label || 'fichacatastral.pdf');
    const url = pemCatastral.file ? '' : pemCatastral.url;
    pemCatastralPreview.innerHTML = `
      <div class="ficha-foto-item">
        <span class="ficha-foto-name">🏛️ ${esc(nombre)}</span>
        ${url ? `<a class="btn-tbl-action action-fly" href="${esc(url)}" target="_blank" rel="noopener" title="Abrir PDF" style="text-decoration:none;">📄</a>` : ''}
        <button type="button" class="btn-remove-media" id="btn-pem-del-catastral" title="Quitar ficha catastral">✕</button>
      </div>`;
    document.getElementById('btn-pem-del-catastral')?.addEventListener('click', () => {
      pemCatastral = null;
      renderPemCatastral();
    });
  }

  // Guardar desde el modal
  btnPemSave?.addEventListener('click', async () => {
    if (!pemActiveCodigo) {
      showToast('No hay un punto seleccionado', 'warning');
      return;
    }

    btnPemSave.disabled = true;
    if (pemStatus) pemStatus.textContent = 'Guardando cambios…';

    try {
      const getInpVal = (id) => document.getElementById(id)?.value?.trim() || null;

      const payload = {
        codigoRegistro: pemActiveCodigo,
        ficha: {
          entrevistado: getInpVal('pem-field-entrevistado'),
          sectorComunidad: getInpVal('pem-field-sector'),
          estudiante: getInpVal('pem-field-estudiante'),
          anioConstruccion: getInpVal('pem-field-anio'),
          estadoConservacion: document.getElementById('pem-field-conservacion')?.value || 'Regular',
          materialMuros: getInpVal('pem-field-muros'),
          materialTecho: getInpVal('pem-field-techo'),
          usoActual: getInpVal('pem-field-uso'),
          danosVisibles: getInpVal('pem-field-danos'),
          historiaTexto: getInpVal('pem-field-historia'),
          visiblePublico: pemVisible
        },
        fotos: await Promise.all(pemFotos.map(async f => {
          if (f.file) return { filename: f.file.name, label: f.label, base64: await fileToBase64(f.file) };
          return { url: f.url, label: f.label };
        })),
        audios: await Promise.all(pemAudios.map(async (a, i) => {
          if (a.file) return { filename: a.file.name, label: a.label || `Nota de voz ${i + 1}`, base64: await fileToBase64(a.file) };
          return { url: a.url, label: a.label || `Nota de voz ${i + 1}` };
        })),
        audio: pemAudios.length > 0
          ? (pemAudios[0].file
              ? { filename: pemAudios[0].file.name, base64: await fileToBase64(pemAudios[0].file) }
              : { url: pemAudios[0].url })
          : null,
        videos: await Promise.all(pemVideos.map(async v => {
          if (v.file) return { filename: v.file.name, label: v.label, base64: await fileToBase64(v.file) };
          return { url: v.url, label: v.label };
        })),
        pdfs: await Promise.all(pemPdfs.map(async d => {
          if (d.file) return { filename: d.file.name, label: d.label, base64: await fileToBase64(d.file) };
          return { url: d.url, label: d.label };
        })),
        // Ficha catastral: un único PDF por encuesta (null = quitarla)
        fichaCatastral: pemCatastral
          ? (pemCatastral.file
              ? { filename: pemCatastral.file.name, label: 'FICHA CATASTRAL', base64: await fileToBase64(pemCatastral.file) }
              : { url: pemCatastral.url, label: pemCatastral.label || 'FICHA CATASTRAL' })
          : null
      };

      const res = await authFetch(BASE + '/api/punto/multimedia', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Error al guardar');

      showToast(`✅ Ficha ${pemActiveCodigo} guardada correctamente`, 'success');
      if (pemStatus) pemStatus.textContent = '¡Guardado con éxito!';

      closePemModal();
      window.dispatchEvent(new CustomEvent('bim-fichas-updated'));

      if (pemActiveFeature && data.properties) {
        pemActiveFeature.properties = data.properties;
        openFichaPopup(state, pemActiveFeature);
      }
    } catch (err) {
      showToast('Error: ' + err.message, 'error');
      if (pemStatus) pemStatus.textContent = '';
    } finally {
      btnPemSave.disabled = false;
    }
  });

  // ── Eliminar punto → se mueve al histórico (restaurable) ────────────────
  const btnPemDelete = document.getElementById('btn-pem-delete');

  btnPemDelete?.addEventListener('click', async () => {
    if (!pemActiveCodigo) {
      showToast('No hay un punto seleccionado', 'warning');
      return;
    }

    const ejecutar = async (motivo) => {
      btnPemDelete.disabled = true;
      if (pemStatus) pemStatus.textContent = 'Moviendo al histórico…';
      try {
        const res = await authFetch(BASE + '/api/punto/eliminar', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ codigoRegistro: pemActiveCodigo, motivo })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || 'Error al eliminar');

        showToast(`🗑️ Punto ${pemActiveCodigo} movido al histórico (restaurable desde 📜 Histórico del Gestor)`, 'success');
        closePemModal();
        window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
        window.dispatchEvent(new CustomEvent('bim-ifc-updated'));
      } catch (err) {
        showToast('Error: ' + err.message, 'error');
        if (pemStatus) pemStatus.textContent = '';
      } finally {
        btnPemDelete.disabled = false;
      }
    };

    const hoy = new Date().toLocaleDateString('en-CA'); // AAAA-MM-DD local
    const html = `
      <p class="ifcm-dialog-text">El punto <strong class="mono">${esc(pemActiveCodigo)}</strong> se quitará del mapa y quedará guardado en el histórico de hoy:</p>
      <p class="ifcm-dialog-path mono">public/ifc/historico/${hoy}/</p>
      <p class="ifcm-dialog-text">Nada se borra: podrás restaurarlo desde <strong>📜 Histórico</strong> del Gestor de Modelos IFC.</p>
      <label class="ifcm-dialog-label">Motivo / nota (opcional):</label>
      <input type="text" class="gm-input" id="pem-dlg-motivo" placeholder="Ej: Punto duplicado, dato de prueba…" />`;

    if (window.bimDialogo) {
      window.bimDialogo({
        titulo: `Eliminar "${esc(pemActiveCodigo)}"`, icono: '🗑️', html,
        botones: [
          { etiqueta: 'Cancelar' },
          {
            etiqueta: '🗑️ Eliminar (va al histórico)', clase: 'btn-gm-danger',
            onClick: async (cerrar) => {
              const motivo = document.getElementById('pem-dlg-motivo')?.value.trim() || '';
              cerrar();
              await ejecutar(motivo);
            }
          }
        ]
      });
    } else if (window.confirm(`¿Eliminar el punto ${pemActiveCodigo}? Se moverá al histórico (restaurable).`)) {
      await ejecutar('');
    }
  });

  // Escuchar apertura del modal (solo si hay sesión activa)
  window.addEventListener('bim-open-editor-modal', (e) => {
    if (!getSession()) {
      showToast('🔒 Debes iniciar sesión para editar', 'warning');
      document.getElementById('auth-chip-btn')?.click();
      return;
    }
    const feat = e.detail?.feature;
    const cod = e.detail?.codigoRegistro;
    if (feat) {
      openPemModal(feat, cod);
    } else if (cod) {
      let fc = state.cachedFichasGeoJSON;
      const found = fc?.features?.find(f => {
        const c = getCodeFromFeature(f);
        return c && String(c).trim().toUpperCase() === String(cod).trim().toUpperCase();
      });
      if (found) openPemModal(found, cod);
    }
  });

  // ── Inicialización final (aquí ya están definidas todas las funciones) ──
  // Mostrar modo editor por defecto con los puntos cargados
  setTimeout(() => {
    switchMode('editor');
  }, 0);
}
