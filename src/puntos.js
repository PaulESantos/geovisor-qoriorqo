import maplibregl from 'maplibre-gl';
import * as THREE from 'three';
import { showToast } from './toast.js';
import { getSession, authFetch } from './auth.js';
import { BASE } from './env.js';
import { escHtml as esc } from './sanitize.js';
import { esVisiblePublico } from './visibilidad.js';
// ── puntos.js ─────────────────────────────────────────────────────────────
// Gestión de Puntos de Encuesta Survey123:
//   • Pines 3D flotantes sobre los IFC
//   • Popup Apple/Steve Jobs estilo glassmorphism
//   • Edición rápida desde el popup → sidebar Ficha
//   • Lightbox de fotos y videos
//   • Voice Memo player (audio WhatsApp)

function resolveSrc(s){ if(!s||typeof s!=='string') return s; if(s.startsWith('http')||s.startsWith('blob:')) return s; if(s.startsWith(BASE+'/')) return s; if(s.startsWith('/')) return (BASE||'')+s; return s; }

// ── Badges de Estado de Conservación ─────────────────────────────────────
function estadoBadgeHtml(estado) {
  const e = String(estado || '').toLowerCase();
  if (e.includes('buen') || e.includes('excel'))
    return `<span class="s123-apple-badge estado-bueno"><span class="badge-dot"></span>Bueno</span>`;
  if (e.includes('reg') || e.includes('medio'))
    return `<span class="s123-apple-badge estado-regular"><span class="badge-dot"></span>Regular</span>`;
  if (e.includes('mal') || e.includes('crit') || e.includes('peli'))
    return `<span class="s123-apple-badge estado-malo"><span class="badge-dot"></span>Malo / Riesgo</span>`;
  return `<span class="s123-apple-badge estado-neutro"><span class="badge-dot"></span>${esc(estado || 'Sin datos')}</span>`;
}

// ── Helpers de media ─────────────────────────────────────────────────────
/** Pausa y resetea TODOS los elementos <audio> y <video> del contenedor (o documento). */
function stopAllMedia(root = document) {
  root.querySelectorAll('audio, video').forEach(el => {
    try { el.pause(); el.currentTime = 0; } catch (_) {}
  });
}

// ── Lightbox fullscreen con Carrusel ─────────────────────────────────────
/**
 * openLightbox(items)
 *   items: array de { type:'photo'|'video', url, label } O string HTML legacy.
 * Muestra un modal fullscreen con carrusel de flechas + tira de miniaturas.
 */
