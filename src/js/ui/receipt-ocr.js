// Client-side thermal split-receipt OCR helpers:
//  1. Canvas contrast/binarization preprocessing for faded thermal receipts
//  2. Free zero-key local OCR via dynamically loaded Tesseract.js (CDN)
//  3. Optional high-accuracy Gemini Vision OCR with user-supplied API key (sent via header)

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Failed to decode receipt image')); };
    img.src = url;
  });
}

export async function preprocessReceiptImage(file) {
  const img = await loadImageFromFile(file);
  const maxDim = 1800;
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(img, 0, 0, w, h);

  // Raw JPEG for Gemini Vision OCR
  const rawDataUrl = c.toDataURL('image/jpeg', 0.88);
  const rawBase64 = rawDataUrl.split(',')[1] || '';

  // Grayscale + contrast stretch + gentle threshold for thermal-paper Tesseract OCR
  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;
  let sumL = 0;
  const lum = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const g = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    lum[p] = g;
    sumL += g;
  }
  const mean = sumL / Math.max(1, lum.length);
  const thresh = Math.max(95, Math.min(200, mean * 0.88));
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const v = lum[p];
    const out = v < thresh ? Math.max(0, Math.round((v / thresh) * 90)) : Math.min(255, Math.round(215 + ((v - thresh) / Math.max(1, 255 - thresh)) * 40));
    d[i] = out; d[i + 1] = out; d[i + 2] = out;
  }
  ctx.putImageData(imgData, 0, 0);
  const processedDataUrl = c.toDataURL('image/png');

  return { rawBase64, mimeType: 'image/jpeg', processedDataUrl, width: w, height: h };
}

function loadTesseractScript() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
    s.crossOrigin = 'anonymous';
    s.onload = () => window.Tesseract ? resolve(window.Tesseract) : reject(new Error('Tesseract loaded but missing global'));
    s.onerror = () => reject(new Error('Failed to load Tesseract.js CDN (offline or blocked)'));
    document.head.appendChild(s);
  });
}

export async function runLocalTesseractOcr(processedDataUrl, onProgress) {
  const Tesseract = await loadTesseractScript();
  const res = await Tesseract.recognize(processedDataUrl, 'eng', {
    logger: m => {
      if (onProgress && m?.status) {
        const pct = typeof m.progress === 'number' ? Math.round(m.progress * 100) : null;
        onProgress(pct !== null ? `${m.status} ${pct}%` : m.status);
      }
    },
  });
  return res?.data?.text || '';
}

const RECEIPT_OCR_PROMPT = [
  'You are reading a thermal orienteering split receipt (SI / HuaRui / LeJia / Dongfangdaoer / EMIT).',
  'Output ONLY clean plain text lines with NO markdown, NO code fences, NO extra commentary:',
  '1) If a Start wall-clock time is printed (e.g. Start 09:30:00), output first line: START HH:MM:SS',
  '2) Then one line per control in exact order:',
  '   S 00:00',
  '   1 (code) MM:SS   (or H:MM:SS if >= 1 hour; include BOTH cumulative and leg time if both are printed: e.g. 1 (31) 03:12 03:12)',
  '   F HH:MM:SS',
  'Be extremely accurate with every digit. Do not invent missing controls.',
].join('\n');

export const VISION_PROVIDERS = {
  zhipu:       { protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-flash', label: '智谱 GLM-4V (免费额度)' },
  qwen:        { protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-vl-max', label: '通义千问 Qwen-VL' },
  siliconflow: { protocol: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-72B-Instruct', label: '硅基流动 SiliconFlow' },
  openai:      { protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', label: 'OpenAI / 兼容中转' },
  openrouter:  { protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'google/gemini-2.5-flash', label: 'OpenRouter' },
  gemini:      { protocol: 'gemini', baseUrl: '', model: 'gemini-2.5-flash', label: 'Google Gemini 原生' },
  ollama:      { protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5vl', label: '本地 Ollama / LM Studio' },
  custom:      { protocol: 'openai', baseUrl: '', model: '', label: '自定义 OpenAI 兼容' },
};

export async function runGeminiVisionOcr(rawBase64, mimeType, apiKey, model = 'gemini-2.5-flash') {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Gemini API key is required');
  const mdl = String(model || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mdl)}:generateContent`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': key,
    },
    body: JSON.stringify({
      contents: [{
        parts: [
          { text: RECEIPT_OCR_PROMPT },
          { inline_data: { mime_type: mimeType || 'image/jpeg', data: rawBase64 } },
        ],
      }],
    }),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Gemini API HTTP ${resp.status}: ${errText.slice(0, 140)}`);
  }
  const data = await resp.json();
  const txt = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n').trim();
  if (!txt) throw new Error('Gemini returned empty OCR text');
  return txt;
}

export async function runOpenAiVisionOcr(rawBase64, mimeType, { baseUrl, apiKey, model } = {}) {
  let url = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!url) throw new Error('Base URL is required for OpenAI-compatible Vision OCR');
  if (!/\/chat\/completions$/i.test(url)) url += '/chat/completions';
  const mdl = String(model || '').trim();
  if (!mdl) throw new Error('Model name is required');
  const key = String(apiKey || '').trim();
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;

  let resp;
  try {
    resp = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: mdl,
        temperature: 0,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: RECEIPT_OCR_PROMPT },
            { type: 'image_url', image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${rawBase64}` } },
          ],
        }],
      }),
    });
  } catch (err) {
    throw new Error(`Network / CORS error calling ${url}. Switch to a CORS-friendly provider (e.g. Zhipu / OpenRouter / Gemini / local Ollama) or paste mobile OCR text. (${err.message || err})`);
  }
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Vision API HTTP ${resp.status}: ${errText.slice(0, 140)}`);
  }
  const data = await resp.json();
  const content = data?.choices?.[0]?.message?.content;
  const txt = Array.isArray(content)
    ? content.map(p => (typeof p === 'string' ? p : (p?.text || ''))).join('\n').trim()
    : String(content || '').trim();
  if (!txt) throw new Error('Vision API returned empty OCR text');
  return txt;
}

export async function runAiVisionOcr(rawBase64, mimeType, cfg = {}) {
  if (cfg.protocol === 'gemini') {
    return runGeminiVisionOcr(rawBase64, mimeType, cfg.apiKey, cfg.model || 'gemini-2.5-flash');
  }
  return runOpenAiVisionOcr(rawBase64, mimeType, cfg);
}
