import { BASE } from './env.js';
// ── Sesión del navegador (token emitido por /api/login) ─────────────────────
const TOKEN_KEY = 'bim_auth_token';
const EXPIRES_KEY = 'bim_auth_expires';
const USER_KEY = 'bim_auth_user';
const ROLE_KEY = 'bim_auth_role';

export function getSession() {
  const token = localStorage.getItem(TOKEN_KEY);
  const expiresAt = Number(localStorage.getItem(EXPIRES_KEY) || 0);
  const username = localStorage.getItem(USER_KEY);
  const role = localStorage.getItem(ROLE_KEY) || '';
  if (!token || !expiresAt || Date.now() > expiresAt) return null;
  return { token, expiresAt, username, role };
}

export function saveSession(data) {
  if (!data) return;
  const token = data.token;
  const expiresAt = data.expiresAt || (Date.now() + 8 * 60 * 60 * 1000);
  const username = data.username || data.user?.username || 'admin';
  const role = data.role || data.user?.role || '';
  if (token) localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(EXPIRES_KEY, String(expiresAt));
  localStorage.setItem(USER_KEY, username);
  if (role) localStorage.setItem(ROLE_KEY, role);
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(EXPIRES_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(ROLE_KEY);
}

// ¿La sesión es del administrador? (rol admin, o el usuario "admin";
// en el servidor local el usuario admin figura como editor por compatibilidad)
export function isAdmin() {
  const s = getSession();
  if (!s) return false;
  const role = String(s.role || '').toLowerCase();
  const username = String(s.username || '').toLowerCase();
  if (username === 'admin') return true;
  return role === 'admin';
}

export async function login(username, password) {
  let res;
  try {
    res = await fetch(BASE + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
  } catch (netErr) {
    throw new Error('No se pudo conectar al servidor backend. Asegúrate de que "npm run server" esté corriendo.');
  }

  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw new Error(`Error del servidor (${res.status}). Asegúrate de tener corriendo "npm run server" en el puerto 5177.`);
  }

  if (!res.ok || !data.ok) throw new Error(data.error || 'No se pudo iniciar sesión');
  saveSession(data);
  return data;
}

// Helper para llamadas autenticadas: agrega el header y limpia la sesión
// automáticamente si el servidor responde 401 (token vencido o inválido).
export async function authFetch(url, options = {}) {
  const session = getSession();
  const res = await fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      ...(session ? { Authorization: `Bearer ${session.token}` } : {})
    }
  });
  if (res.status === 401) clearSession();
  return res;
}
