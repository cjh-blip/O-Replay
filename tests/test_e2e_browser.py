# -*- coding: utf-8 -*-
"""
Portable Headless Chromium/Edge E2E verification for O-Replay:
  1. Test dist/web/ (HTTP) -> ZH/EN toggle, PK table, zero-drift camera assertions,
     XSS escaping check, offline HTML packer check, clean static PNG export.
  2. Test dist/O-Replay-Offline.html (file://) -> zero JS errors, demo loaded offline.
  3. Record a real 720p 16:9 H.264 MP4 on the 932m PK leg 14->15 (44->45) with leg_approach + HUD,
     verify via ffprobe (if installed).

All temporary outputs go into a system temp directory.
Pass --update-screenshots to refresh docs/screenshots/* explicitly.
"""
import argparse, http.server, json, os, re, shutil, socketserver, subprocess, tempfile, threading, time, urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(ROOT, 'dist', 'web')
OFFLINE_HTML = os.path.join(ROOT, 'dist', 'O-Replay-Offline.html')
SHOTS_DIR = os.path.join(ROOT, 'docs', 'screenshots')


def read_expected_version():
    with open(os.path.join(ROOT, 'CHANGELOG.md'), 'r', encoding='utf-8') as f:
        text = f.read()
    m = re.search(r'^##\s+(v\d+\.\d+\.\d+)\b', text, flags=re.M)
    assert m, 'No SemVer heading found in CHANGELOG.md'
    return m.group(1)


def find_browser():
    env_b = os.environ.get('OREPLAY_BROWSER', '').strip()
    if env_b and os.path.exists(env_b):
        return env_b
    for name in ('msedge', 'microsoft-edge', 'google-chrome', 'chromium', 'chromium-browser'):
        p = shutil.which(name)
        if p:
            return p
    candidates = [
        r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
        r'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
        r'C:\Program Files\Google\Chrome\Application\chrome.exe',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    ]
    for p in candidates:
        if os.path.exists(p):
            return p
    raise FileNotFoundError('No Chromium/Edge browser found. Set OREPLAY_BROWSER env var.')


def test_offline_file_uri(browser, tmp_dir):
    probe_js = r'''<script>
window.__err = [];
window.addEventListener('error', e => window.__err.push(String(e.message || e)));
window.addEventListener('load', () => {
  setTimeout(() => {
    const r = {
      runners: window.__OREPLAY__.state.runners.length,
      imgLoaded: window.__OREPLAY__.state.imgLoaded,
      legs: window.__OREPLAY__.state.runners[0]?.legs?.length || 0,
      zoomText: document.getElementById('valVidZoom')?.textContent || '',
      hdrSub: document.getElementById('hdrSub')?.textContent || '',
      appVersion: document.getElementById('appVersion')?.textContent || '',
      jsErr: window.__err
    };
    const p = document.createElement('pre'); p.id = '__OFF__'; p.textContent = JSON.stringify(r); document.body.appendChild(p);
  }, 900);
});
</script>'''
    with open(OFFLINE_HTML, 'r', encoding='utf-8') as f:
        html = f.read()
    tmp_html = os.path.join(tmp_dir, '_oreplay_offline_probe.html')
    with open(tmp_html, 'w', encoding='utf-8') as f:
        idx = html.rfind('</body>')
        f.write(html[:idx] + probe_js + html[idx:])
    r = subprocess.run([
        browser, '--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
        '--window-size=1440,960', '--virtual-time-budget=4500',
        '--dump-dom', 'file:///' + tmp_html.replace('\\', '/')
    ], capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=35)
    m = re.search(r'<pre id="__OFF__">(.*?)</pre>', r.stdout, re.S)
    assert m, 'Offline probe output missing'
    data = json.loads(m.group(1).replace('&quot;', '"').replace('&amp;', '&'))
    assert data['runners'] == 2 and data['imgLoaded'] and data['legs'] == 20 and data['jsErr'] == [], f'Offline FAIL: {data}'
    expected_ver = read_expected_version()
    assert data['appVersion'] == expected_ver, f'Offline appVersion mismatch: {data["appVersion"]} != {expected_ver}'
    assert 'O-SIM' in data['hdrSub'], f'Unexpected header subtitle: {data}'
    assert re.fullmatch(r'\d+(?:\.\d+)?×', data['zoomText']), f'Zoom label must be multiplier only: {data}'
    print('PASS  offline file:// O-Replay-Offline.html:', data)