export function openLightbox(itemsOrHtml) {
  // Parar cualquier media que esté sonando antes de abrir
  stopAllMedia();

  // ── Normalizar entrada (legacy HTML string O array de items) ──────────
  let items = [];
  if (typeof itemsOrHtml === 'string') {
    // Modo legacy: envolver como slide único con HTML libre
    items = [{ type: 'html', url: '', label: '', html: itemsOrHtml }];
  } else if (Array.isArray(itemsOrHtml)) {
    items = itemsOrHtml;
  }

  // ── Crear o reutilizar el overlay ─────────────────────────────────────
  let box = document.getElementById('media-lightbox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'media-lightbox';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.innerHTML = `
      <button class="lb-close" aria-label="Cerrar lightbox">✕</button>
      <div class="lb-carousel">
        <button class="lb-arrow lb-prev" aria-label="Anterior">❮</button>
        <div class="lb-slide-wrap"><div class="lb-content"></div></div>
        <button class="lb-arrow lb-next" aria-label="Siguiente">❯</button>
      </div>
      <div class="lb-counter"></div>
      <div class="lb-thumbs"></div>
    `;
    document.body.appendChild(box);

    const closeBox = () => {
      stopAllMedia(box);
      box.classList.remove('open');
      box.classList.remove('lb-pdf-mode');
      box.classList.remove('lb-audio-mode');
      const frame = box.querySelector('.lb-pdf-iframe');
      if (frame) frame.src = 'about:blank';
      const audioEl = box.querySelector('#lb-audio-element');
      if (audioEl) { audioEl.pause(); audioEl.src = ''; }
    };
    box.querySelector('.lb-close').addEventListener('click', closeBox);
    box.addEventListener('click', e => { if (e.target === box) closeBox(); });
    document.addEventListener('keydown', e => {
      if (!box.classList.contains('open')) return;
      if (e.key === 'Escape') closeBox();
      if (e.key === 'ArrowRight') box._next?.();
      if (e.key === 'ArrowLeft')  box._prev?.();
    });
  }

  // ── Estado del carrusel ───────────────────────────────────────────────
  let cur = 0;
  const content  = box.querySelector('.lb-content');
  const counter  = box.querySelector('.lb-counter');
  const thumbBar = box.querySelector('.lb-thumbs');
  const prevBtn  = box.querySelector('.lb-prev');
  const nextBtn  = box.querySelector('.lb-next');

  function renderSlide(idx) {
    stopAllMedia(box); // parar media del slide anterior
    cur = (idx + items.length) % items.length;
    const item = items[cur];

    if (item.type === 'photo') {
      content.innerHTML = `
        <div class="lb-photo-slide">
          <img src="${esc(item.url)}" alt="${esc(item.label || 'Foto')}" class="lb-photo-img" loading="lazy" />
          ${item.label ? `<span class="lb-caption">${esc(item.label)}</span>` : ''}
        </div>`;

    } else if (item.type === 'video') {
      content.innerHTML = `
        <div class="lb-video-slide">
          <video src="${esc(item.url)}" controls preload="metadata"
            class="lb-video-el"
            onerror="this.insertAdjacentHTML('afterend','<p class=lb-err>Error al cargar video</p>')"
          ></video>
          ${item.label ? `<span class="lb-caption">${esc(item.label)}</span>` : ''}
        </div>`;

    } else if (item.type === 'pdf-list') {
      box.classList.add('lb-pdf-mode');
      const pdfItems = item.pdfs || [];
      const firstPdf = pdfItems[0] || { url: '', label: 'Sin documento' };

      content.innerHTML = `
        <div class="lb-pdf-viewer" id="lb-pdf-viewer">
          <!-- Sidebar: Lista de documentos -->
          <aside class="lb-pdf-sidebar">
            <div class="lb-pdf-sidebar-header">
              <div class="lb-pdf-sidebar-title">
                <span class="lb-pdf-icon-book">📚</span>
                <span>Documentos & Planos</span>
              </div>
              <span class="lb-pdf-count-badge">${pdfItems.length} doc${pdfItems.length > 1 ? 's' : ''}</span>
            </div>

            ${pdfItems.length > 3 ? `
            <div class="lb-pdf-search-box">
              <input type="text" class="lb-pdf-search-input" placeholder="🔍 Buscar documento..." aria-label="Filtrar documentos" />
            </div>` : ''}

            <div class="lb-pdf-list-wrap">
              <ul class="lb-pdf-list">
                ${pdfItems.map((d, i) => `
                  <li class="lb-pdf-row ${i === 0 ? 'active' : ''}" data-idx="${i}" data-title="${esc((d.label || `Documento ${i + 1}`).toLowerCase())}">
                    <button type="button" class="lb-pdf-btn" data-url="${esc(d.url)}" data-idx="${i}" data-label="${esc(d.label || `Documento ${i + 1}`)}">
                      <span class="lb-pdf-item-num">${i + 1}</span>
                      <div class="lb-pdf-item-meta">
                        <span class="lb-pdf-item-title" title="${esc(d.label || `Documento ${i + 1}`)}">${esc(d.label || `Documento ${i + 1}`)}</span>
                        <span class="lb-pdf-item-format">PDF</span>
                      </div>
                    </button>
                    <a href="${esc(d.url)}" target="_blank" rel="noopener" class="lb-pdf-item-ext" title="Abrir en pestaña nueva">
                      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                    </a>
                  </li>
                `).join('')}
              </ul>
            </div>
          </aside>

          <!-- Contenido Principal: Visor iframe + Toolbar -->
          <section class="lb-pdf-main">
            <header class="lb-pdf-header">
              <div class="lb-pdf-header-info">
                <span class="lb-pdf-badge-icon">📄</span>
                <span class="lb-pdf-header-title" id="lb-pdf-current-title">${esc(firstPdf.label || 'Documento 1')}</span>
              </div>
              <div class="lb-pdf-header-actions">
                <a id="lb-pdf-link-tab" href="${esc(firstPdf.url)}" target="_blank" rel="noopener" class="lb-pdf-action-btn" title="Abrir en una nueva pestaña del navegador">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                  <span>Abrir en pestaña</span>
                </a>
                <a id="lb-pdf-link-download" href="${esc(firstPdf.url)}" download="${esc(firstPdf.label || 'documento.pdf')}" class="lb-pdf-action-btn primary" title="Descargar archivo">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                  <span>Descargar</span>
                </a>
              </div>
            </header>

            <div class="lb-pdf-frame-container">
              <iframe class="lb-pdf-iframe" id="lb-pdf-iframe" src="${esc(firstPdf.url)}" title="Visor de Documento PDF"></iframe>
            </div>
          </section>
        </div>`;

      // Selección y actualización interactiva
      const viewer = content.querySelector('#lb-pdf-viewer');
      const iframe = viewer?.querySelector('#lb-pdf-iframe');
      const titleEl = viewer?.querySelector('#lb-pdf-current-title');
      const tabLink = viewer?.querySelector('#lb-pdf-link-tab');
      const downLink = viewer?.querySelector('#lb-pdf-link-download');
      const rows = viewer?.querySelectorAll('.lb-pdf-row');

      function selectDocument(idx) {
        if (!pdfItems[idx]) return;
        const itemData = pdfItems[idx];
        rows?.forEach(r => r.classList.toggle('active', Number(r.dataset.idx) === idx));
        if (iframe) iframe.src = itemData.url;
        if (titleEl) titleEl.textContent = itemData.label || `Documento ${idx + 1}`;
        if (tabLink) tabLink.href = itemData.url;
        if (downLink) {
          downLink.href = itemData.url;
          downLink.setAttribute('download', itemData.label ? `${itemData.label}.pdf` : 'documento.pdf');
        }
      }

      viewer?.querySelectorAll('.lb-pdf-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          selectDocument(Number(btn.dataset.idx));
        });
      });

      // Búsqueda instantánea si hay varios
      const searchInp = viewer?.querySelector('.lb-pdf-search-input');
      searchInp?.addEventListener('input', (e) => {
        const query = e.target.value.toLowerCase().trim();
        rows?.forEach(row => {
          const match = !query || (row.dataset.title || '').includes(query);
          row.style.display = match ? '' : 'none';
        });
      });

      // Ocultar flechas y thumbs para el visor PDF
      prevBtn.style.display = 'none';
      nextBtn.style.display = 'none';
      counter.textContent = '';
      thumbBar.style.display = 'none';
      return; // salir temprano para no sobreescribir flechas

    } else if (item.type === 'audio-gallery') {
      box.classList.add('lb-audio-mode');
      const audioItems = item.audios || [];
      const firstAudio = audioItems[0] || { url: '', label: 'Sin audio' };

      content.innerHTML = `
        <div class="lb-audio-viewer" id="lb-audio-viewer">
          <!-- Header de Galería de Audios -->
          <header class="lb-audio-header">
            <div class="lb-audio-header-left">
              <div class="lb-audio-header-icon">🎙️</div>
              <div>
                <div class="lb-audio-header-badge">Testimonios & Relatos Orales</div>
                <h3 class="lb-audio-header-title">${esc(item.puntoTitulo || 'Vivienda')} <span class="lb-audio-header-code">${esc(item.puntoCodigo || '')}</span></h3>
              </div>
            </div>
            <div class="lb-audio-header-right">
              <span class="lb-audio-count-badge">🎵 ${audioItems.length} grabación${audioItems.length > 1 ? 'es' : ''}</span>
            </div>
          </header>

          <div class="lb-audio-main-layout">
            <!-- Deck Principal del Reproductor -->
            <div class="lb-audio-player-deck">
              <div class="lb-audio-card-featured">
                <!-- Visualizador de barras de onda -->
                <div class="lb-audio-waveform-deck" id="lb-audio-waveform" title="Visualizador de ondas de voz">
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                  <div class="lb-wave-bar"></div>
                </div>

                <!-- Info pista activa -->
                <div class="lb-audio-active-meta">
                  <div class="lb-audio-track-tag" id="lb-audio-active-tag">Pista 1 de ${audioItems.length}</div>
                  <h4 class="lb-audio-active-title" id="lb-audio-active-title">${esc(firstAudio.label || 'Nota de voz')}</h4>
                  <p class="lb-audio-active-sub" id="lb-audio-active-sub">Grabación de campo · Memoria viva de Andahuaylillas</p>
                </div>

                <!-- Reproductor HTML5 nativo estilizado -->
                <div class="lb-audio-element-wrap">
                  <audio id="lb-audio-element" src="${esc(firstAudio.url)}" controls autoplay preload="metadata" style="width:100%;"></audio>
                </div>

                <!-- Toolbar: velocidad y descarga -->
                <div class="lb-audio-toolbar-row">
                  <div class="lb-audio-speed-chips">
                    <span class="lb-speed-tag">Velocidad:</span>
                    <button type="button" class="lb-speed-chip active" data-rate="1">1x</button>
                    <button type="button" class="lb-speed-chip" data-rate="1.25">1.25x</button>
                    <button type="button" class="lb-speed-chip" data-rate="1.5">1.5x</button>
                    <button type="button" class="lb-speed-chip" data-rate="2">2x</button>
                  </div>
                  <div class="lb-audio-btns-group">
                    <a id="lb-audio-dl-btn" href="${esc(firstAudio.url)}" download="${esc((firstAudio.label || 'audio').replace(/[^a-zA-Z0-9_-]/g, '_'))}.mp3" class="lb-audio-action-btn primary" title="Descargar archivo de audio">
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                      <span>Descargar</span>
                    </a>
                    <a id="lb-audio-tab-btn" href="${esc(firstAudio.url)}" target="_blank" rel="noopener" class="lb-audio-action-btn" title="Abrir archivo en pestaña nueva">
                      <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                    </a>
                  </div>
                </div>
              </div>
            </div>

            <!-- Galería / Lista de Audios Subidos -->
            <div class="lb-audio-playlist-panel">
              <div class="lb-audio-playlist-header">
                <span class="lb-pl-icon">📜</span>
                <strong>Galería de Audios (${audioItems.length})</strong>
              </div>
              <div class="lb-audio-playlist-list">
                ${audioItems.map((a, i) => `
                  <div class="lb-audio-item-row ${i === 0 ? 'active' : ''}" data-idx="${i}" data-url="${esc(a.url)}" data-label="${esc(a.label || `Audio ${i + 1}`)}">
                    <button type="button" class="lb-audio-item-click" data-idx="${i}">
                      <span class="lb-audio-item-idx">${i + 1}</span>
                      <div class="lb-audio-item-details">
                        <span class="lb-audio-item-title">${esc(a.label || `Audio ${i + 1}`)}</span>
                        <span class="lb-audio-item-fmt">Nota de voz WhatsApp / Audio</span>
                      </div>
                      <span class="lb-audio-item-playicon">▶</span>
                    </button>
                    <a href="${esc(a.url)}" download="${esc((a.label || `audio-${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_'))}.mp3" class="lb-audio-item-dl-btn" title="Descargar este audio">
                      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                    </a>
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        </div>
      `;

      // Eventos interactivos de la galería de audios
      const viewer = content.querySelector('#lb-audio-viewer');
      const audioEl = viewer?.querySelector('#lb-audio-element');
      const waveform = viewer?.querySelector('#lb-audio-waveform');
      const tagEl = viewer?.querySelector('#lb-audio-active-tag');
      const titleEl = viewer?.querySelector('#lb-audio-active-title');
      const dlBtn = viewer?.querySelector('#lb-audio-dl-btn');
      const tabBtn = viewer?.querySelector('#lb-audio-tab-btn');
      const rows = viewer?.querySelectorAll('.lb-audio-item-row');

      function selectAudio(audioIdx, autoPlay = true) {
        if (!audioItems[audioIdx]) return;
        const it = audioItems[audioIdx];
        rows?.forEach(r => {
          const isCurrent = Number(r.dataset.idx) === audioIdx;
          r.classList.toggle('active', isCurrent);
          const icon = r.querySelector('.lb-audio-item-playicon');
          if (icon) icon.textContent = isCurrent ? '🔊' : '▶';
        });
        if (audioEl) {
          audioEl.src = it.url;
          if (autoPlay) {
            audioEl.play().catch(() => {});
          }
        }
        if (tagEl) tagEl.textContent = `Pista ${audioIdx + 1} de ${audioItems.length}`;
        if (titleEl) titleEl.textContent = it.label || `Audio ${audioIdx + 1}`;
        if (dlBtn) {
          dlBtn.href = it.url;
          dlBtn.setAttribute('download', `${(it.label || `audio-${audioIdx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '_')}.mp3`);
        }
        if (tabBtn) tabBtn.href = it.url;
      }

      viewer?.querySelectorAll('.lb-audio-item-click').forEach(btn => {
        btn.addEventListener('click', () => {
          selectAudio(Number(btn.dataset.idx), true);
        });
      });

      // Animación de ondas cuando se reproduce
      if (audioEl && waveform) {
        audioEl.addEventListener('play', () => waveform.classList.add('is-playing'));
        audioEl.addEventListener('pause', () => waveform.classList.remove('is-playing'));
        audioEl.addEventListener('ended', () => {
          waveform.classList.remove('is-playing');
          const currentIdx = rows ? Array.from(rows).findIndex(r => r.classList.contains('active')) : -1;
          if (currentIdx >= 0 && currentIdx < audioItems.length - 1) {
            selectAudio(currentIdx + 1, true);
          }
        });
      }

      // Selector de velocidad
      viewer?.querySelectorAll('.lb-speed-chip').forEach(btn => {
        btn.addEventListener('click', () => {
          viewer.querySelectorAll('.lb-speed-chip').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          const rate = Number(btn.dataset.rate) || 1;
          if (audioEl) audioEl.playbackRate = rate;
        });
      });

      // Ocultar flechas y thumbs para audio gallery
      prevBtn.style.display = 'none';
      nextBtn.style.display = 'none';
      counter.textContent = '';
      thumbBar.style.display = 'none';
      return;

    } else {
      box.classList.remove('lb-pdf-mode');
      box.classList.remove('lb-audio-mode');
      // HTML libre (legacy)
      content.innerHTML = item.html || '';
    }

    // Contador
    counter.textContent = items.length > 1 ? `${cur + 1} / ${items.length}` : '';

    // Resaltar miniatura activa
    thumbBar.querySelectorAll('.lb-thumb').forEach((t, i) => {
      t.classList.toggle('active', i === cur);
    });

    // Mostrar/ocultar flechas
    prevBtn.style.display = items.length > 1 ? '' : 'none';
    nextBtn.style.display = items.length > 1 ? '' : 'none';
  }

  // Flechas
  box._prev = () => renderSlide(cur - 1);
  box._next = () => renderSlide(cur + 1);
  prevBtn.onclick = box._prev;
  nextBtn.onclick = box._next;

  // Tira de miniaturas (solo para fotos; ocultar para videos o html libre)
  const hasPhotos = items.every(i => i.type === 'photo');
  if (hasPhotos && items.length > 1) {
    thumbBar.innerHTML = items.map((item, i) =>
      `<button class="lb-thumb ${i === 0 ? 'active' : ''}" data-idx="${i}" aria-label="Foto ${i+1}">
         <img src="${esc(item.url)}" alt="" loading="lazy" />
       </button>`
    ).join('');
    thumbBar.querySelectorAll('.lb-thumb').forEach(btn => {
      btn.onclick = () => renderSlide(Number(btn.dataset.idx));
    });
    thumbBar.style.display = '';
  } else {
    thumbBar.innerHTML = '';
    thumbBar.style.display = 'none';
  }

  renderSlide(0);
  box.classList.add('open');
}

// ── Abrir modal flotante de edición de punto ───────────────────────────────
function abrirSidebarEditor(codigoRegistro, feature) {
  window.dispatchEvent(new CustomEvent('bim-open-editor-modal', {
    detail: { codigoRegistro, feature }
  }));
}

// ── Centrado Inteligente en Visor 3D ─────────────────────────────────────
export function centrarFoco3D(map, coords) {
  if (!map || !coords) return;
  const [lng, lat] = coords;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return;

  // Centrar directamente y con suavidad en las coordenadas exactas originales del punto,
  // respetando la orientación y evitando saltos de rotación u offsets confusos
  map.easeTo({
    center: [lng, lat],
    zoom: Math.max(map.getZoom(), 18),
    duration: 600,
    essential: true
  });
}

// ── POPUP ESTILO APPLE / STEVE JOBS ────────────────────────────────────────────────
let currentPopup = null;
export function openFichaPopup(state, feature, pixelOffset) {
  if (!state.map) return;
  const p = feature.properties || {};
  const coords = feature.geometry?.coordinates;
  if (!coords?.length) return;

  const [lng, lat] = coords;
  if (currentPopup) { currentPopup.remove(); currentPopup = null; }

  // Sincronizar automáticamente con el panel lateral para que siempre esté listo
  window.dispatchEvent(new CustomEvent('bim-edit-point', {
    detail: { codigoRegistro: p.codigoRegistro, feature, silent: true }
  }));

  // Datos del punto
  const rawFotos = Array.isArray(p.fotos) ? p.fotos : [];
  const fotos = rawFotos.map(f=> ({...f, url: resolveSrc(f.url)}));
  const heroFoto = fotos[0]?.url || resolveSrc(p.fotoFachada) || resolveSrc(p.fotoUrl) || null;
  const heroLabel = fotos[0]?.label || 'Fachada Principal';
  
  // Audios: soporte para array p.audios y fallback a p.audioHistoriaUrl
  const rawAudios = Array.isArray(p.audios) ? p.audios : (p.audioHistoriaUrl ? [{ url: p.audioHistoriaUrl, label: 'Historia oral · Nota de voz' }] : []);
  const audios = rawAudios.filter(a => a && (a.url || typeof a === 'string')).map((a, i) => {
    const u = typeof a === 'string' ? a : a.url;
    const l = (typeof a === 'object' && a.label) ? a.label : `Nota de voz ${i + 1}`;
    return { url: resolveSrc(u), label: l };
  });
  const audioUrl = audios[0]?.url || null;
  const videos = Array.isArray(p.videos) ? p.videos.filter(v => v?.url).map(v=> ({...v, url: resolveSrc(v.url)})) : [];
  const rawPdfs = Array.isArray(p.pdfs) ? p.pdfs : (typeof p.pdfs === 'string' ? [{ url: p.pdfs, label: 'Documento' }] : []);
  const pdfs = rawPdfs.filter(d => d && (d.url || typeof d === 'string')).map((d, i) => {
    const u = typeof d === 'string' ? d : d.url;
    const l = (typeof d === 'object' && d.label) ? d.label : (typeof d === 'string' ? d.split('/').pop() : `Documento ${i + 1}`);
    return { url: resolveSrc(u), label: l };
  });
  if (p.pdfUrl && !pdfs.some(x => x.url === resolveSrc(p.pdfUrl))) {
    pdfs.push({ url: resolveSrc(p.pdfUrl), label: 'Ficha PDF / Documento' });
  }
  if (p.planosUrl && !pdfs.some(x => x.url === resolveSrc(p.planosUrl))) {
    pdfs.push({ url: resolveSrc(p.planosUrl), label: 'Plano Arquitectónico' });
  }
  if (p.videoUrl) videos.push({ url: resolveSrc(p.videoUrl), label: 'Video' });

  // ── Visibilidad del contenido ─────────────────────────────────────────────
  // ADMIN: ve todo. PÚBLICO:
  //   • encuesta visible  → todo el contenido
  //   • encuesta oculta   → solo fotos + pestaña "Ficha catastral"
  const esAdminSesion = !!getSession();
  const contenidoCompleto = esAdminSesion || esVisiblePublico(feature);
  const vis = (k) => contenidoCompleto || k === 'fotos';

  // PDF "FICHA OBSERVACIONAL": se sube por punto (Editar › Multimedia) y se
  // muestra SIEMPRE para el admin.
  const FICHA_OBS_RE = /ficha\s*observacional/i;
  const fichaObsPdf = pdfs.find(d => FICHA_OBS_RE.test(String(d.label || ''))) || null;
  const pdfsNormales = pdfs.filter(d => d !== fichaObsPdf);

  // Ficha catastral: PDF único por encuesta (se sube desde Editar › Ficha catastral)
  const fichaCatastral = (p.fichaCatastralPdf && p.fichaCatastralPdf.url)
    ? { url: resolveSrc(p.fichaCatastralPdf.url), label: p.fichaCatastralPdf.label || 'FICHA CATASTRAL' }
    : null;

  // Pestañas del popup (público: solo la catastral; admin: todas)
  const TABS = [
    { id: 'relato', label: 'Relato', key: 'relato' },
    { id: 'materiales', label: 'Materiales', key: 'materiales' },
    { id: 'danos', label: 'Patologías', key: 'patologias' },
    { id: 'patrimonio', label: 'Patrimonio', key: 'patrimonio' },
    { id: 'historico', label: 'Histórico', key: 'historico' }
  ].filter(t => vis(t.key));
  if (fichaCatastral) TABS.push({ id: 'catastral', label: '📄 Ficha catastral', key: 'catastral' });

  const hayChips = vis('fotos') || vis('audios') || vis('videos') || vis('pdfs') || !!fichaObsPdf;

  const codigo = p.codigoRegistro || 'FICHA';
  const titulo = p.entrevistado || p.apellidosFamilia || p.nombre || 'Vivienda Tradicional';
  const subtitulo = p.sectorComunidad || 'Andahuaylillas';
  const desc = p.historiaTexto || p.observacionesAdicionales || '';
  const encuestador = p.estudiante || 'Equipo BIM';
  const anoCon = p.anioConstruccion ? String(p.anioConstruccion) : (p.antiguedad || 'Tradicional');

  const danos = Array.isArray(p.danosVisibles) ? p.danosVisibles
    : (p.danosVisibles ? String(p.danosVisibles).split(',').map(s => s.trim()) : []);
  const elementos = Array.isArray(p.elementosValor) ? p.elementosValor
    : (p.elementosValor ? String(p.elementosValor).split(',').map(s => s.trim()) : []);
  const usos = Array.isArray(p.usoActual) ? p.usoActual
    : (p.usoActual ? String(p.usoActual).split(',').map(s => s.trim()) : []);
  const historialList = Array.isArray(p.historial) ? p.historial : [];
  const historialItemsHtml = historialList.map(h => {
    const fHtml = Array.isArray(h.fotos) && h.fotos.length
      ? `<div class="timeline-photos">${h.fotos.map(f => `<img src="${esc(resolveSrc(f.url))}" alt="${esc(f.label || '')}" class="timeline-thumb" title="${esc(f.label || '')}" />`).join('')}</div>`
      : '';
    const dHtml = Array.isArray(h.danosVisibles) && h.danosVisibles.length
      ? `<div class="apple-chips-wrap" style="margin-top:4px;">${h.danosVisibles.map(d => `<span class="apple-chip chip-danos">⚠️ ${esc(d)}</span>`).join('')}</div>`
      : '';
    return `
      <div class="apple-timeline-item">
        <div class="timeline-header-row">
          <span class="timeline-year-badge">${esc(h.anioRegistro || h.anio)}</span>
          ${estadoBadgeHtml(h.estadoConservacion)}
        </div>
        ${dHtml}
        ${h.observacionesDanos ? `<p class="timeline-obs">${esc(h.observacionesDanos)}</p>` : ''}
        ${h.historiaTexto ? `<p class="timeline-desc">"${esc(h.historiaTexto)}"</p>` : ''}
        ${fHtml}
      </div>
    `;
  }).join('');

  const container = document.createElement('div');
  container.className = 's123-apple-popup';

  // ── HTML del popup ────────────────────────────────────────────────────
  container.innerHTML = `
    <!-- Hero Foto -->
    <div class="s123-hero-frame">
      ${heroFoto
        ? `<img src="${esc(heroFoto)}" alt="${esc(titulo)}" class="s123-hero-img" loading="lazy" />
           <div class="s123-hero-overlay"></div>
           <span class="s123-hero-caption">${esc(heroLabel)}</span>`
        : `<div class="s123-hero-placeholder">
             <span class="hero-icon">🏛️</span>
             <span class="hero-subtext">Patrimonio Vivo · Andahuaylillas</span>
           </div>`}
      ${contenidoCompleto ? `<div class="s123-floating-status">${estadoBadgeHtml(p.estadoConservacion)}</div>` : ''}
      <div class="s123-ifc-tag">
        ${p.idModelo != null ? `🏢 Manzana #${p.idModelo}` : '📍 Punto'}
      </div>
    </div>

    <!-- Título + Botón Editar (solo visible con sesión iniciada) -->
    <div class="s123-header-body">
      <div class="s123-title-row">
        <div style="flex:1;min-width:0;">
          <h3 class="s123-main-title">${esc(titulo)}</h3>
          <p class="s123-sub-title">📍 ${esc(subtitulo)} · <span class="s123-code">${esc(codigo)}</span></p>
          ${getSession() && !esVisiblePublico(feature)
            ? `<span class="s123-oculta-badge" title="El público solo ve fotos y la ficha catastral">🙈 Detalle oculto al público</span>`
            : ''}
        </div>
        ${getSession() ? `
        <button type="button" class="btn-apple-quick-edit" id="btn-popup-editar" title="Editar Ficha / Subir Multimedia">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="13" height="13">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
          Editar
        </button>` : ''}
      </div>
    </div>

    <!-- Acciones Multimedia Rápidas -->
    ${hayChips ? `
    <div class="s123-apple-actions">
      ${vis('fotos') ? `
      <button type="button" class="apple-action-chip ${fotos.length ? 'has-media' : ''}" data-act="foto" ${!fotos.length ? 'disabled' : ''}>
        <span class="act-icon">📸</span>
        <span class="act-label">${fotos.length ? `${fotos.length} Foto${fotos.length > 1 ? 's' : ''}` : 'Sin fotos'}</span>
      </button>` : ''}
      ${vis('audios') ? `
      <button type="button" class="apple-action-chip ${audios.length ? 'has-media' : ''}" data-act="audio" ${!audios.length ? 'disabled' : ''}>
        <span class="act-icon">🎙️</span>
        <span class="act-label">${audios.length ? `${audios.length} Audio${audios.length > 1 ? 's' : ''}` : 'Sin audio'}</span>
      </button>` : ''}
      ${vis('videos') ? `
      <button type="button" class="apple-action-chip ${videos.length ? 'has-media' : ''}" data-act="video" ${!videos.length ? 'disabled' : ''}>
        <span class="act-icon">🎬</span>
        <span class="act-label">${videos.length ? `${videos.length} Video${videos.length > 1 ? 's' : ''}` : 'Sin video'}</span>
      </button>` : ''}
      ${vis('pdfs') ? `
      <button type="button" class="apple-action-chip ${pdfsNormales.length ? 'has-media' : ''}" data-act="pdf" ${!pdfsNormales.length ? 'disabled' : ''}>
        <span class="act-icon">📄</span>
        <span class="act-label">${pdfsNormales.length ? `${pdfsNormales.length} PDF${pdfsNormales.length > 1 ? 's' : ''}` : 'Sin planos'}</span>
      </button>` : ''}
      ${contenidoCompleto && fichaObsPdf ? `
      <button type="button" class="apple-action-chip has-media ficha-obs-chip" data-act="ficha-obs" title="Abrir FICHA OBSERVACIONAL">
        <span class="act-icon">📋</span>
        <span class="act-label">Ficha Observacional</span>
      </button>` : ''}
    </div>` : ''}

    <!-- Zona Inline de Reproducción -->
    <div class="apple-inline-zone" id="apple-inline-zone"></div>

    ${TABS.length ? `
    <!-- Pestañas estilo iOS Segmented Control -->
    <div class="s123-segmented-tabs" role="tablist">
      ${TABS.map((t, i) => `<button class="seg-tab ${i === 0 ? 'active' : ''}" data-ptab="${t.id}" role="tab">${t.label}</button>`).join('')}
    </div>` : ''}

    <!-- Paneles de Contenido -->
    ${TABS.length ? `
    <div class="s123-panels-container">

      ${vis('relato') ? `
      <div class="s123-panel ${TABS[0]?.id === 'relato' ? 'active' : ''}" id="ptab-relato">
        ${desc
          ? `<div class="apple-story-card"><div class="story-quote-icon">"</div><p class="story-body">${esc(desc)}</p></div>`
          : `<p class="apple-empty-note">Sin relato registrado aún. Usa <em>Editar</em> para añadir la historia.</p>`}
        <div class="apple-meta-grid">
          <div class="meta-item"><span class="meta-k">Año construcción</span><span class="meta-v">${esc(anoCon)}</span></div>
          <div class="meta-item"><span class="meta-k">Encuestador</span><span class="meta-v">${esc(encuestador)}</span></div>
        </div>
      </div>` : ''}

      ${vis('materiales') ? `
      <div class="s123-panel ${TABS[0]?.id === 'materiales' ? 'active' : ''}" id="ptab-materiales">
        <div class="apple-props-list">
          ${usos.length ? `<div class="apple-prop-row"><span>Uso</span><strong>${esc(usos.join(', '))}</strong></div>` : ''}
          ${p.materialMuros ? `<div class="apple-prop-row"><span>Muros</span><strong>${esc(p.materialMuros)}</strong></div>` : ''}
          ${p.materialTecho ? `<div class="apple-prop-row"><span>Techo</span><strong>${esc(p.materialTecho)}</strong></div>` : ''}
          ${p.materialPuertas ? `<div class="apple-prop-row"><span>Puertas</span><strong>${esc(p.materialPuertas)}</strong></div>` : ''}
          ${p.materialVentanas ? `<div class="apple-prop-row"><span>Ventanas</span><strong>${esc(p.materialVentanas)}</strong></div>` : ''}
          ${p.acabadoFachada ? `<div class="apple-prop-row"><span>Acabado</span><strong>${esc(p.acabadoFachada)}</strong></div>` : ''}
          ${(p.colorMuros || p.colorPuertas) ? `<div class="apple-prop-row"><span>Color muros</span><strong>${esc(p.colorMuros || '—')}</strong></div>
          <div class="apple-prop-row"><span>Color puertas</span><strong>${esc(p.colorPuertas || '—')}</strong></div>` : ''}
          ${p.alturaEdificacion ? `<div class="apple-prop-row"><span>Altura</span><strong>${esc(p.alturaEdificacion)}</strong></div>` : ''}
          ${!p.materialMuros && !p.materialTecho && !usos.length ? `<p class="apple-empty-note">Sin datos de materialidad. Carga un GeoJSON Survey123 con atributos.</p>` : ''}
        </div>
      </div>` : ''}

      ${vis('patologias') ? `
      <div class="s123-panel ${TABS[0]?.id === 'danos' ? 'active' : ''}" id="ptab-danos">
        <div class="s123-status-header-row">
          <span class="apple-section-header">Estado general</span>
          ${estadoBadgeHtml(p.estadoConservacion)}
        </div>
        <div class="apple-section-header" style="margin-top:8px;">Daños detectados:</div>
        <div class="apple-chips-wrap">
          ${danos.length
            ? danos.map(d => `<span class="apple-chip chip-danos">⚠️ ${esc(d)}</span>`).join('')
            : '<span class="apple-empty-tag">✓ Sin daños graves registrados</span>'}
        </div>
        ${p.observacionesDanos ? `<div class="apple-obs-box"><strong>Observaciones:</strong><p>${esc(p.observacionesDanos)}</p></div>` : ''}
      </div>` : ''}

      ${vis('patrimonio') ? `
      <div class="s123-panel ${TABS[0]?.id === 'patrimonio' ? 'active' : ''}" id="ptab-patrimonio">
        <div class="apple-section-header">Elementos patrimoniales:</div>
        <div class="apple-chips-wrap">
          ${elementos.length
            ? elementos.map(el => `<span class="apple-chip chip-patrimonio">🏛️ ${esc(el)}</span>`).join('')
            : '<span class="apple-empty-tag">Sin elementos singulares marcados</span>'}
        </div>
        <div class="apple-props-list" style="margin-top:8px;">
          ${p.relacionCalle ? `<div class="apple-prop-row"><span>Relación calle</span><strong>${esc(p.relacionCalle)}</strong></div>` : ''}
          ${p.tienePatio ? `<div class="apple-prop-row"><span>Patio interior</span><strong>${esc(p.tienePatio)}</strong></div>` : ''}
          ${p.tieneHuerto ? `<div class="apple-prop-row"><span>Huerto</span><strong>${esc(p.tieneHuerto)}</strong></div>` : ''}
        </div>
      </div>` : ''}

      ${vis('historico') ? `
      <div class="s123-panel ${TABS[0]?.id === 'historico' ? 'active' : ''}" id="ptab-historico">
        <div class="apple-section-header">Historial temporal de este punto:</div>
        <div class="apple-timeline-list">
          <div class="apple-timeline-item actual">
            <div class="timeline-header-row">
              <span class="timeline-year-badge">${esc(p.anioRegistro || new Date().getFullYear())} (Actual)</span>
              ${estadoBadgeHtml(p.estadoConservacion)}
            </div>
            ${danos.length ? `<div class="apple-chips-wrap" style="margin-top:4px;">${danos.map(d => `<span class="apple-chip chip-danos">⚠️ ${esc(d)}</span>`).join('')}</div>` : ''}
            ${p.observacionesDanos ? `<p class="timeline-obs">${esc(p.observacionesDanos)}</p>` : ''}
          </div>
          ${historialItemsHtml || '<p class="apple-empty-note" style="margin-top:6px;">No hay registros de años anteriores para este punto.</p>'}
        </div>
      </div>` : ''}

      ${fichaCatastral ? `
      <div class="s123-panel ${TABS[0]?.id === 'catastral' ? 'active' : ''}" id="ptab-catastral">
        <div class="apple-section-header">Ficha catastral del predio</div>
        <iframe class="s123-pdf-frame" src="${esc(fichaCatastral.url)}#view=FitH" title="Ficha catastral (PDF)" loading="lazy"></iframe>
        <a class="s123-pdf-open" href="${esc(fichaCatastral.url)}" target="_blank" rel="noopener">📄 Abrir en una pestaña nueva</a>
      </div>` : ''}

    </div>` : ''}
  `;

  // ── Lógica de pestañas ────────────────────────────────────────────────
  const tabBtns = container.querySelectorAll('.seg-tab');
  const tabPanels = container.querySelectorAll('.s123-panel');
  tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      tabBtns.forEach(b => b.classList.remove('active'));
      tabPanels.forEach(tp => tp.classList.remove('active'));
      btn.classList.add('active');
      container.querySelector(`#ptab-${btn.dataset.ptab}`)?.classList.add('active');
    });
  });

  // ── Botón Editar → abre modal de edición flotante y sidebar ─────────
  container.querySelector('#btn-popup-editar')?.addEventListener('click', () => {
    if (currentPopup) { currentPopup.remove(); currentPopup = null; }
    abrirSidebarEditor(p.codigoRegistro, feature);
    window.dispatchEvent(new CustomEvent('bim-open-editor-modal', {
      detail: { codigoRegistro: p.codigoRegistro, feature }
    }));
  });

  // ── Acciones Multimedia Inline ────────────────────────────────────────
  const inlineZone = container.querySelector('#apple-inline-zone');

  container.querySelectorAll('.apple-action-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;

      if (act === 'foto') {
        if (!fotos.length) return;
        // Carrusel de fotos con miniaturas
        openLightbox(fotos.map(f => ({
          type: 'photo',
          url: f.url,
          label: f.label || 'Foto'
        })));

      } else if (act === 'audio') {
        if (!audios.length) return;
        // Abrir en ventana/modal dedicada (como fotos, videos y PDFs) para que el popup no se quede chico
        openLightbox([{
          type: 'audio-gallery',
          audios: audios,
          puntoTitulo: titulo,
          puntoCodigo: codigo,
          puntoSub: subtitulo
        }]);

      } else if (act === 'video') {
        if (!videos.length) return;
        // Carrusel de videos
        openLightbox(videos.map(v => ({
          type: 'video',
          url: v.url,
          label: v.label || 'Video'
        })));

      } else if (act === 'pdf') {
        if (!pdfsNormales.length) { showToast('Sin documentos PDF adjuntos', 'info'); return; }
        // Visor PDF en lightbox: lista de documentos + iframe embebido
        openLightbox([{
          type: 'pdf-list',
          pdfs: pdfsNormales
        }]);

      } else if (act === 'ficha-obs') {
        // FICHA OBSERVACIONAL: siempre disponible (sección fija del popup)
        if (!fichaObsPdf) { showToast('Este punto aún no tiene la Ficha Observacional', 'info'); return; }
        openLightbox([{ type: 'pdf-list', pdfs: [fichaObsPdf] }]);
      }
    });
  });

  // ── Crear el Popup anclado en la posición del badge / letrero 3D ────────────
  // pixelOffset = [dx, dy] en píxeles desde la coordenada de suelo hasta el badge
  const popOffset = pixelOffset ? [pixelOffset[0], pixelOffset[1] - 16] : [0, -22];
  currentPopup = new maplibregl.Popup({
    closeButton: true,
    closeOnClick: false,
    offset: popOffset,
    maxWidth: '440px',
    className: 's123-apple-popup-wrapper'
  })
    .setLngLat([lng, lat])
    .setDOMContent(container)
    .addTo(state.map);

  // Al cerrar el popup: pausar todo el audio/video inline para que no siga sonando
  currentPopup.on('close', () => {
    stopAllMedia(container);
    // También cerrar el lightbox si está abierto
    const lb = document.getElementById('media-lightbox');
    if (lb?.classList.contains('open')) {
      stopAllMedia(lb);
      lb.classList.remove('open');
    }
  });

  // Forzar el popup al frente del WebGL canvas en vista 3D
  setTimeout(() => {
    const popupEl = document.querySelector('.s123-apple-popup-wrapper');
    if (popupEl) {
      popupEl.style.zIndex = '9999';
      const content = popupEl.querySelector('.maplibregl-popup-content');
      if (content) content.style.zIndex = '9999';
    }
  }, 10);
}

