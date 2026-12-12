// ── Toast notification (utilidad global) ─────────────────────────────────────
let toastTimer = null;

export function showToast(msg, type = 'default') {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  // Resetear clases
  el.className = '';
  if (type === 'success') el.classList.add('success');
  else if (type === 'error') el.classList.add('error');
  el.classList.add('show');

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
  }, 3000);
}