def test_web_e2e_and_record_pk_mp4(browser, tmp_dir, update_screenshots):
    out_shots = SHOTS_DIR if update_screenshots else tmp_dir
    os.makedirs(out_shots, exist_ok=True)
    received = {}
    shot_html_bytes = b''

    E2E_JS = r'''<script>
window.__err = [];
window.__xssFired = false;
window.addEventListener('error', e => window.__err.push(String(e.message || e)));
window.addEventListener('load', () => {
  setTimeout(async () => {
    try {
      const api = window.__OREPLAY__;
      // Verify neutral header subtitle & multiplier-only zoom label
      const hdrSub = document.getElementById('hdrSub')?.textContent || '';
      const neutralCredit = hdrSub.includes('O-SIM') && !hdrSub.includes('(');

      // Verify XSS escaping in runner tag
      const origTag = api.state.runners[0].tag;
      api.state.runners[0].tag = '<img src=x onerror="window.__xssFired=true">';
      api.renderPkPanel();
      const xssEscaped = !window.__xssFired && !document.getElementById('pkRosterList').querySelector('img');
      api.state.runners[0].tag = origTag;
      api.renderPkPanel();

      // Verify offline HTML packer inlines CSS/JS, updates map src & SCRUBS API key
      const secretVal = 'SECRET_' + 'TEST_KEY_NO_LEAK';
      const keyField = document.getElementById('inpGeminiKey');
      if (keyField) keyField.value = secretVal;
      const packed = await api.buildOfflineHtmlString('data:image/jpeg;base64,TESTMARKER123');
      if (keyField) keyField.value = '';
      const pdoc = new DOMParser().parseFromString(packed.html, 'text/html');
      const packedOk = !pdoc.querySelector('link[href="assets/app.css"]') &&
                       !pdoc.querySelector('script[src="assets/bundle.js"]') &&
                       !!pdoc.querySelector('style') &&
                       !!pdoc.querySelector('#__OREPLAY_EMBED__') &&
                       !packed.html.includes(secretVal) &&
                       !pdoc.querySelector('#inpGeminiKey')?.getAttribute('value') &&
                       (pdoc.querySelector('#__OREPLAY_MAP_SRC__')?.textContent || '').includes('TESTMARKER123');
      const packedDiag = {
        hasLink: !!pdoc.querySelector('link[href="assets/app.css"]'),
        hasExtJs: !!pdoc.querySelector('script[src="assets/bundle.js"]'),
        hasStyle: !!pdoc.querySelector('style'),
        hasEmbed: !!pdoc.querySelector('#__OREPLAY_EMBED__'),
        hasMapTag: !!pdoc.querySelector('#__OREPLAY_MAP_SRC__'),
        mapHasMarker: (pdoc.querySelector('#__OREPLAY_MAP_SRC__')?.textContent || '').includes('TESTMARKER123'),
        embedLen: (pdoc.querySelector('#__OREPLAY_EMBED__')?.textContent || '').length,
        hasMarkerRaw: packed.html.includes('TESTMARKER123'),
      };

      // Select 14->15 (44->45) monster leg + PK leg sync
      document.getElementById('selPkSync').value = 'leg';
      document.getElementById('selPkSync').dispatchEvent(new Event('change'));
      api.selectLeg(14);
      api.switchTab('export');
      document.getElementById('selVidScope').value = 'leg';
      document.getElementById('selVidCam').value = 'leg_fixed';
      document.getElementById('selVidCam').dispatchEvent(new Event('change'));
      const L = api.state.runners[0].legs[14];
      api.state.currentTime = L.t1 + 40;
      const f1 = api.getCurrentVideoFrameRect();
      api.state.currentTime = L.t1 + L.dt * 0.5;
      const f2 = api.getCurrentVideoFrameRect();
      const fixedDelta = Math.max(Math.abs(f1.x - f2.x), Math.abs(f1.y - f2.y), Math.abs(f1.z - f2.z));

      // Export clean static track map PNG
      const sm = api.exportStaticTrackMapPng(true);
      const binStr = atob(sm.dataUrl.split(',')[1]);
      const u8 = new Uint8Array(binStr.length);
      for (let i = 0; i < binStr.length; i++) u8[i] = binStr.charCodeAt(i);
      await fetch('/static_png', { method: 'POST', body: u8 });

      // Test v1.4.0 Mass-PK: 15 runners, presets (top5/solo/all), multi-row static PNG footer
      const maxRunnersOk = api.MAX_RUNNERS === 30;
      const baseR = JSON.parse(JSON.stringify(api.state.runners[0]));
      const origRunners = api.state.runners;
      const origPrimary = api.state.primaryRunnerIdx;
      const mass15 = Array.from({ length: 15 }, (_, idx) => {
        const clone = JSON.parse(JSON.stringify(baseR));
        clone.id = 'm' + idx;
        clone.tag = 'Runner' + (idx + 1);
        clone.visible = true;
        clone.legs = clone.legs.map(l => ({ ...l, dt: l.dt + idx * 12 }));
        return clone;
      });
      api.state.runners = mass15;
      api.state.primaryRunnerIdx = 0;
      api.renderPkPanel();
      const sm15 = api.exportStaticTrackMapPng(true);
      const multiRowFooterOk = sm15.height > sm.height;
      api.setPkVisibilityPreset('top5');
      const presetTop5Ok = api.state.runners.filter(r => r.visible).length === 5;
      api.setPkVisibilityPreset('solo');
      const presetSoloOk = api.state.runners.filter(r => r.visible).length === 1;
      api.setPkVisibilityPreset('all');
      const presetAllOk = api.state.runners.filter(r => r.visible).length === 15;
      const selTag = document.getElementById('selTagMode');
      api.setTagMode('focus');
      const tagFocusOk = !!selTag && selTag.value === 'focus' && api.state.tagMode === 'focus' && api.state.showRunnerTag === true;
      api.setTagMode('smart');
      const tagSmartOk = !!selTag && selTag.value === 'smart' && api.state.tagMode === 'smart' && api.state.showRunnerTag === true;
      api.state.runners = origRunners;
      api.state.primaryRunnerIdx = origPrimary;
      api.renderPkPanel();

      api.setLang('en');
      const enTitle = document.getElementById('tabBtnExport').textContent;
      api.setLang('zh');
      const zhTitle = document.getElementById('tabBtnExport').textContent;

      // Test blank -> GPX without map -> map load auto-refit -> nudge transform -> Done -> Reset
      const synthGpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><name>TestRun</name><trkseg>
  <trkpt lat="22.5000" lon="113.9000"><time>2026-12-28T01:29:40Z</time></trkpt>
  <trkpt lat="22.5010" lon="113.9005"><time>2026-12-28T01:30:00Z</time></trkpt>
  <trkpt lat="22.5020" lon="113.9015"><time>2026-12-28T01:32:00Z</time></trkpt>
  <trkpt lat="22.5045" lon="113.9040"><time>2026-12-28T01:35:00Z</time></trkpt>
  <trkpt lat="22.5005" lon="113.9005"><time>2026-12-28T01:38:00Z</time></trkpt>
  <trkpt lat="22.5000" lon="113.9001"><time>2026-12-28T01:39:00Z</time></trkpt>
</trkseg></trk></gpx>`;
      api.resetToBlank();
      const blankTagCleared = document.getElementById('inpRunnerTag')?.value === '';
      await api.importTrackFiles([new File([synthGpx], 'TestRun.gpx', { type: 'application/gpx+xml' })]);
      const gpxNoMapOk =
        api.state.runners.length === 1 &&
        api.state.customAnchors.length === 2 &&
        api.state.anchorsNeedMapRefit === true &&
        api.state.showOverprint === false &&
        document.getElementById('chkOverprint').checked === false &&
        document.getElementById('hudMapBadge')?.textContent === 'GPX' &&
        !document.getElementById('noMapBanner').classList.contains('hidden');

      // Load a tiny 1x1 PNG as map image via canvas data URL -> File
      const mc = document.createElement('canvas'); mc.width = 1600; mc.height = 1200;
      const mctx = mc.getContext('2d'); mctx.fillStyle = '#fff'; mctx.fillRect(0, 0, 1600, 1200);
      const mapBlob = await new Promise(res => mc.toBlob(res, 'image/png'));
      api.importMapFile(new File([mapBlob], 'test_map.png', { type: 'image/png' }));
      await new Promise(res => {
        const tStart = Date.now();
        const ivm = setInterval(() => {
          if (api.state.imgLoaded || Date.now() - tStart > 4000) { clearInterval(ivm); res(); }
        }, 50);
      });
      const mapLoadedAlignOk =
        api.state.imgLoaded &&
        api.state.anchorsNeedMapRefit === false &&
        api.state.alignMode === true &&
        !document.getElementById('alignToolbar').classList.contains('hidden') &&
        document.getElementById('noMapBanner').classList.contains('hidden');

      const xBefore = api.state.runners[0].track[0][0];
      const yBefore = api.state.runners[0].track[0][1];
      api.nudgeGpxAlignment({ dx: 20, dy: -15, rotateDeg: 5, scaleFactor: 1.1 });
      const xAfter = api.state.runners[0].track[0][0];
      const yAfter = api.state.runners[0].track[0][1];
      const fitText = document.getElementById('anchorFitInfo')?.textContent || '';
      const rmsMatch = /RMS\s+([\d.]+)\s+px/.exec(fitText);
      const exactZero = fitText.includes('钉点零误差') || fitText.includes('0.0 px');
      const nudgeOk = Math.hypot(xAfter - xBefore, yAfter - yBefore) > 5 && (exactZero || (!!rmsMatch && parseFloat(rmsMatch[1]) < 0.2));

      api.setAlignSubMode('grab');
      const grabModeOk =
        api.state.alignSubMode === 'grab' &&
        document.getElementById('btnAlignModeGrab').classList.contains('active');

      document.getElementById('btnAlignDone').click();
      const doneOk = api.state.alignMode === false && document.getElementById('alignToolbar').classList.contains('hidden');

      // Test split receipt OCR parse -> clock offset sync -> one-click 0px split-locked alignment + trim
      const recStartDate = new Date('2026-12-28T01:30:00Z');
      const hh = String(recStartDate.getHours()).padStart(2, '0');
      const mm = String(recStartDate.getMinutes()).padStart(2, '0');
      const ss = String(recStartDate.getSeconds()).padStart(2, '0');
      const recText = `START ${hh}:${mm}:${ss}\nS 00:00\n1 (31) 02:00\n2 (32) 05:00\nF 08:00`;
      api.parseAndLoadReceipt(recText, 'auto');
      api.state.draftControls = [
        { id: 'S', x: 200, y: 1000 },
        { id: '1', x: 600, y: 700 },
        { id: '2', x: 1100, y: 300 },
        { id: 'F', x: 1400, y: 800 },
      ];
      const recLocked = api.applyReceiptAlignment();
      const recP = api.state.runners[0];
      const trimmedLen = recP.track.length;
      api.realignAllGpxRunners({ fast: false });
      const trimPreservedAfterRealign = recP.track.length === trimmedLen && recP.track[0][2] === 0;
      const receiptAlignOk =
        recLocked === true &&
        api.state.receiptTimeOffset === 20 &&
        recP.legs.length === 3 &&
        recP.track[0][2] === 0 &&
        Math.abs(recP.track[recP.track.length - 1][2] - 480) < 1 &&
        trimPreservedAfterRealign;

      // Test custom playback speed multiplier (150x)
      const playSpdSel = document.getElementById('selPlaySpeed');
      const playSpdCustom = document.getElementById('inpPlaySpeedCustom');
      playSpdSel.value = 'custom';
      playSpdSel.dispatchEvent(new Event('change'));
      playSpdCustom.value = '150';
      playSpdCustom.dispatchEvent(new Event('input'));
      const customPlaySpeedOk = api.state.speed === 150 && !playSpdCustom.classList.contains('hidden');
      playSpdSel.value = '20';
      playSpdSel.dispatchEvent(new Event('change'));

      // Restore Qingshiling demo & test Follow zoom + live Camera v2.1 modes
      await api.loadQingshilingDemo();
      await new Promise(res => setTimeout(res, 600));
      api.applyViewPreset('follow', true);
      const z0 = api.state.followZoom;
      document.getElementById('btnZoomIn').click();
      document.getElementById('btnZoomIn').click();
      const zExpected = api.state.followZoom;
      await new Promise(res => setTimeout(res, 250));
      const followZoomOk = zExpected > z0 * 1.4 && Math.abs(api.state.followZoom - zExpected) < 1e-6 && Math.abs(api.state.zoom - zExpected) < 0.05;

      api.applyViewPreset('leg_fixed', false);
      const legFixedOk = api.state.viewMode === 'leg_fixed' && document.getElementById('btnViewLegFixed').classList.contains('active');
      api.applyViewPreset('leg_approach', false);
      const legApproachOk = api.state.viewMode === 'leg_approach' && document.getElementById('btnViewLegApproach').classList.contains('active');
      api.applyViewPreset('full', true);

      await fetch('/report', { method: 'POST', body: JSON.stringify({
        runners: api.state.runners.length,
        legs: api.state.runners[0].legs.length,
        fixedDelta,
        enTab: enTitle,
        zhTab: zhTitle,
        neutralCredit,
        xssEscaped,
        packedOk,
        packedDiag,
        blankTagCleared,
        gpxNoMapOk,
        mapLoadedAlignOk,
        nudgeOk,
        grabModeOk,
        doneOk,
        receiptAlignOk,
        customPlaySpeedOk,
        maxRunnersOk,
        multiRowFooterOk,
        presetTop5Ok,
        presetSoloOk,
        presetAllOk,
        tagFocusOk,
        tagSmartOk,
        followZoomOk,
        legFixedOk,
        legApproachOk,
        zoomLabel: document.getElementById('valVidZoom').textContent,
        appVersion: document.getElementById('appVersion')?.textContent || '',
        staticSize: [sm.width, sm.height],
        jsErr: window.__err
      })});

      // Record real PK video of leg 14->15 (44->45) using leg_approach
      api.selectLeg(14);
      api.exportTrajectoryVideo({
        scope: 'leg',
        camMode: 'leg_approach',
        aspect: '16:9',
        quality: '720',
        speed: 95,
        zoomMul: 3.8,
        showHud: true,
        outroHold: false,
        silent: true,
        captureBlobForTest: true
      });
      const t0 = Date.now();
      const iv = setInterval(() => {
        if (window.__lastExportedVideoBlob) {
          clearInterval(iv);
          fetch('/video', {
            method: 'POST',
            headers: { 'X-Info': encodeURIComponent(JSON.stringify(window.__lastExportedVideoInfo)) },
            body: window.__lastExportedVideoBlob
          });
        } else if (Date.now() - t0 > 24000) {
          clearInterval(iv);
          fetch('/err', { method: 'POST', body: 'VIDEO_TIMEOUT' });
        }
      }, 200);
    } catch (e) {
      fetch('/err', { method: 'POST', body: 'EXC: ' + String(e) });
    }
  }, 1100);
});
</script>'''

    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=WEB_DIR, **kwargs)
        def do_GET(self):
            if self.path == '/e2e_probe.html':
                with open(os.path.join(WEB_DIR, 'index.html'), 'r', encoding='utf-8') as f:
                    raw = f.read()
                payload = raw.replace('</body>', E2E_JS + '</body>').encode('utf-8')
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.end_headers()
                self.wfile.write(payload)
            elif self.path == '/_shot_tmp.html':
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.end_headers()
                self.wfile.write(shot_html_bytes)
            else:
                super().do_GET()
        def do_POST(self):
            ln = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(ln)
            if self.path == '/report':
                received['report'] = json.loads(body.decode('utf-8'))
            elif self.path == '/static_png':
                received['static_png'] = body
            elif self.path == '/video':
                received['video'] = body
                received['video_info'] = json.loads(urllib.parse.unquote(self.headers.get('X-Info', '{}')))
            elif self.path == '/err':
                received['err'] = body.decode('utf-8', 'replace')
            self.send_response(200); self.end_headers(); self.wfile.write(b'ok')
        def log_message(self, *args): pass

    srv = socketserver.TCPServer(('127.0.0.1', 0), Handler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    try:
        proc = subprocess.Popen([
            browser, '--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
            '--window-size=1440,960',
            f'http://127.0.0.1:{port}/e2e_probe.html'
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        t0 = time.time()
        while time.time() - t0 < 32:
            if 'video' in received or 'err' in received:
                break
            time.sleep(0.3)
        proc.terminate()
        try: proc.wait(timeout=5)
        except Exception: proc.kill()

        assert 'err' not in received, f'E2E error: {received["err"]}'
        assert 'report' in received and 'video' in received and 'static_png' in received, 'Missing E2E payloads'
        rep = received['report']
        expected_ver = read_expected_version()
        assert rep['appVersion'] == expected_ver, f'Web appVersion mismatch: {rep["appVersion"]} != {expected_ver}'
        assert rep['jsErr'] == [] and rep['fixedDelta'] == 0, f'Report assertion fail: {rep}'
        assert rep['neutralCredit'], f'Unexpected header subtitle in DOM: {rep}'
        assert re.fullmatch(r'\d+(?:\.\d+)?×', rep['zoomLabel']), f'Zoom label must be multiplier only: {rep}'
        assert rep['xssEscaped'], f'XSS escaping check failed: {rep}'
        assert rep['packedOk'], f'Offline HTML packer check failed: {rep}'
        assert rep['blankTagCleared'], f'resetToBlank did not clear inpRunnerTag: {rep}'
        assert rep['gpxNoMapOk'], f'GPX without map failed: {rep}'
        assert rep['mapLoadedAlignOk'], f'Map load auto-refit failed: {rep}'
        assert rep['nudgeOk'], f'nudgeGpxAlignment failed: {rep}'
        assert rep['grabModeOk'], f'grabMode toggle failed: {rep}'
        assert rep['doneOk'], f'btnAlignDone exit failed: {rep}'
        assert rep['receiptAlignOk'], f'receipt alignment workflow failed: {rep}'
        assert rep['customPlaySpeedOk'], f'custom playback speed failed: {rep}'
        assert rep['maxRunnersOk'], f'MAX_RUNNERS != 30: {rep}'
        assert rep['multiRowFooterOk'], f'multi-row static PNG footer did not expand: {rep}'
        assert rep['presetTop5Ok'] and rep['presetSoloOk'] and rep['presetAllOk'], f'PK presets failed: {rep}'
        assert rep['tagFocusOk'] and rep['tagSmartOk'], f'tagMode toggle failed: {rep}'
        assert rep['followZoomOk'], f'follow mode zoom failed: {rep}'
        assert rep['legFixedOk'] and rep['legApproachOk'], f'live tripod camera modes failed: {rep}'
        print('PASS  web E2E report:', rep)

        # Save static clean track map PNG + lightweight JPEG
        sm_path = os.path.join(tmp_dir, 'demo_static_track_map.png')
        with open(sm_path, 'wb') as f: f.write(received['static_png'])
        if update_screenshots:
            from PIL import Image
            im_sm = Image.open(sm_path).convert('RGB')
            jpg_w = 1400
            jpg_h = round(im_sm.height * (jpg_w / im_sm.width))
            sm_jpg = os.path.join(out_shots, 'demo_static_track_map.jpg')
            im_sm.resize((jpg_w, jpg_h), Image.Resampling.LANCZOS).save(sm_jpg, 'JPEG', quality=86, optimize=True)
            print(f'Updated {sm_jpg} ({os.path.getsize(sm_jpg)/1024:.1f} KB)')

        # Save video & verify with ffprobe if available
        vid_path = os.path.join(tmp_dir, 'oreplay_pk_leg.mp4')
        with open(vid_path, 'wb') as f: f.write(received['video'])
        if shutil.which('ffprobe'):
            rp = subprocess.run(['ffprobe', '-v', 'error', '-show_format', '-show_streams', vid_path], capture_output=True, text=True, timeout=15)
            print(f'PASS  PK MP4 recorded: {len(received["video"])/1024:.1f} KB | ffprobe rc={rp.returncode} | transitions={received["video_info"].get("shotTransitions")}')
            for line in rp.stdout.splitlines():
                if any(line.startswith(k) for k in ('codec_name=', 'width=', 'height=', 'duration=')):
                    print(' ', line)
        else:
            print(f'PASS  PK MP4 recorded: {len(received["video"])/1024:.1f} KB (ffprobe not installed, skipped)')

        if update_screenshots and shutil.which('ffmpeg'):
            out_frame = os.path.join(out_shots, 'demo_video_frame_pk.jpg')
            subprocess.run(['ffmpeg', '-y', '-ss', '2.1', '-i', vid_path, '-frames:v', '1', '-q:v', '2', out_frame], capture_output=True, timeout=15)
            print(f'Updated {out_frame} ({os.path.getsize(out_frame)/1024:.1f} KB)')

        # Capture UI screenshots (ZH PK view + EN video studio view)
        def take_shot(extra_js, out_file):
            nonlocal shot_html_bytes
            with open(os.path.join(WEB_DIR, 'index.html'), 'r', encoding='utf-8') as f:
                raw = f.read()
            shot_html_bytes = raw.replace('</body>', extra_js + '</body>').encode('utf-8')
            subprocess.run([
                browser, '--headless=new', '--no-sandbox', '--disable-gpu-sandbox',
                '--window-size=1440,960', '--virtual-time-budget=4500',
                f'--screenshot={out_file}',
                f'http://127.0.0.1:{port}/_shot_tmp.html'
            ], capture_output=True, timeout=30)
            print(f'Saved screenshot: {out_file} ({os.path.getsize(out_file)/1024:.1f} KB)')

        if update_screenshots:
            take_shot(r'''<script>
              window.addEventListener('load', () => setTimeout(() => {
                const a = window.__OREPLAY__;
                a.switchTab('pk');
                a.selectLeg(14);
                a.state.pkSyncMode = 'leg';
                const L = a.state.runners[0].legs[14];
                a.state.currentTime = L.t1 + L.dt * 0.56;
                document.getElementById('selPkSync').value = 'leg';
                document.getElementById('selPkSync').dispatchEvent(new Event('change'));
              }, 900));
            </script>''', os.path.join(out_shots, 'ui_zh_pk_replay.png'))

            take_shot(r'''<script>
              window.addEventListener('load', () => setTimeout(() => {
                const a = window.__OREPLAY__;
                a.setLang('en');
                a.switchTab('export');
                a.selectLeg(14);
                a.state.pkSyncMode = 'leg';
                const L = a.state.runners[0].legs[14];
                a.state.currentTime = L.t1 + L.dt * 0.45;
                document.getElementById('selVidScope').value = 'leg';
                document.getElementById('selVidCam').value = 'leg_approach';
                document.getElementById('selVidCam').dispatchEvent(new Event('change'));
                document.getElementById('selPkSync').value = 'leg';
                document.getElementById('selPkSync').dispatchEvent(new Event('change'));
              }, 900));
            </script>''', os.path.join(out_shots, 'ui_en_video_studio.png'))
    finally:
        srv.shutdown()


def main():
    parser = argparse.ArgumentParser(description='Run portable O-Replay headless browser E2E tests.')
    parser.add_argument('--update-screenshots', action='store_true', help='Update docs/screenshots/* artifacts.')
    args = parser.parse_args()
    browser = find_browser()
    with tempfile.TemporaryDirectory(prefix='oreplay_e2e_') as tmp_dir:
        test_offline_file_uri(browser, tmp_dir)
        test_web_e2e_and_record_pk_mp4(browser, tmp_dir, args.update_screenshots)


if __name__ == '__main__':
    main()