// ── BALIZAS 3D NATIVAS EN THREE.JS (0% DESFASE, PRECISIÓN MATEMÁTICA) ────────
let puntosGroup = null;

// ── Dos colores: VERDE (completo) vs NARANJA (parcial) ──
// Completo = foto + audio + PDF + ficha llena
// Parcial  = foto + ficha llena (sin audio y/o sin PDF)
function getCompleteness(props) {
  const p = props || {};
  const hasFoto = !!(Array.isArray(p.fotos) && p.fotos.length) || !!p.fotoFachada || !!p.fotoUrl;
  const hasAudio = !!p.audioHistoriaUrl || !!(Array.isArray(p.audios) && p.audios.length);
  const hasPdf = !!(Array.isArray(p.pdfs) && p.pdfs.length) || !!p.pdfUrl || !!p.planosUrl;
  const hasFicha = !!(p.entrevistado || p.apellidosFamilia || p.historiaTexto || p.nombre);
  if (hasFoto && hasAudio && hasPdf && hasFicha) return 'completo';
  if (hasFoto && hasFicha) return 'parcial';
  return 'vacio';
}

function completenessColor(c) {
  // Verde = completo, Naranja = parcial, Rojo = sin datos
  if (c === 'completo') return { c0: '#10b981', c1: '#065f46', glow: 'rgba(16,185,129,0.70)',  hexHead: 0x10b981, hexGlow: 0x34D399, label: 'Completo',  labelColor: '#6EE7B7' };
  if (c === 'parcial')  return { c0: '#f59e0b', c1: '#92400e', glow: 'rgba(245,158,11,0.70)',  hexHead: 0xF59E0B, hexGlow: 0xFBBF24, label: 'Parcial',   labelColor: '#FDE68A' };
  return                       { c0: '#ef4444', c1: '#7f1d1d', glow: 'rgba(239, 68, 68,0.65)', hexHead: 0xEF4444, hexGlow: 0xF87171, label: 'Sin datos', labelColor: '#FCA5A5' };
}

