// Shared DOM helpers, HTML/CSS sanitization, URL safety validation & modal/toast utilities.

let _lastModalPayload = null;
let _toastTimer = null;

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeColor(color, fallback = '#dc2626') {
  const s = String(color ?? '').trim();
  return /^#[0-9a-f]{3,8}$/i.test(s) ? s : fallback;
}

export function isSafeImageSrc(url) {
  if (typeof url !== 'string') return false;
  const s = url.trim();
  if (!s) return false;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(s)) return true;
  if (/^https:\/\//i.test(s)) return true;
  if (/^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//i.test(s)) return true;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s) && !s.startsWith('//')) return true;
  return false;
}

export function showToast(msg) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = String(msg ?? '');
  el.classList.remove('hidden');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.add('hidden'), 2400);
}

export function setStatus(id, msg) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = String(msg ?? '');
  el.classList.remove('hidden');
}

export function triggerDownload(url, filename, revokeAfterMs = 0) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    if (revokeAfterMs > 0) {
      try { URL.revokeObjectURL(url); } catch (_) {}
    }
  }, Math.max(200, revokeAfterMs));
}

export function getLastModalPayload() {
  return _lastModalPayload;
}

export function openModal(opts) {
  _lastModalPayload = opts;
  document.getElementById('modalTitle').textContent = opts.title || 'Done';
  document.getElementById('modalHint').textContent = opts.hint || '';
  const img = document.getElementById('modalImg');
  const vid = document.getElementById('modalVideo');
  const shareBtn = document.getElementById('btnModalShare');
  try { vid.pause(); } catch (_) {}
  img.classList.add('hidden');
  vid.classList.add('hidden');
  if (opts.kind === 'png') {
    img.src = opts.dataUrl;
    img.classList.remove('hidden');
  } else if (opts.kind === 'video') {
    vid.src = opts.url;
    vid.classList.remove('hidden');
    try { vid.load(); } catch (_) {}
  }
  shareBtn.classList.toggle('hidden', !(opts.file && navigator.canShare && navigator.canShare({ files: [opts.file] })));
  document.getElementById('exportModal').classList.remove('hidden');
}

export function closeModal() {
  const vid = document.getElementById('modalVideo');
  try { vid.pause(); } catch (_) {}
  document.getElementById('exportModal').classList.add('hidden');
}
