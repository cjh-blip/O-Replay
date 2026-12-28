// O-SIM <-> O-Replay integration bridge
// Validates postMessage origins strictly and supports URL launch parameters.

import { isSafeImageSrc } from '../ui/dom-utils.js';

function getAllowedOrigins() {
  const allow = new Set();
  if (window.location.origin && window.location.origin !== 'null') {
    allow.add(window.location.origin);
  }
  if (Array.isArray(window.__OREPLAY_ALLOWED_ORIGINS__)) {
    for (const o of window.__OREPLAY_ALLOWED_ORIGINS__) {
      if (typeof o === 'string' && o.trim()) allow.add(o.trim());
    }
  }
  const sp = new URLSearchParams(window.location.search || '');
  const param = sp.get('allowedOrigin');
  if (param) {
    for (const o of param.split(',')) {
      if (o.trim()) allow.add(o.trim());
    }
  }
  return allow;
}

function isOriginAllowed(event) {
  const origin = event?.origin || '';
  if (!origin) return false;
  if (origin === 'null') {
    return window.location.protocol === 'file:' &&
      (event.source === window.opener || event.source === window.parent);
  }
  if (/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(origin)) return true;
  return getAllowedOrigins().has(origin);
}

export function installOsimBridge(onLoadPayload) {
  window.addEventListener('message', async event => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object' || msg.type !== 'O-REPLAY_LOAD') return;
    if (!isOriginAllowed(event)) {
      if (event.source && typeof event.source.postMessage === 'function') {
        const replyOrigin = (event.origin && event.origin !== 'null') ? event.origin : '*';
        try { event.source.postMessage({ type: 'O-REPLAY_READY', ok: false, error: 'Origin not allowed' }, replyOrigin); } catch (_) {}
      }
      return;
    }
    const targetOrigin = (event.origin && event.origin !== 'null') ? event.origin : '*';
    try {
      const mapSrc = msg.mapDataUrl || msg.mapUrl;
      if (mapSrc && !isSafeImageSrc(mapSrc)) {
        throw new Error('Unsafe or unsupported mapUrl scheme');
      }
      await onLoadPayload(msg);
      if (event.source && typeof event.source.postMessage === 'function') {
        event.source.postMessage({ type: 'O-REPLAY_READY', ok: true }, targetOrigin);
      }
    } catch (err) {
      if (event.source && typeof event.source.postMessage === 'function') {
        event.source.postMessage({ type: 'O-REPLAY_READY', ok: false, error: String(err) }, targetOrigin);
      }
    }
  });
}

export function getLaunchParams() {
  const sp = new URLSearchParams(window.location.search || '');
  return {
    blank: sp.get('blank') === '1',
    lang: sp.get('lang') === 'en' ? 'en' : (sp.get('lang') === 'zh' ? 'zh' : null),
    tab: sp.get('tab') || null,
  };
}
