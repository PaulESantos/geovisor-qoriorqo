// ── ifc-manager.js ───────────────────────────────────────────────────────────
// Gestor de Modelos IFC (solo con sesión iniciada). Tres pestañas:
//
//   1. 📤 Subir / Reemplazar  → arrastrar archivos .ifc y publicarlos en el
//      catálogo (reemplazo de modelo existente o modelo nuevo).
//   2. 🗄️ Catálogo             → ver cada modelo con sus puntos vinculados,
//      cargarlo en el visor, reemplazarlo, archivar/eliminar (preguntando qué
//      hacer con los puntos), vincular puntos sin modelo y descargarlo.
//   3. 📜 Histórico            → carpetas por fecha con TODO lo que se sacó
//      de circulación; descargar y restaurar cualquier versión.
//
// Regla de oro: nada se borra sin quedar respaldado en el histórico.
// El backend está en server/ifc-store.js (endpoints /api/ifc/*).

import { showToast } from './toast.js';
import { getSession, authFetch } from './auth.js';
import { BASE } from './env.js';
import { escHtml as esc } from './sanitize.js';

export function setupIfcManager(state) {
  const overlay = document.getElementById('ifc-manager-overlay');
  const btnOpen = document.getElementById('btn-quick-ifc');
  if (!overlay) return;

  const dlgOverlay = document.getElementById('ifcm-dialog-overlay');
  const dlgCard = document.getElementById('ifcm-dialog-card');

  // ── estado interno ────────────────────────────────────────────────────────
  let gestion = null;          // respuesta de /api/ifc/gestion
  let historico = null;        // respuesta de /api/ifc/historico
  let filas = [];              // filas de la pestaña Subir
  let contadorFilas = 0;
  let reemplazoCode = null;    // modelo elegido para reemplazo rápido desde Catálogo
  let trabajando = false;

  // ── utilidades ────────────────────────────────────────────────────────────
  function fmtMB(bytes) {
    return (Number(bytes || 0) / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function fmtFecha(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleString('es-PE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch { return String(iso); }
  }

  function baseNombre(name) {
    return String(name || '').replace(/\.ifc$/i, '');
  }

  function camelSlug(s) {
    const words = String(s || '')
      .replace(/[Ññ]/g, 'n')
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9\s]+/g, ' ')
      .trim().split(/\s+/).filter(Boolean);
    if (!words.length) return '';
    return words.map((w, i) => i === 0 ? w.toLowerCase() : w[0].toUpperCase() + w.slice(1).toLowerCase()).join('').substring(0, 24);
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
      reader.onerror = () => reject(new Error('No se pudo leer el archivo'));
      reader.readAsDataURL(file);
    });
  }

  async function apiJson(path, opts = {}) {
    const res = await authFetch(BASE + path, opts);
    let data = null;
    try { data = await res.json(); } catch { /* respuesta sin JSON */ }
    if (!res.ok || (data && data.ok === false)) {
      const msg = (data && data.error) || `Error del servidor (${res.status})`;
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ── previsión del nombre con el que se guardará (espejo del servidor) ─────
  function preverNombreGuardado(filename, destinoCodigo) {
    let nombre = String(filename || 'modelo.ifc').replace(/[/\\?%*:|"<>]/g, '_').replace(/\.\./g, '_').trim().substring(0, 120);
    if (!/\.ifc$/i.test(nombre)) nombre += '.ifc';
    const ext = '.ifc';
    const base = nombre.slice(0, -ext.length);
    const target = destinoCodigo ? (gestion?.modelos || []).find((m) => m.codigoRegistro === destinoCodigo) : null;
    const archivoPropio = target ? String(target.file || '').toLowerCase() : null;

    const ocupado = (n) => {
      const nl = n.toLowerCase();
      if (archivoPropio && nl === archivoPropio) return false; // es el propio archivo del modelo
      if ((gestion?.modelos || []).some((m) => m.codigoRegistro !== (target && target.codigoRegistro) && String(m.file || '').toLowerCase() === nl)) return true;
      if ((gestion?.archivosEnDisco || []).some((x) => x.toLowerCase() === nl && x.toLowerCase() !== archivoPropio)) return true;
      return false;
    };

    if (!ocupado(nombre)) return { nombre, ajustado: false };
    const suf = camelSlug(target?.nombre || '') || 'v2';
    let cand = `${base}-${suf}${ext}`;
    let i = 2;
    while (ocupado(cand)) cand = `${base}-${suf}-${i++}${ext}`;
    return { nombre: cand, ajustado: true };
  }

  // ── sugerencia de destino por nombre (espejo del servidor) ────────────────
  // "A2.ifc" → Manzana A · "L1.ifc" → Manzana L · "Z1.ifc" → Manzana Z (verificar)
  function sugerirDestinoCliente(filename) {
    const base = String(filename || '').replace(/\.ifc$/i, '').toUpperCase();
    const m = base.match(/^([A-ZÑ]+?)(\d*)$/);
    if (!m) return null;
    const letras = m[1].replace(/Ñ/g, 'NN');
    const digitos = m[2] || '';
    const activos = (gestion?.modelos || []).filter((x) => x.estado === 'activo');

    const mz = activos.find((e) => e.nombre && new RegExp(`^manzana\\s+${letras}$`, 'i').test(String(e.nombre).trim()));
    if (mz) {
      return {
        codigoRegistro: mz.codigoRegistro,
        nombre: mz.nombre,
        confianza: letras === 'Z' && digitos ? 'media' : 'alta'
      };
    }
    if (letras === 'Z' && digitos) {
      const zn = activos.find((e) => e.nombre && new RegExp(`^zona\\s+${Number(digitos)}$`, 'i').test(String(e.nombre).trim()));
      if (zn) return { codigoRegistro: zn.codigoRegistro, nombre: zn.nombre, confianza: 'media' };
    }
    return null;
  }

  // ── abrir / cerrar ────────────────────────────────────────────────────────
  function openModal(prefillFiles) {
    if (!getSession()) {
      showToast('🔒 Inicia sesión para gestionar los modelos IFC', 'warning');
      document.getElementById('auth-chip-btn')?.click();
      return;
    }
    overlay.classList.remove('hidden');
    requestAnimationFrame(() => overlay.classList.add('ifcm-visible'));
    cargarGestion();
    if (prefillFiles && prefillFiles.length) {
      switchTab('subir');
      agregarArchivos(prefillFiles);
    }
  }

  function closeModal() {
    cerrarDialogo();
    overlay.classList.remove('ifcm-visible');
    setTimeout(() => overlay.classList.add('hidden'), 240);
  }

  btnOpen?.addEventListener('click', () => openModal());
  // La zona de subida del panel lateral delega aquí (ver ifc-loader.js)
  window.__bimIfcManagerOpen = (files) => openModal(files);

  document.getElementById('btn-ifcm-close')?.addEventListener('click', closeModal);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeModal(); });

  // ── pestañas ──────────────────────────────────────────────────────────────
  function switchTab(nombre) {
    overlay.querySelectorAll('.ifcm-tab').forEach((t) => t.classList.toggle('active', t.dataset.ifcmTab === nombre));
    document.getElementById('ifcm-panel-subir')?.classList.toggle('hidden', nombre !== 'subir');
    document.getElementById('ifcm-panel-catalogo')?.classList.toggle('hidden', nombre !== 'catalogo');
    document.getElementById('ifcm-panel-historico')?.classList.toggle('hidden', nombre !== 'historico');
    if (nombre === 'catalogo') cargarGestion();
    if (nombre === 'historico') cargarHistorico();
  }

  overlay.querySelectorAll('.ifcm-tab[data-ifcm-tab]').forEach((t) => {
    t.addEventListener('click', () => switchTab(t.dataset.ifcmTab));
  });

  // ── carga de datos ────────────────────────────────────────────────────────
  async function cargarGestion(force = false) {
    if (gestion && !force) { renderCatalogo(); return; }
    try {
      gestion = await apiJson('/api/ifc/gestion');
      renderCatalogo();
    } catch (e) {
      showToast('No se pudo cargar el catálogo: ' + e.message, 'error');
    }
  }

  async function cargarHistorico(force = false) {
    if (historico && !force) { renderHistorico(); return; }
    try {
      historico = await apiJson('/api/ifc/historico');
      renderHistorico();
    } catch (e) {
      showToast('No se pudo cargar el histórico: ' + e.message, 'error');
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PESTAÑA: SUBIR / REEMPLAZAR
  // ══════════════════════════════════════════════════════════════════════════
  const dropZone = document.getElementById('ifcm-drop-zone');
  const fileInput = document.getElementById('ifcm-file-input');

  document.getElementById('btn-ifcm-select')?.addEventListener('click', () => fileInput?.click());
  dropZone?.addEventListener('click', (e) => { if (!e.target.closest('button')) fileInput?.click(); });

  fileInput?.addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    agregarArchivos(files);
  });

  ['dragover', 'dragenter'].forEach((ev) => dropZone?.addEventListener(ev, (e) => {
    e.preventDefault();
    dropZone.classList.add('dragover');
  }));
  dropZone?.addEventListener('dragleave', () => dropZone.classList.remove('dragover'));
  dropZone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('dragover');
    const files = Array.from(e.dataTransfer.files || []).filter((f) => f.name.toLowerCase().endsWith('.ifc'));
    if (!files.length) { showToast('Suelta archivos con extensión .ifc', 'warning'); return; }
    agregarArchivos(files);
  });

  async function agregarArchivos(files) {
    const lista = Array.from(files || []).filter((f) => f.name.toLowerCase().endsWith('.ifc'));
    if (!lista.length) return;
    if (!gestion) await cargarGestion();
    for (const file of lista) {
      const sugerido = sugerirDestinoCliente(file.name);
      filas.push({
        id: ++contadorFilas,
        file,
        destinoCodigo: sugerido ? sugerido.codigoRegistro : '__nuevo__',
        nombreNuevo: sugerido ? '' : baseNombre(file.name),
        confianza: sugerido ? sugerido.confianza : null,
        estado: 'pendiente',
        mensaje: ''
      });
    }
    renderSubida();
    const conf = filas.filter((f) => f.confianza === 'media');
    if (conf.length) showToast('⚠ Revisa el destino sugerido: hay nombres ambiguos (ej. Z1 podría ser Zona 1)', 'warning');
  }

  function opcionesSelect(sel) {
    const activos = (gestion?.modelos || []).filter((m) => m.estado === 'activo');
    const ops = activos.map((m) =>
      `<option value="${esc(m.codigoRegistro)}" ${m.codigoRegistro === sel ? 'selected' : ''}>${esc(m.nombre)} — ${esc(m.file || '')}</option>`
    );
    ops.push(`<option value="__nuevo__" ${sel === '__nuevo__' ? 'selected' : ''}>➕ Modelo nuevo (no reemplaza a nadie)</option>`);
    return ops.join('');
  }

  function renderSubida() {
    const list = document.getElementById('ifcm-upload-list');
    if (!list) return;
    if (!filas.length) {
      list.innerHTML = '';
    } else {
      list.innerHTML = filas.map((f) => `
        <div class="ifcm-fila ${f.estado === 'ok' ? 'ok' : ''}" data-fila="${f.id}">
          <div class="ifcm-fila-file">
            <span class="ifcm-fila-name">📦 ${esc(f.file.name)}</span>
            <span class="ifcm-fila-size">${fmtMB(f.file.size)}</span>
          </div>
          <div class="ifcm-fila-destino">
            <select class="ifcm-select" data-fila-select="${f.id}">${opcionesSelect(f.destinoCodigo)}</select>
            <div class="ifcm-fila-info"></div>
          </div>
          <div class="ifcm-fila-estado" title="">⏳</div>
          <button type="button" class="ifcm-btn quitar" data-fila-quitar="${f.id}" title="Quitar de la lista">✕</button>
        </div>`).join('');
    }

    list.querySelectorAll('[data-fila-select]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const fila = filas.find((f) => f.id === Number(sel.dataset.filaSelect));
        if (fila) {
          fila.destinoCodigo = sel.value;
          fila.estado = 'pendiente';
          fila.mensaje = '';
          actualizarFilaDOM(fila.id);
          actualizarBotonGuardar();
        }
      });
    });
    list.querySelectorAll('[data-fila-quitar]').forEach((btn) => {
      btn.addEventListener('click', () => {
        filas = filas.filter((f) => f.id !== Number(btn.dataset.filaQuitar));
        renderSubida();
      });
    });

    filas.forEach((f) => actualizarFilaDOM(f.id));
    actualizarBotonGuardar();
  }

  function actualizarFilaDOM(id) {
    const fila = filas.find((f) => f.id === id);
    const row = overlay.querySelector(`[data-fila="${id}"]`);
    if (!fila || !row) return;

    const info = row.querySelector('.ifcm-fila-info');
    if (info) {
      if (fila.destinoCodigo === '__nuevo__') {
        const nombre = fila.nombreNuevo || baseNombre(fila.file.name);
        const prev = preverNombreGuardado(fila.file.name, null);
        info.innerHTML = `
          <span class="ifcm-chip nuevo">nuevo</span> «${esc(nombre)}» · archivo: <span class="mono">${esc(prev.nombre)}</span>${prev.ajustado ? ' <span class="ifcm-alerta">⚠ se ajusta el nombre</span>' : ''}
          <input class="gm-input ifcm-input-mini" data-fila-nombre="${id}" placeholder="Nombre del nuevo modelo" value="${esc(fila.nombreNuevo || '')}" />`;
        info.querySelector('[data-fila-nombre]')?.addEventListener('input', (ev) => { fila.nombreNuevo = ev.target.value; });
      } else {
        const m = (gestion?.modelos || []).find((x) => x.codigoRegistro === fila.destinoCodigo);
        const prev = preverNombreGuardado(fila.file.name, fila.destinoCodigo);
        const puntos = m?.puntosVinculados || 0;
        const conf = fila.confianza === 'media' ? ' <span class="ifcm-alerta">⚠ verifica el destino</span>' : '';
        info.innerHTML = `
          <span class="ifcm-chip">reemplaza</span> ${m ? esc(m.nombre) : '—'}${conf} · se guarda como <span class="mono">${esc(prev.nombre)}</span>${prev.ajustado ? ' <span class="ifcm-alerta">⚠ nombre ocupado</span>' : ''} · ${puntos ? `📍 ${puntos} punto(s) vinculados (no se tocan)` : 'sin puntos vinculados'}`;
      }
    }

    const est = row.querySelector('.ifcm-fila-estado');
    if (est) {
      est.className = 'ifcm-fila-estado ' + (fila.estado || '');
      est.textContent = fila.estado === 'ok' ? '✅' : fila.estado === 'error' ? '❌' : fila.estado === 'subiendo' ? '⏳' : '⏳';
      est.title = fila.mensaje || '';
    }
    row.classList.toggle('ok', fila.estado === 'ok');
    row.classList.toggle('error', fila.estado === 'error');
  }

  function actualizarBotonGuardar() {
    const btn = document.getElementById('btn-ifcm-guardar');
    const pendientes = filas.filter((f) => f.estado !== 'ok');
    if (btn) {
      btn.disabled = !pendientes.length || trabajando;
      btn.textContent = pendientes.length ? `💾 Guardar y publicar (${pendientes.length})` : '💾 Guardar y publicar';
    }
    document.getElementById('ifcm-upload-list')?.classList.toggle('hidden', !filas.length);
    document.getElementById('ifcm-extra')?.classList.toggle('hidden', !filas.length);
  }

  document.getElementById('btn-ifcm-limpiar')?.addEventListener('click', () => {
    if (trabajando) return;
    filas = [];
    const motivo = document.getElementById('ifcm-motivo');
    if (motivo) motivo.value = '';
    document.getElementById('ifcm-progress-area')?.classList.add('hidden');
    renderSubida();
  });

  document.getElementById('btn-ifcm-guardar')?.addEventListener('click', ejecutarSubida);

  async function ejecutarSubida() {
    const pendientes = filas.filter((f) => f.estado !== 'ok');
    if (!pendientes.length || trabajando) return;
    trabajando = true;
    actualizarBotonGuardar();

    const motivo = document.getElementById('ifcm-motivo')?.value.trim() || '';
    const area = document.getElementById('ifcm-progress-area');
    const bar = document.getElementById('ifcm-progress-bar');
    const msg = document.getElementById('ifcm-progress-msg');
    area?.classList.remove('hidden');

    let okCount = 0;
    let errCount = 0;

    for (let i = 0; i < pendientes.length; i++) {
      const fila = pendientes[i];
      fila.estado = 'subiendo';
      fila.mensaje = '';
      actualizarFilaDOM(fila.id);
      if (msg) msg.textContent = `Subiendo ${fila.file.name} (${i + 1}/${pendientes.length})…`;
      if (bar) bar.style.width = `${Math.round((i / pendientes.length) * 100)}%`;

      try {
        const esNuevo = fila.destinoCodigo === '__nuevo__';
        const formData = new FormData();
        formData.append('file', fila.file, fila.file.name);
        formData.append('modo', esNuevo ? 'nuevo' : 'reemplazar');
        if (!esNuevo && fila.destinoCodigo) {
          formData.append('codigoRegistro', fila.destinoCodigo);
        }
        if (esNuevo) {
          formData.append('nombre', fila.nombreNuevo || baseNombre(fila.file.name));
        }
        if (motivo) formData.append('motivo', motivo);

        const res = await authFetch(`${BASE}/api/ifc/subir-multipart`, {
          method: 'POST',
          body: formData,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.ok === false) {
          throw new Error(data.detail || data.error || `Error HTTP ${res.status}`);
        }
        const storedName = data.storedName || data.modelo?.file || fila.file.name;
        fila.estado = 'ok';
        fila.mensaje = `Guardado como ${storedName}`;
        okCount++;
      } catch (e) {
        fila.estado = 'error';
        fila.mensaje = e.message;
        errCount++;
      }
      actualizarFilaDOM(fila.id);
      if (bar) bar.style.width = `${Math.round(((i + 1) / pendientes.length) * 100)}%`;
    }

    if (msg) msg.textContent = `✅ ${okCount} guardado(s)` + (errCount ? ` · ❌ ${errCount} con error (revisa la fila)` : '');
    trabajando = false;
    actualizarBotonGuardar();

    if (okCount) {
      showToast(`✅ ${okCount} IFC publicado(s)${errCount ? ` · ${errCount} con error` : ''}`, errCount ? 'warning' : 'success');
      await cargarGestion(true);
      if (historico) await cargarHistorico(true);
      window.dispatchEvent(new CustomEvent('bim-ifc-updated'));
    } else if (errCount) {
      showToast('❌ No se pudo guardar ningún archivo', 'error');
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PESTAÑA: CATÁLOGO
  // ══════════════════════════════════════════════════════════════════════════
  let catSearch = '';

  document.getElementById('ifcm-cat-search')?.addEventListener('input', (e) => {
    catSearch = e.target.value.trim();
    renderCatalogo();
  });
  document.getElementById('ifcm-cat-archivados')?.addEventListener('change', renderCatalogo);

  function emojiGrupo(m) {
    if (m.grupo === 'manzanas') return '🏘️';
    if (m.grupo === 'zonas') return '🗺️';
    if (m.grupo === 'modulos') return '📦';
    return '🏢';
  }

  function renderCatalogo() {
    const cont = document.getElementById('ifcm-cat-list');
    if (!cont) return;
    const resumen = document.getElementById('ifcm-cat-resumen');

    if (!gestion) {
      cont.innerHTML = '<div class="ifcm-empty">Cargando catálogo…</div>';
      return;
    }

    const r = gestion.resumen || {};
    if (resumen) {
      resumen.innerHTML = `
        <span class="ifcm-res-item">✅ ${r.activos || 0} activos</span>
        <span class="ifcm-res-item">🗄️ ${r.archivados || 0} archivados</span>
        <span class="ifcm-res-item">📍 ${r.puntos || 0} puntos (${r.puntosSinModelo || 0} sin modelo)</span>
        <span class="ifcm-res-item">📅 hoy: ${esc(r.hoy || '')}</span>`;
    }

    const verArchivados = document.getElementById('ifcm-cat-archivados')?.checked;
    const q = catSearch.toLowerCase();
    const modelos = (gestion.modelos || []).filter((m) => {
      if (!verArchivados && m.estado === 'archivado') return false;
      if (!q) return true;
      return [m.nombre, m.codigoRegistro, m.file, m.categoria].some((v) => String(v || '').toLowerCase().includes(q));
    });

    if (!modelos.length) {
      cont.innerHTML = '<div class="ifcm-empty">No se encontraron modelos con ese filtro.</div>';
      return;
    }

    cont.innerHTML = modelos.map((m) => {
      const acciones = m.estado === 'activo' ? `
        <button type="button" class="ifcm-btn" data-ifcm-act="ver" data-code="${esc(m.codigoRegistro)}" title="Cargar en el visor 3D">👁</button>
        <button type="button" class="ifcm-btn" data-ifcm-act="reemplazar" data-code="${esc(m.codigoRegistro)}" title="Reemplazar el IFC (el actual se archiva)">🔄</button>
        <button type="button" class="ifcm-btn" data-ifcm-act="vincular" data-code="${esc(m.codigoRegistro)}" title="Vincular puntos sin modelo">🔗</button>
        <button type="button" class="ifcm-btn" data-ifcm-act="historial" data-code="${esc(m.codigoRegistro)}" title="Ver versiones anteriores">📜</button>
        <button type="button" class="ifcm-btn" data-ifcm-act="descargar" data-file="${esc(m.file || '')}" title="Descargar el IFC actual">📥</button>
        <button type="button" class="ifcm-btn danger" data-ifcm-act="archivar" data-code="${esc(m.codigoRegistro)}" title="Archivar / retirar del catálogo">🗄️</button>
      ` : `
        <button type="button" class="ifcm-btn" data-ifcm-act="historial" data-code="${esc(m.codigoRegistro)}" title="Ver histórico / restaurar">📜</button>
      `;

      const meta = [];
      if (m.file) meta.push(`<span class="mono">${esc(m.file)}</span>`);
      if (m.sizeMB != null) meta.push(`<span>${m.sizeMB} MB</span>`);
      meta.push(m.puntosVinculados ? `<span class="ifcm-puntos">📍 ${m.puntosVinculados} punto(s)</span>` : '<span class="ifcm-sin-puntos">sin puntos</span>');
      if (m.actualizadoEn) meta.push(`<span>🕓 ${fmtFecha(m.actualizadoEn)}${m.actualizadoPor ? ' · ' + esc(m.actualizadoPor) : ''}</span>`);
      if (!m.existeEnDisco && m.estado === 'activo') meta.push('<span class="ifcm-alerta">⚠ sin archivo en disco</span>');
      if (m.estado === 'archivado') meta.push(`<span class="ifcm-alerta">🗄️ archivado ${m.archivadoEn ? fmtFecha(m.archivadoEn) : ''}${m.archivadoMotivo ? ' · ' + esc(m.archivadoMotivo) : ''}</span>`);

      return `
        <div class="ifcm-cat-row ${m.estado}" data-code="${esc(m.codigoRegistro)}">
          <div class="ifcm-cat-main">
            <span class="ifcm-cat-emoji">${emojiGrupo(m)}</span>
            <div class="ifcm-cat-info">
              <div class="ifcm-cat-name">${esc(m.nombre)} <span class="ifcm-chip">${esc(m.codigoRegistro)}</span></div>
              <div class="ifcm-cat-meta">${meta.join(' · ')}</div>
            </div>
          </div>
          <div class="ifcm-cat-actions">${acciones}</div>
        </div>`;
    }).join('');
  }

  document.getElementById('ifcm-cat-list')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-ifcm-act]');
    if (!btn) return;
    const act = btn.dataset.ifcmAct;
    const code = btn.dataset.code;
    if (act === 'ver') accionVer(code);
    else if (act === 'reemplazar') iniciarReemplazo(code);
    else if (act === 'archivar') accionArchivar(code);
    else if (act === 'vincular') abrirDialogoVincular(code);
    else if (act === 'historial') accionHistorial(code);
    else if (act === 'descargar') accionDescargar(btn.dataset.file);
  });

  function accionVer(code) {
    const m = (gestion?.modelos || []).find((x) => x.codigoRegistro === code);
    if (!m || !m.src) return;
    closeModal();
    if (state.loadSingle) state.loadSingle(m.src, m.nombre);
  }

  function accionDescargar(file) {
    if (!file) return;
    const a = document.createElement('a');
    a.href = BASE + '/ifc/' + encodeURIComponent(file);
    a.download = file;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  // ── Reemplazo rápido desde el catálogo ────────────────────────────────────
  const replaceInput = document.getElementById('ifcm-replace-input');
  function iniciarReemplazo(code) {
    reemplazoCode = code;
    replaceInput?.click();
  }
  replaceInput?.addEventListener('change', (e) => {
    const file = (e.target.files || [])[0];
    e.target.value = '';
    if (!file || !reemplazoCode) return;
    confirmarReemplazo(reemplazoCode, file);
    reemplazoCode = null;
  });

  function confirmarReemplazo(code, file) {
    const m = (gestion?.modelos || []).find((x) => x.codigoRegistro === code);
    if (!m) return;
    const prev = preverNombreGuardado(file.name, code);
    const puntos = m.puntosVinculados || 0;
    const html = `
      <p class="ifcm-dialog-text">Reemplazar el IFC de <strong>${esc(m.nombre)}</strong> (${esc(m.file || '')}).</p>
      <div class="ifcm-dialog-kv">
        <div><span>Archivo nuevo:</span> <strong class="mono">${esc(file.name)}</strong> (${fmtMB(file.size)})</div>
        <div><span>Se guardará como:</span> <strong class="mono">${esc(prev.nombre)}</strong>${prev.ajustado ? ' <span class="ifcm-alerta">⚠ nombre ocupado, se ajusta</span>' : ''}</div>
        <div><span>El actual se archiva en:</span> <span class="mono">public/ifc/historico/${esc(gestion?.resumen?.hoy || '')}/${esc(m.file || '')}</span></div>
      </div>
      ${puntos ? `<div class="ifcm-dialog-alerta">📍 ${puntos} punto(s) vinculado(s): NO se tocan, siguen apuntando a este modelo.</div>`
               : '<p class="ifcm-dialog-text">No hay puntos vinculados a este modelo.</p>'}
      <label class="ifcm-dialog-label">Motivo / nota (opcional):</label>
      <input type="text" class="gm-input" id="ifcm-dlg-motivo" placeholder="Ej: Actualización del levantamiento 17/10/2026" />`;

    abrirDialogo({
      titulo: 'Reemplazar IFC', icono: '🔄', html,
      botones: [
        { etiqueta: 'Cancelar' },
        {
          etiqueta: '🔄 Reemplazar', clase: 'btn-gm-primary',
          onClick: async (cerrar) => {
            const motivo = dlgCard.querySelector('#ifcm-dlg-motivo')?.value.trim() || '';
            cerrar();
            showToast('⏳ Subiendo y reemplazando…', 'info');
            try {
              const base64 = await fileToBase64(file);
              const data = await apiJson('/api/ifc/subir', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ motivo, archivos: [{ filename: file.name, base64, modo: 'reemplazar', codigoRegistro: code }] })
              });
              const r = (data.resultados || [])[0] || {};
              if (!r.ok) throw new Error(r.error || 'Error al guardar');
              showToast(`✅ ${m.nombre} actualizado (${r.storedName})`, 'success');
              await cargarGestion(true);
              if (historico) await cargarHistorico(true);
              window.dispatchEvent(new CustomEvent('bim-ifc-updated'));
            } catch (err) {
              showToast('❌ ' + err.message, 'error');
            }
          }
        }
      ]
    });
  }

  // ── Archivar modelo (con decisión sobre los puntos) ───────────────────────
  function accionArchivar(code) {
    const m = (gestion?.modelos || []).find((x) => x.codigoRegistro === code);
    if (!m) return;
    const puntos = m.puntosVinculados || 0;
    const html = `
      <p class="ifcm-dialog-text">El archivo <strong class="mono">${esc(m.file || '')}</strong> se moverá a la carpeta del histórico de hoy:</p>
      <p class="ifcm-dialog-path mono">public/ifc/historico/${esc(gestion?.resumen?.hoy || 'AAAA-MM-DD')}/</p>
      ${puntos ? `
        <div class="ifcm-dialog-alerta">📍 Este modelo tiene <strong>${puntos}</strong> punto(s) vinculado(s) en el mapa. ¿Qué hacemos con ellos?</div>
        <div class="ifcm-radio-group">
          <label class="ifcm-radio">
            <input type="radio" name="ifcm-puntos" value="mantener" checked />
            <span><strong>Mantener los puntos</strong> — quedan en el mapa sin modelo (se pueden vincular después a otro)</span>
          </label>
          <label class="ifcm-radio">
            <input type="radio" name="ifcm-puntos" value="eliminar" />
            <span><strong>Eliminar los puntos</strong> — se guarda un respaldo .geojson restaurable en el histórico</span>
          </label>
        </div>` : `
        <p class="ifcm-dialog-text">No hay puntos vinculados a este modelo.</p>`}
      <label class="ifcm-dialog-label">Motivo / nota (opcional):</label>
      <input type="text" class="gm-input" id="ifcm-dlg-motivo" placeholder="Ej: Manzana retirada del levantamiento" />`;

    abrirDialogo({
      titulo: `Archivar "${esc(m.nombre)}"`, icono: '🗄️', html,
      botones: [
        { etiqueta: 'Cancelar' },
        {
          etiqueta: '🗄️ Archivar', clase: 'btn-gm-danger',
          onClick: async (cerrar) => {
            const modoPuntos = dlgCard.querySelector('input[name="ifcm-puntos"]:checked')?.value || 'mantener';
            const motivo = dlgCard.querySelector('#ifcm-dlg-motivo')?.value.trim() || '';
            cerrar();
            try {
              const r = await apiJson('/api/ifc/archivar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ codigoRegistro: code, modoPuntos, motivo })
              });
              const extra = r.modoPuntos === 'eliminar'
                ? `${r.puntosEliminados} punto(s) eliminados con respaldo`
                : `${r.puntosDesvinculados} punto(s) quedaron sin modelo`;
              showToast(`🗄️ ${m.nombre} archivado · ${extra}`, 'success');
              await cargarGestion(true);
              await cargarHistorico(true);
              window.dispatchEvent(new CustomEvent('bim-ifc-updated'));
            } catch (err) {
              showToast('❌ ' + err.message, 'error');
            }
          }
        }
      ]
    });
  }

  // ── Vincular puntos sin modelo ────────────────────────────────────────────
  document.getElementById('btn-ifcm-vincular')?.addEventListener('click', () => abrirDialogoVincular(null));

  function abrirDialogoVincular(codePref) {
    const activos = (gestion?.modelos || []).filter((m) => m.estado === 'activo');
    const sin = gestion?.puntosSinModelo || [];
    if (!activos.length) { showToast('No hay modelos activos', 'warning'); return; }
    const html = `
      <label class="ifcm-dialog-label">Modelo destino:</label>
      <select class="gm-input" id="ifcm-dlg-modelo">
        ${activos.map((m) => `<option value="${esc(m.codigoRegistro)}" ${m.codigoRegistro === codePref ? 'selected' : ''}>${esc(m.nombre)} (${esc(m.file || '')})</option>`).join('')}
      </select>
      <div class="ifcm-dialog-label" style="margin-top:10px;display:flex;justify-content:space-between;align-items:center;">
        <span>Puntos sin modelo (${sin.length}):</span>
        ${sin.length ? '<label class="ifcm-check-mini"><input type="checkbox" id="ifcm-dlg-selall" /> seleccionar todos</label>' : ''}
      </div>
      <div class="ifcm-puntos-list" id="ifcm-dlg-puntos-list">
        ${sin.length ? sin.map((p) => `
          <label class="ifcm-punto-item">
            <input type="checkbox" value="${esc(p.codigoRegistro)}" />
            <span class="mono">${esc(p.codigoRegistro)}</span>
            ${p.sector ? `<small>${esc(p.sector)}</small>` : ''}
            ${p.vinculoRoto ? '<small class="ifcm-alerta">vínculo roto</small>' : ''}
          </label>`).join('') : '<p class="ifcm-empty">No hay puntos sin modelo 🎉</p>'}
      </div>`;

    abrirDialogo({
      titulo: 'Vincular puntos a un modelo', icono: '🔗', html,
      botones: [
        { etiqueta: 'Cancelar' },
        {
          etiqueta: '🔗 Vincular seleccionados', clase: 'btn-gm-primary',
          onClick: async (cerrar) => {
            const modelo = dlgCard.querySelector('#ifcm-dlg-modelo')?.value;
            const puntos = Array.from(dlgCard.querySelectorAll('#ifcm-dlg-puntos-list input[type="checkbox"]:checked')).map((c) => c.value);
            if (!puntos.length) { showToast('Selecciona al menos un punto', 'warning'); return; }
            cerrar();
            try {
              const r = await apiJson('/api/ifc/vincular', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ codigoRegistro: modelo, puntos })
              });
              showToast(`🔗 ${r.vinculados} punto(s) vinculados a ${r.nombre}`, 'success');
              await cargarGestion(true);
              window.dispatchEvent(new CustomEvent('bim-ifc-updated'));
            } catch (err) {
              showToast('❌ ' + err.message, 'error');
            }
          }
        }
      ]
    });

    dlgCard.querySelector('#ifcm-dlg-selall')?.addEventListener('change', (ev) => {
      dlgCard.querySelectorAll('#ifcm-dlg-puntos-list input[type="checkbox"]').forEach((c) => { c.checked = ev.target.checked; });
    });
  }

  // ── Saltar al histórico filtrado por modelo ───────────────────────────────
  function accionHistorial(code) {
    const m = (gestion?.modelos || []).find((x) => x.codigoRegistro === code);
    switchTab('historico');
    const inp = document.getElementById('ifcm-hist-search');
    if (inp) inp.value = m ? m.nombre : '';
    histSearch = inp ? inp.value : '';
    renderHistorico();
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PESTAÑA: HISTÓRICO
  // ══════════════════════════════════════════════════════════════════════════
  let histSearch = '';

  document.getElementById('ifcm-hist-search')?.addEventListener('input', (e) => {
    histSearch = e.target.value.trim();
    renderHistorico();
  });

  const ETIQUETA_ACCION = {
    reemplazo: '🔁 Reemplazo',
    archivado: '🗄️ Archivado',
    restauracion: '♻️ Restauración',
    'puntos-eliminados': '📍 Respaldo de puntos',
    'punto-eliminado': '🗑️ Punto eliminado'
  };

  function renderHistorico() {
    const cont = document.getElementById('ifcm-hist-list');
    if (!cont) return;
    const resumen = document.getElementById('ifcm-hist-resumen');

    if (!historico) {
      cont.innerHTML = '<div class="ifcm-empty">Cargando histórico…</div>';
      return;
    }

    const q = histSearch.toLowerCase();
    const fechas = (historico.fechas || []).map((f) => ({
      ...f,
      archivosVisibles: (f.archivos || []).filter((a) => {
        if (!q) return true;
        const e = a.evento || {};
        return [a.nombre, e.modelo?.nombre, e.modelo?.codigoRegistro, e.motivo, e.usuario, e.accion]
          .some((v) => String(v || '').toLowerCase().includes(q));
      })
    })).filter((f) => f.archivosVisibles.length);

    const total = fechas.reduce((s, f) => s + f.archivosVisibles.length, 0);
    if (resumen) resumen.innerHTML = `<span class="ifcm-res-item">📁 ${fechas.length} carpeta(s) de fecha</span><span class="ifcm-res-item">📄 ${total} archivo(s)</span>`;

    if (!fechas.length) {
      cont.innerHTML = '<div class="ifcm-empty">No hay archivos en el histórico' + (q ? ' que coincidan con el filtro' : ' todavía') + '.</div>';
      return;
    }

    cont.innerHTML = fechas.map((f, idx) => `
      <details class="ifcm-hist-dia" ${idx === 0 ? 'open' : ''}>
        <summary>📁 ${esc(f.fecha)} <span class="ifcm-hist-count">${f.archivosVisibles.length} archivo(s)</span></summary>
        ${f.archivosVisibles.map((a) => {
          const e = a.evento || null;
          const accionTxt = e ? (ETIQUETA_ACCION[e.accion] || '📄 Archivo') : '📄 Archivo sin registro';
          const modelo = e?.punto?.nombre || e?.modelo?.nombre || e?.archivoOriginal || a.nombre;
          const info = [];
          if (e?.punto?.codigoRegistro) info.push(esc(e.punto.codigoRegistro));
          if (e?.punto?.sector) info.push(esc(e.punto.sector));
          if (e?.punto?.idModelo) info.push(`🏢 ${esc(e.punto.idModelo)}`);
          if (e?.modelo?.codigoRegistro) info.push(esc(e.modelo.codigoRegistro));
          if (e?.totalPuntos) info.push(`${e.totalPuntos} punto(s)`);
          if (e?.reemplazadoPor) info.push(`→ reemplazado por ${esc(e.reemplazadoPor)}`);
          if (e?.usuario) info.push(`👤 ${esc(e.usuario)}`);
          if (e?.motivo) info.push(`📝 ${esc(e.motivo)}`);
          if (e?.restauradoEn) info.push(`✅ restaurado ${fmtFecha(e.restauradoEn)}`);
          const ruta = e?.ruta || `/ifc/historico/${f.fecha}/${a.nombre}`;
          return `
            <div class="ifcm-hist-row">
              <div class="ifcm-hist-info">
                <div class="ifcm-hist-name">${accionTxt} · <span class="mono">${esc(a.nombre)}</span> <span class="ifcm-hist-size">${a.sizeMB} MB</span></div>
                <div class="ifcm-hist-meta">${esc(modelo)}${info.length ? ' · ' + info.join(' · ') : ''}</div>
                ${e?.fechaHora ? `<div class="ifcm-hist-meta">🕓 ${fmtFecha(e.fechaHora)}</div>` : ''}
              </div>
              <div class="ifcm-hist-actions">
                <a class="ifcm-btn" href="${BASE}${esc(ruta)}" target="_blank" rel="noopener" download title="Descargar">📥</a>
                ${e && !e.restauradoEn ? `<button type="button" class="ifcm-btn" data-hist-restaurar="1" data-hist-fecha="${esc(f.fecha)}" data-hist-archivo="${esc(a.nombre)}" title="Restaurar esta versión">♻️</button>` : ''}
              </div>
            </div>`;
        }).join('')}
      </details>`).join('');
  }

  document.getElementById('ifcm-hist-list')?.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-hist-restaurar]');
    if (!btn) return;
    accionRestaurar(btn.dataset.histFecha, btn.dataset.histArchivo);
  });

  function accionRestaurar(fecha, archivo) {
    const dia = (historico?.fechas || []).find((f) => f.fecha === fecha);
    const a = dia?.archivos.find((x) => x.nombre === archivo);
    const e = a?.evento || {};
    const esPuntoFicha = e.accion === 'punto-eliminado';
    const esPuntos = esPuntoFicha || e.accion === 'puntos-eliminados';
    const html = esPuntoFicha
      ? `<p class="ifcm-dialog-text">Se reincorporará el punto <strong class="mono">${esc(e.punto?.codigoRegistro || '?')}</strong> al mapa con todos sus datos y multimedia.</p>
         <p class="ifcm-dialog-text">Si ya existe un punto con ese código, no se duplica.</p>`
      : esPuntos
      ? `<p class="ifcm-dialog-text">Se reincorporarán <strong>${e.totalPuntos || '?'}</strong> punto(s) al mapa. Los que ya existan no se duplican.</p>`
      : `<p class="ifcm-dialog-text">Estás restaurando <strong class="mono">${esc(archivo)}</strong> como versión actual de <strong>${esc(e.modelo?.nombre || 'este modelo')}</strong>.</p>
         <div class="ifcm-dialog-kv">
           <div><span>El archivo actual se moverá a:</span> <span class="mono">public/ifc/historico/${esc(gestion?.resumen?.hoy || 'hoy')}/</span></div>
         </div>
         <p class="ifcm-dialog-text">Los puntos vinculados no se tocan.</p>`;

    abrirDialogo({
      titulo: 'Restaurar versión', icono: '♻️', html,
      botones: [
        { etiqueta: 'Cancelar' },
        {
          etiqueta: '♻️ Restaurar', clase: 'btn-gm-primary',
          onClick: async (cerrar) => {
            cerrar();
            try {
              const r = await apiJson('/api/ifc/restaurar', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ carpeta: fecha, archivo })
              });
              if (r.tipo === 'puntos') {
                const det = r.codigoRegistro ? ` (${r.codigoRegistro})` : '';
                if (r.restaurados > 0) showToast(`📍 Punto${det} restaurado al mapa`, 'success');
                else showToast('ℹ️ No se restauró nada: el punto ya existe en el mapa', 'info');
              } else {
                showToast(`♻️ ${r.nombre} restaurado (${r.storedName})`, 'success');
              }
              await cargarGestion(true);
              await cargarHistorico(true);
              window.dispatchEvent(new CustomEvent('bim-ifc-updated'));
              window.dispatchEvent(new CustomEvent('bim-fichas-updated'));
            } catch (err) {
              showToast('❌ ' + err.message, 'error');
            }
          }
        }
      ]
    });
  }

  // ══════════════════════════════════════════════════════════════════════════
  // CSV + DIÁLOGO GENÉRICO
  // ══════════════════════════════════════════════════════════════════════════
  document.getElementById('btn-ifcm-export')?.addEventListener('click', exportarCSV);

  async function exportarCSV() {
    try {
      if (!gestion) await cargarGestion();
      if (!historico) await cargarHistorico();
      const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lineas = [];
      lineas.push(['Tipo', 'Modelo', 'Código', 'Archivo', 'MB', 'Estado', 'Fecha', 'Acción', 'Usuario', 'Motivo', 'Detalle'].map(cell).join(';'));
      for (const m of gestion.modelos || []) {
        lineas.push(['MODELO', m.nombre, m.codigoRegistro, m.file || '', m.sizeMB ?? '', m.estado, m.actualizadoEn || m.archivadoEn || '', m.estado === 'archivado' ? 'archivado' : 'actual', m.actualizadoPor || m.archivadoPor || '', m.archivadoMotivo || '', `${m.puntosVinculados} punto(s)`].map(cell).join(';'));
      }
      for (const f of historico.fechas || []) {
        for (const a of f.archivos || []) {
          const e = a.evento || {};
          lineas.push(['HISTORICO', e.modelo?.nombre || a.nombre, e.modelo?.codigoRegistro || '', a.nombre, a.sizeMB ?? '', '', e.fechaHora || '', e.accion || '', e.usuario || '', e.motivo || '', e.reemplazadoPor ? 'reemplazado por ' + e.reemplazadoPor : (e.restauradoEn ? 'restaurado' : '')].map(cell).join(';'));
        }
      }
      const blob = new Blob(['\uFEFF' + lineas.join('\r\n')], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `registro-ifc-${gestion?.resumen?.hoy || 'hoy'}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(a.href);
      showToast('📄 CSV del registro descargado', 'success');
    } catch (e) {
      showToast('No se pudo exportar: ' + e.message, 'error');
    }
  }

  function abrirDialogo({ titulo, icono = '⚠️', html = '', botones = [] }) {
    if (!dlgOverlay || !dlgCard) return;
    dlgCard.innerHTML = `
      <div class="ifcm-dialog-head">
        <span class="ifcm-dialog-icon">${icono}</span>
        <strong>${titulo}</strong>
        <button type="button" class="gm-close" id="ifcm-dlg-close" aria-label="Cerrar">✕</button>
      </div>
      <div class="ifcm-dialog-body">${html}</div>
      <div class="ifcm-dialog-foot"></div>`;

    const foot = dlgCard.querySelector('.ifcm-dialog-foot');
    for (const b of botones) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = b.clase || 'btn-gm-cancel';
      btn.innerHTML = b.etiqueta;
      btn.addEventListener('click', () => b.onClick?.(cerrarDialogo));
      foot.appendChild(btn);
    }
    dlgCard.querySelector('#ifcm-dlg-close')?.addEventListener('click', cerrarDialogo);

    dlgOverlay.classList.remove('hidden');
    requestAnimationFrame(() => dlgOverlay.classList.add('ifcm-visible'));
  }

  function cerrarDialogo() {
    if (!dlgOverlay) return;
    dlgOverlay.classList.remove('ifcm-visible');
    setTimeout(() => dlgOverlay.classList.add('hidden'), 180);
  }

  // Disponible para otros módulos (p. ej. eliminar punto desde su ficha)
  window.bimDialogo = abrirDialogo;

  dlgOverlay?.addEventListener('click', (e) => { if (e.target === dlgOverlay) cerrarDialogo(); });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (dlgOverlay && !dlgOverlay.classList.contains('hidden')) { cerrarDialogo(); return; }
    if (!overlay.classList.contains('hidden')) closeModal();
  });
}