// ── ESTILO: Pin Cartográfico ─────────────────────────────────────────────────
// Badge pill oscuro con franja lateral de color, código, nombre y estado.
function createBadgeTexture(codigo, estado, nombre, icono, completeness) {
  // ── Canvas: badge pill oscuro con franja de color ─────────────────────────
  const DPR = Math.min(window.devicePixelRatio || 1, 3);
  const W = 660, H = 290;
  const canvas = document.createElement('canvas');
  canvas.width  = W * DPR;
  canvas.height = H * DPR;
  const ctx = canvas.getContext('2d');
  ctx.scale(DPR, DPR);

  const cc = completenessColor(completeness || 'vacio');
  const accent = cc.c0;    // color principal del estado
  const dark   = cc.c1;    // tono oscuro del estado

  ctx.clearRect(0, 0, W, H);

  // ── Cola triangular hacia abajo ───────────────────────────────────────────
  const pillH = H - 32;
  const tailX = W / 2, tailY = H - 2, tailW = 20;
  ctx.save();
  ctx.shadowColor = cc.glow;
  ctx.shadowBlur  = 16;
  ctx.fillStyle   = dark;
  ctx.beginPath();
  ctx.moveTo(tailX - tailW, pillH);
  ctx.lineTo(tailX, tailY);
  ctx.lineTo(tailX + tailW, pillH);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  // ── Cuerpo oscuro translúcido ─────────────────────────────────────────────
  const pad = 8, r = 36;
  const bx = pad, by = pad, bw = W - pad * 2, bh = pillH - pad;
  ctx.save();
  ctx.shadowColor   = 'rgba(0,0,0,0.70)';
  ctx.shadowBlur    = 24;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle     = 'rgba(10,12,18,0.91)';
  ctx.beginPath();
  ctx.roundRect(bx, by, bw, bh, r);
  ctx.fill();
  ctx.restore();

  // ── Borde delgado del color del estado ───────────────────────────────────
  ctx.save();
  ctx.shadowColor = cc.glow;
  ctx.shadowBlur  = 10;
  ctx.lineWidth   = 3;
  ctx.strokeStyle = accent;
  ctx.beginPath();
  ctx.roundRect(bx, by, bw, bh, r);
  ctx.stroke();
  ctx.restore();

  // ── Franja vertical izquierda del color del estado ────────────────────────
  const stripeW = 18;
  ctx.save();
  const stripeGrad = ctx.createLinearGradient(bx, by, bx, by + bh);
  stripeGrad.addColorStop(0, accent);
  stripeGrad.addColorStop(1, dark);
  ctx.fillStyle = stripeGrad;
  ctx.beginPath();
  ctx.roundRect(bx, by, stripeW, bh, [r, 0, 0, r]);
  ctx.fill();
  ctx.restore();

  // ── Reflejo sutil en la parte superior ────────────────────────────────────
  const shine = ctx.createLinearGradient(bx, by, bx, by + bh * 0.40);
  shine.addColorStop(0, 'rgba(255,255,255,0.08)');
  shine.addColorStop(1, 'rgba(255,255,255,0.00)');
  ctx.save();
  ctx.fillStyle = shine;
  ctx.beginPath();
  ctx.roundRect(bx + stripeW, by + 4, bw - stripeW - 4, bh * 0.40, [0, r - 4, 0, 0]);
  ctx.fill();
  ctx.restore();

  // ── Pastilla del código ───────────────────────────────────────────────────
  const midY  = by + bh / 2;
  const capX  = bx + stripeW + 14;
  const capW  = 108, capH = bh * 0.56, capR = 20;
  const capY  = midY - capH / 2;
  ctx.save();
  const capGrad = ctx.createLinearGradient(capX, capY, capX, capY + capH);
  capGrad.addColorStop(0, accent);
  capGrad.addColorStop(1, dark);
  ctx.shadowColor = cc.glow;
  ctx.shadowBlur  = 10;
  ctx.fillStyle   = capGrad;
  ctx.beginPath();
  ctx.roundRect(capX, capY, capW, capH, capR);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.fillStyle    = '#ffffff';
  ctx.font         = 'bold 29px "Inter", system-ui, sans-serif';
  ctx.textAlign    = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(codigo).slice(0, 6), capX + capW / 2, midY + 1);
  ctx.restore();

  // ── Nombre de familia ─────────────────────────────────────────────────────
  const nameX    = capX + capW + 16;
  const maxNameW = bw - (nameX - bx) - 18;
  ctx.save();
  ctx.fillStyle    = '#F1F5F9';
  ctx.font         = 'bold 23px "Inter", system-ui, sans-serif';
  ctx.textAlign    = 'left';
  ctx.textBaseline = 'middle';
  let nomTxt = nombre || icono || '';
  while (nomTxt.length > 1 && ctx.measureText(nomTxt).width > maxNameW) {
    nomTxt = nomTxt.slice(0, -1);
  }
  if (nomTxt !== (nombre || icono || '')) nomTxt += '…';
  ctx.fillText(nomTxt, nameX, midY - 15);
  ctx.restore();

  // ── Etiqueta de estado ────────────────────────────────────────────────────
  ctx.save();
  ctx.fillStyle    = cc.labelColor;
  ctx.font         = '19px "Inter", system-ui, sans-serif';
  ctx.textAlign    = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('● ' + cc.label, nameX, midY + 16);
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

