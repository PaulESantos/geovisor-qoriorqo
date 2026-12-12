// ── auth-ui.js ───────────────────────────────────────────────────────────────
// Módulo de Autenticación & Acceso Seguro:
// - Integración responsive en barra superior (topbar controls)
// - Modal estilo Apple (White Modern Glassmorphism)
// - Sesión reactiva, sincronizada entre pestañas y con feedback instantáneo.

import { getSession, login, clearSession } from './auth.js';
import { showToast } from './toast.js';

const ICON_LOCK = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;flex-shrink:0;"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
const ICON_USER = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;flex-shrink:0;"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>`;
const ICON_OUT = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width:15px;height:15px;min-width:15px;max-width:15px;flex-shrink:0;"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>`;

function initials(name = '') {
  return name.split(/[\s._-]+/).filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join('') || '?';
}

export function setupAuthUI(state) {
  if (document.getElementById('auth-chip')) return;

  const slot = document.getElementById('auth-chip-slot') ||
               document.getElementById('topbar-controls') ||
               document.querySelector('.topbar-controls') ||
               document.getElementById('map') ||
               document.body;

  // ── Chip en Topbar ──
  const chip = document.createElement('div');
  chip.id = 'auth-chip';
  chip.className = 'auth-chip-wrapper';
  chip.innerHTML = `
    <button type="button" class="auth-chip-btn" id="auth-chip-btn" title="Acceso al sistema" aria-label="Acceso al sistema"></button>
    <div class="auth-dropdown hidden" id="auth-dropdown" role="menu">
      <div class="auth-dd-head">
        <div class="auth-avatar" id="auth-dd-avatar">?</div>
        <div class="auth-dd-meta">
          <div class="auth-dd-name" id="auth-dd-name">—</div>
          <div class="auth-dd-role" id="auth-dd-role">Sesión activa · Qoriorqo</div>
        </div>
      </div>
      <button type="button" class="auth-dd-item danger" id="auth-dd-logout">
        ${ICON_OUT}
        <span>Cerrar sesión</span>
      </button>
    </div>`;
  slot.appendChild(chip);

  // ── Modal de credenciales estilo Apple ──
  const modal = document.createElement('div');
  modal.className = 'login-modal-overlay hidden';
  modal.id = 'login-modal';
  modal.innerHTML = `
    <div class="login-card" role="dialog" aria-modal="true" aria-label="Iniciar sesión en Grupo Patrimonio Qoriorqo">
      <button type="button" class="login-close" aria-label="Cerrar ventana">✕</button>
      
      <div class="login-brand">
        <div class="login-mark">
          <svg viewBox="0 0 34 34" fill="none" xmlns="http://www.w3.org/2000/svg">
            <rect width="34" height="34" rx="10" fill="#C0392B"/>
            <path d="M17 6 L27 13 V24 Q22 28 17 30 Q12 28 7 24 V13 Z" fill="rgba(255,255,255,0.18)" stroke="rgba(255,255,255,0.4)" stroke-width="1.2"/>
            <path d="M12 18 L15.5 22 L22 15" stroke="#ffffff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <h2>Acceso Seguro</h2>
        <p>Grupo Patrimonio Qoriorqo · Portal 3D</p>
      </div>

      <form id="login-form" autocomplete="on">
        <div class="login-field-group">
          <label class="login-field" for="auth-user">
            <span class="login-field-icon">${ICON_USER}</span>
            <input type="text" id="auth-user" placeholder="Nombre de usuario" autocomplete="username" required spellcheck="false" />
          </label>

          <label class="login-field" for="auth-pass">
            <span class="login-field-icon">${ICON_LOCK}</span>
            <input type="password" id="auth-pass" placeholder="Contraseña" autocomplete="current-password" required />
            <button type="button" class="login-eye" aria-label="Mostrar u ocultar contraseña">👁</button>
          </label>
        </div>

        <div class="login-error hidden" id="auth-error" role="alert"></div>

        <button type="submit" class="login-submit" id="auth-submit">
          <span>Iniciar sesión</span>
        </button>
      </form>

      <p class="login-foot">Plataforma digital para gestión patrimonial y modelos 3D.</p>
    </div>`;
  document.body.appendChild(modal);

  const chipBtn = chip.querySelector('#auth-chip-btn');
  const dropdown = chip.querySelector('#auth-dropdown');

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function renderChip() {
    const s = getSession();
    if (s) {
      chipBtn.innerHTML = `
        <div class="auth-avatar sm">${esc(initials(s.username))}</div>
        <span class="auth-chip-name">${esc(s.username)}</span>`;
      chipBtn.classList.add('logged');
      dropdown.querySelector('#auth-dd-name').textContent = s.username;
      dropdown.querySelector('#auth-dd-role').textContent = 'Sesion activa - 8 h';
      dropdown.querySelector('#auth-dd-avatar').textContent = initials(s.username);
    } else {
      chipBtn.innerHTML = `${ICON_LOCK}<span>Ingresar</span>`;
      chipBtn.classList.remove('logged');
      dropdown.classList.add('hidden');
    }
  }

  function openModal() {
    const s = getSession();
    if (s) {
      dropdown.classList.toggle('hidden');
      return;
    }
    modal.classList.remove('hidden');
    requestAnimationFrame(() => modal.classList.add('open'));
    setTimeout(() => modal.querySelector('#auth-user')?.focus(), 80);
  }

  function closeModal() {
    modal.classList.remove('open');
    setTimeout(() => {
      modal.classList.add('hidden');
      modal.querySelector('.login-error')?.classList.add('hidden');
      const passField = modal.querySelector('#auth-pass');
      if (passField) passField.value = '';
    }, 180);
  }

  chipBtn.addEventListener('click', openModal);

  // Cerrar dropdown al hacer clic afuera
  document.addEventListener('click', (e) => {
    if (!chip.contains(e.target)) {
      dropdown.classList.add('hidden');
    }
  });

  chip.querySelector('#auth-dd-logout').addEventListener('click', () => {
    clearSession();
    window.dispatchEvent(new CustomEvent('bim-auth-changed'));
    renderChip();
    dropdown.classList.add('hidden');
    showToast('Sesión cerrada correctamente', 'default');
    state?.requestRepaint?.();
  });

  modal.querySelector('.login-close').addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeModal();
  });

  modal.querySelector('.login-eye').addEventListener('click', () => {
    const p = modal.querySelector('#auth-pass');
    p.type = p.type === 'password' ? 'text' : 'password';
  });

  modal.querySelector('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = modal.querySelector('.login-error');
    const btn = modal.querySelector('#auth-submit');
    const user = modal.querySelector('#auth-user').value.trim();
    const pass = modal.querySelector('#auth-pass').value;
    errBox.classList.add('hidden');
    btn.classList.add('loading');
    btn.disabled = true;

    try {
      await login(user, pass);
      window.dispatchEvent(new CustomEvent('bim-auth-changed'));
      renderChip();
      closeModal();
      showToast(`👋 Bienvenido, ${user}`, 'success');
      state?.requestRepaint?.();
    } catch (err) {
      const msg = /fetch|network/i.test(err.message)
        ? 'Servidor de backend en espera. Ejecuta: npm run server'
        : (err.message || 'Credenciales incorrectas');
      errBox.textContent = msg;
      errBox.classList.remove('hidden');
      errBox.classList.remove('shake');
      void errBox.offsetWidth;
      errBox.classList.add('shake');
    } finally {
      btn.disabled = false;
      btn.classList.remove('loading');
    }
  });

  // ── Actualizar visibilidad de controles que requieren sesión ────────────
  function updateAuthGatedUI() {
    const authed = !!getSession();
    // Botón de Cargar GeoJSON (topbar)
    const btnGeoJSON = document.getElementById('btn-quick-geojson');
    if (btnGeoJSON) btnGeoJSON.style.display = authed ? '' : 'none';
    // Botón de Gestionar IFC (topbar)
    const btnIfc = document.getElementById('btn-quick-ifc');
    if (btnIfc) btnIfc.style.display = authed ? 'flex' : 'none';
    // Botón 🎨 Estilo (simbología de encuestas): solo con sesión
    const btnEstilo = document.getElementById('btn-simbologia');
    if (btnEstilo) btnEstilo.style.display = authed ? 'flex' : 'none';
    if (!authed) {
      document.getElementById('simbologia-panel')?.classList.add('hidden');
      document.getElementById('simbolo-legend')?.classList.add('hidden');
    }
  }

  // Llamar al inicializar y al cambiar sesión
  updateAuthGatedUI();
  window.addEventListener('bim-auth-changed', updateAuthGatedUI);

  // Sincronizar entre pestañas del navegador
  window.addEventListener('storage', (e) => {
    if (String(e.key).startsWith('bim_auth_')) {
      renderChip();
      window.dispatchEvent(new CustomEvent('bim-auth-changed'));
    }
  });

  renderChip();
}