// Referencias a sprites para escala dinámica por zoom
let _allSprites = [];

export function updateBeacons3D(state) {
  if (!state.scene) return;
  if (!puntosGroup) {
    puntosGroup = new THREE.Group();
    puntosGroup.name = 'puntos-encuesta-3d-group';
    state.scene.add(puntosGroup);
  }

  // Limpiar balizas anteriores
  _allSprites = [];
  while (puntosGroup.children.length > 0) {
    const grp = puntosGroup.children[0];
    grp.traverse(obj => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        if (Array.isArray(obj.material)) obj.material.forEach(m => { if (m.map) m.map.dispose(); m.dispose(); });
        else { if (obj.material.map) obj.material.map.dispose(); obj.material.dispose(); }
      }
    });
    puntosGroup.remove(grp);
  }

  const fc = state.geojsonData || state.cachedFichasGeoJSON;
  if (!fc?.features?.length) return;

  const origin = state.origin;
  const mercG = maplibregl.MercatorCoordinate.fromLngLat({ lng: origin[0], lat: origin[1] }, 0);
  const sG = mercG.meterInMercatorCoordinateUnits() * (state.scale || 1);

  fc.features.forEach(feat => {
    if (feat.geometry?.type !== 'Point' || !Array.isArray(feat.geometry.coordinates)) return;
    const [lng, lat] = feat.geometry.coordinates;
    const p = feat.properties || {};

    const completeness = getCompleteness(p);
    const cc = completenessColor(completeness);
    const styleHex = /^#[0-9a-f]{6}$/i.test(String(p._styleColor || '')) ? p._styleColor : cc.c0;
    let colorHex = parseInt(styleHex.slice(1), 16);

    let groundAlt = 0;
    if (state.map?.queryTerrainElevation) {
      try {
        const t = state.map.queryTerrainElevation([lng, lat]);
        if (typeof t === 'number' && Number.isFinite(t)) groundAlt = t;
      } catch (_) {}
    }

    const mM = maplibregl.MercatorCoordinate.fromLngLat({ lng, lat }, groundAlt);
    const px = (mM.x - mercG.x) / sG;
    const py = (mM.z - mercG.z) / sG;
    const pz = (mM.y - mercG.y) / sG;

    const beacon = new THREE.Group();
    beacon.position.set(px, py, pz);
    beacon.userData = { feature: feat, lng, lat, codigoRegistro: p.codigoRegistro };

    // ── PIN CARTOGRÁFICO ──────────────────────────────────────────────────────
    // Palo delgado + cabeza esférica prominente con aureola de color + halo en suelo
    const mastHeight = 11;
    const HEAD_Y     = mastHeight + 0.8; // posición Y del centro de la cabeza

    // ── 1. Palo fino (cilindro delgado, blanco-grisáceo) ─────────────────────
    const poleGeo = new THREE.CylinderGeometry(0.06, 0.10, mastHeight, 8);
    const poleMat = new THREE.MeshBasicMaterial({
      color: 0xDDE1E7,
      transparent: true, opacity: 0.92,
      depthTest: true
    });
    const pole = new THREE.Mesh(poleGeo, poleMat);
    pole.position.y = mastHeight / 2;
    pole.userData = beacon.userData;
    beacon.add(pole);

    // ── 2. Cabeza esférica prominente (color del estado) ──────────────────────
    const headR   = 1.15;
    const headGeo = new THREE.SphereGeometry(headR, 20, 20);
    const headMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true, opacity: 0.98,
      depthTest: true
    });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = HEAD_Y;
    head.userData = { ...beacon.userData, styleRole: 'color' };
    beacon.add(head);

    // Casquete brillante superior (reflejo interior)
    const capGeo = new THREE.SphereGeometry(headR * 0.90, 14, 14, 0, Math.PI * 2, 0, Math.PI * 0.45);
    const capMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true, opacity: 0.22,
      depthTest: false
    });
    const cap = new THREE.Mesh(capGeo, capMat);
    cap.position.y = HEAD_Y;
    cap.userData = beacon.userData;
    beacon.add(cap);

    // ── 3. Aureola doble alrededor de la cabeza (anillo horizontal) ───────────
    [
      { inner: headR + 0.15, outer: headR + 0.60, op: 0.80 },
      { inner: headR + 0.75, outer: headR + 1.20, op: 0.35 }
    ].forEach(({ inner, outer, op }) => {
      const haloGeo = new THREE.RingGeometry(inner, outer, 32);
      const haloMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        side: THREE.DoubleSide,
        transparent: true, opacity: op,
        depthTest: false
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.position.y = HEAD_Y;
      halo.rotation.x = -Math.PI / 2; // plano horizontal
      halo.userData = { ...beacon.userData, styleRole: 'color' };
      beacon.add(halo);
    });

    // ── 4. Anillo en el suelo (marca cartográfica) ────────────────────────────
    [
      { inner: 0.50, outer: 1.10, op: 0.80 },
      { inner: 1.25, outer: 1.55, op: 0.40 }
    ].forEach(({ inner, outer, op }) => {
      const ringGeo = new THREE.RingGeometry(inner, outer, 36);
      const ringMat = new THREE.MeshBasicMaterial({
        color: colorHex,
        side: THREE.DoubleSide,
        transparent: true, opacity: op,
        depthTest: false
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.02;
      ring.userData = { ...beacon.userData, styleRole: 'color' };
      beacon.add(ring);
    });

    // El beacon NO lleva badge flotante: solo palo + cabeza coloreada + aureola
    // El clic en la cabeza esférica abre el popup (ver setupThreeRaycaster)
    // Guardar referencia a la cabeza para proyección en raycaster
    beacon.userData.headY = HEAD_Y;
    beacon.userData.headR = headR;

    puntosGroup.add(beacon);
  });

  // Escala inicial según zoom actual
  _applyZoomScale(state.map?.getZoom() ?? 17);

  // Actualizar escala en tiempo real al hacer zoom
  if (state.map && !state.map._beaconsZoomListenerSet) {
    state.map._beaconsZoomListenerSet = true;
    state.map.on('zoom', () => _applyZoomScale(state.map.getZoom()));
  }
}

// Recolorear las balizas existentes SIN reconstruir geometría.
// Se usa al cambiar de atributo o de color en el panel de simbología.
export function recolorBeacons3D(state) {
  if (!puntosGroup) return;
  for (const beacon of puntosGroup.children) {
    const props = beacon.userData?.feature?.properties || {};
    const hex = String(props._styleColor || '');
    if (!/^#[0-9a-f]{6}$/i.test(hex)) continue;
    const color = new THREE.Color(hex);
    beacon.traverse(obj => {
      if (obj.userData?.styleRole !== 'color') return;
      if (obj.material?.color) obj.material.color.copy(color);
    });
  }
  if (state.requestRepaint) state.requestRepaint();
  if (state.map) state.map.triggerRepaint();
}

// Escala del badge en función del zoom (pixels-per-meter aumenta con zoom)
function _applyZoomScale(zoom) {
  // A zoom 18 → escala 5m × 2.5m; a zoom 16 → 8m × 4m; a zoom 19+ → 3.5m × 1.75m
  const scale = Math.max(3.5, Math.min(12, 80 / Math.pow(2, zoom - 14)));
  _allSprites.forEach(s => s.scale.set(scale * 2.2, scale * 1.1, 1));
}

function setupThreeRaycaster(state) {
  const canvas = state.map?.getCanvas();
  if (!canvas || canvas._hasBIMRaycaster) return;
  canvas._hasBIMRaycaster = true;

  // ── Detección de clic en la cabeza esférica del pin ──────────────────────────────
  // Proyecta el centro de la cabeza a pantalla y mide distancia en píxeles.

  const HIT_RADIUS_HEAD = 40; // px  – zona de clic sobre la cabeza
  const _v3 = new THREE.Vector3();

  /** Proyecta el centro de la cabeza de un beacon a coordenadas de pantalla */
  function projectHead(beacon, rect) {
    _v3.copy(beacon.position);
    _v3.y += beacon.userData.headY ?? 12;
    const ndc = _v3.clone().project(state.camera);
    return {
      sx: (ndc.x + 1) / 2 * rect.width,
      sy: (-ndc.y + 1) / 2 * rect.height,
    };
  }

  canvas.addEventListener('click', (e) => {
    if (!state.camera || !puntosGroup || !puntosGroup.visible) return;

    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    let bestBeacon = null;
    let bestDist = Infinity;
    let bestHeadScreenPos = null;

    puntosGroup.children.forEach(beacon => {
      if (!beacon.userData?.feature) return;
      const { sx, sy } = projectHead(beacon, rect);
      const dist = Math.hypot(mx - sx, my - sy);
      if (dist < HIT_RADIUS_HEAD && dist < bestDist) {
        bestDist = dist;
        bestBeacon = beacon;
        bestHeadScreenPos = { sx, sy };
      }
    });

    if (bestBeacon) {
      e.stopPropagation();
      const { lng, lat } = bestBeacon.userData;

      // pixelOffset: del punto en el suelo (MapLibre) al centro de la cabeza (Three.js)
      let pixelOffset = null;
      if (bestHeadScreenPos) {
        const groundPx = state.map.project([lng, lat]);
        pixelOffset = [
          bestHeadScreenPos.sx - groundPx.x,
          bestHeadScreenPos.sy - groundPx.y
        ];
      }

      openFichaPopup(state, bestBeacon.userData.feature, pixelOffset);
      centrarFoco3D(state.map, [lng, lat]);
    }
  });

  // Cursor pointer al pasar sobre la cabeza del pin
  canvas.addEventListener('mousemove', (e) => {
    if (!state.camera || !puntosGroup || !puntosGroup.visible) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    let overHead = false;
    puntosGroup.children.forEach(beacon => {
      if (overHead || !beacon.userData?.feature) return;
      const { sx, sy } = projectHead(beacon, rect);
      if (Math.hypot(mx - sx, my - sy) < HIT_RADIUS_HEAD) overHead = true;
    });
    canvas.style.cursor = overHead ? 'pointer' : '';
  });
}

const LAYERS = ['pt-cluster', 'pt-count', 'pt-ground-pulse', 'pt-ground-target'];
const MIN_PIN_ZOOM = 14;


// ── SETUP PRINCIPAL ───────────────────────────────────────────────────────
export function setupPuntos(state) {
  const { map } = state;
  if (!map) return;

  function setupSources() {
    if (map.getSource('encuestas')) return;

    map.addSource('encuestas', {
      type: 'geojson',
      data: state.cachedFichasGeoJSON || { type: 'FeatureCollection', features: [] },
      cluster: true,
      clusterRadius: 35,
      clusterMaxZoom: 14
    });

    // Clusters para vista lejana
    map.addLayer({
      id: 'pt-cluster',
      type: 'circle',
      source: 'encuestas',
      filter: ['has', 'point_count'],
      maxzoom: MIN_PIN_ZOOM,
      paint: {
        'circle-color': '#10b981',
        'circle-radius': ['step', ['get', 'point_count'], 18, 5, 24, 15, 30],
        'circle-stroke-width': 3,
        'circle-stroke-color': 'rgba(255,255,255,0.90)',
        'circle-opacity': 0.95
      }
    });

    map.addLayer({
      id: 'pt-count',
      type: 'symbol',
      source: 'encuestas',
      filter: ['has', 'point_count'],
      maxzoom: MIN_PIN_ZOOM,
      layout: {
        'text-field': ['get', 'point_count_abbreviated'],
        'text-size': 12,
        'text-font': ['Open Sans Bold']
      },
      paint: { 'text-color': '#ffffff' }
    });

    map.addLayer({
      id: 'pt-ground-pulse',
      type: 'circle',
      source: 'encuestas',
      filter: ['!', ['has', 'point_count']],
      minzoom: MIN_PIN_ZOOM - 1,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 5, 17, 10, 20, 16],
        'circle-color': [
          'match', ['get', 'completeness'],
          'completo', 'rgba(16,185,129,0.22)',
          'parcial',  'rgba(245,158,11,0.22)',
          'rgba(239,68,68,0.20)'
        ],
        'circle-stroke-width': 1.5,
        'circle-stroke-color': [
          'match', ['get', 'completeness'],
          'completo', 'rgba(16,185,129,0.75)',
          'parcial',  'rgba(245,158,11,0.75)',
          'rgba(239,68,68,0.75)'
        ]
      }
    });

    map.addLayer({
      id: 'pt-ground-target',
      type: 'circle',
      source: 'encuestas',
      filter: ['!', ['has', 'point_count']],
      minzoom: MIN_PIN_ZOOM - 1,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, 3, 17, 4.5, 20, 6],
        'circle-color': '#ffffff',
        'circle-stroke-width': 2,
        'circle-stroke-color': [
          'match', ['get', 'completeness'],
          'completo', '#10b981',
          'parcial',  '#f59e0b',
          '#ef4444'
        ],
        'circle-opacity': 0.95
      }
    });

    // Click en dianas WebGL
    ['pt-ground-target', 'pt-ground-pulse'].forEach(id => {
      map.on('click', id, (e) => {
        const f = e.features?.[0];
        if (f) {
          const codigo = f.properties?.codigoRegistro;
          const originalFeat = state.cachedFichasGeoJSON?.features?.find(
            orig => orig.properties?.codigoRegistro === codigo
          ) || f;
          openFichaPopup(state, originalFeat);
          centrarFoco3D(state.map, f.geometry.coordinates);
        }
      });
      map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
    });

    // Click en clusters → zoom automático
    ['pt-cluster', 'pt-count'].forEach(id => {
      map.on('click', id, e => {
        const f = e.features[0];
        map.getClusterExpansionZoom(f.properties.cluster_id)
          .then(z => map.easeTo({ center: f.geometry.coordinates, zoom: Math.max(z, MIN_PIN_ZOOM), duration: 650 }))
          .catch(() => {});
      });
      map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
      map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
    });
  }

  // Inicialización de capas y fuentes
  if (map.getStyle()) {
    setupSources();
  } else {
    map.once('style.load', () => {
      setupSources();
      if (state.cachedFichasGeoJSON && map.getSource('encuestas')) {
        map.getSource('encuestas').setData(state.cachedFichasGeoJSON);
      }
    });
  }

  function setVis(v) {
    LAYERS.forEach(l => {
      try {
        if (map.getLayer && map.getLayer(l)) {
          map.setLayoutProperty(l, 'visibility', v ? 'visible' : 'none');
        }
      } catch (_) {}
    });
    if (puntosGroup) {
      puntosGroup.visible = v;
    }
  }

  async function cargar() {
    try {
      let res = await authFetch(BASE + '/api/fichas?t=' + Date.now());
      if (!res.ok) res = await fetch(BASE + '/data/fichas.geojson?t=' + Date.now());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      // El ojito no borra puntos: llega la ficha completa y el popup decide
      // qué mostrar al público (fotos + ficha catastral si está oculta).
      const fc = await res.json();
      state.cachedFichasGeoJSON = fc;
      state.geojsonData = fc; // alias inicial; simbología aplica filtros sobre esta copia
      // Estampar completitud (compatibilidad) y refrescar el motor de estilos.
      if (fc.features) {
        fc.features.forEach(f => {
          if (f.properties) f.properties.completeness = getCompleteness(f.properties);
        });
      }
      setupSources();
      if (typeof state.refreshSurveyFields === 'function') state.refreshSurveyFields();
      if (typeof state.applySurveyStyle === 'function') {
        state.applySurveyStyle();
      } else {
        if (map.getSource('encuestas')) map.getSource('encuestas').setData(fc);
        updateBeacons3D(state);
      }
      setupThreeRaycaster(state);
      if (typeof state.refreshEncStats === 'function') state.refreshEncStats();
      console.log(`[Encuestas] ${fc.features?.length || 0} balizas 3D nativas cargadas sobre el modelo IFC`);
    } catch (e) {
      console.warn('[Encuestas]', e?.message);
    }
  }

  setVis(state.showPuntos ?? true);
  cargar();

  state.updateBeacons3D = () => updateBeacons3D(state);
  state.recolorBeacons3D = () => recolorBeacons3D(state);
  state.setPuntosVisible = setVis;
  state.refreshPuntos = cargar;
  state._openPuntoPopup = (feature) => openFichaPopup(state, feature);
  window.addEventListener('bim-fichas-updated', cargar);

  // Si la escena Three.js todavía no existía cuando cargar() corrió la primera vez,
  // este evento (disparado por bim-layer onAdd) garantiza que los beacons se crean.
  window.addEventListener('bim-scene-ready', () => {
    if (state.cachedFichasGeoJSON) {
      updateBeacons3D(state);
      setupThreeRaycaster(state);
    }
  }, { once: true });
}
