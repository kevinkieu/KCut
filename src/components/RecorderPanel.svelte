<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { Editor } from '../lib/editor.svelte';
  import { formatTime } from '../lib/format';
  import type {
    AudioSourceInfo,
    CaptureRect,
    RecorderOptions,
    RecorderProgress,
    RecorderResult,
    RecorderSettings,
    WebcamInfo,
    WindowInfo,
  } from '../global';

  let { editor }: { editor: Editor } = $props();

  let fps = $state<30 | 60>(60);
  let bitrate = $state<8 | 12 | 20>(12);
  let desktopAudio = $state(true);
  let micAudio = $state(true);
  let desktopSource = $state("");
  let micSource = $state("");

  let captureMode = $state<'full' | 'region' | 'window'>('full');
  let prevMode = $state<'full' | 'region' | 'window'>('full');
  let region = $state<CaptureRect | null>(null);
  let winId = $state("");
  let winTitle = $state("");
  let winRect = $state<CaptureRect | null>(null);
  let sources = $state<{ desktop: AudioSourceInfo[]; mic: AudioSourceInfo[] }>({ desktop: [], mic: [] });
  let windows = $state<WindowInfo[]>([]);
  let winSource = $state("");
  let picking = $state(false);
  let webcams = $state<WebcamInfo[]>([]);
  let webcamEnabled = $state(false);
  let webcamDevice = $state("");
  let pipCorner = $state<'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'>('bottom-right');
  let pipScalePct = $state(28);
  let pipRadius = $state(24);
  let pipBorderWidth = $state(3);
  let pipBorderColor = $state('#ffffff');

  let recording = $state(false);
  let starting = $state(false);
  let stopping = $state(false);
  let elapsed = $state(0);
  let sizeBytes = $state(0);
  let dropped = $state<number | null>(null);
  let encoder = $state<'h264_vaapi' | 'libx264' | ''>('');
  let warnings = $state<string[]>([]);
  let last = $state<RecorderResult | null>(null);
  let errorMsg = $state('');
  let stderrTail = $state('');
  let importing = $state(false);

  let unsubProgress: (() => void) | null = null;
  let unsubState: (() => void) | null = null;

  function applyProgress(p: RecorderProgress) {
    recording = p.recording;
    elapsed = p.elapsed;
    sizeBytes = p.sizeBytes;
    dropped = p.droppedFrames;
    encoder = p.encoder;
    warnings = p.warnings || [];
  }

  onMount(async () => {
    unsubProgress = window.kcut.onRecordProgress((p) => applyProgress(p));
    unsubState = window.kcut.onRecordState((s) => {
      if (s.recording) {
        recording = true;
        if (s.status) applyProgress(s.status);
      } else if (!stopping) {
        recording = false;
      }
    });
    try {
      const st = await window.kcut.recordStatus();
      if (st.status) applyProgress(st.status);
      recording = st.recording;
    } catch {}
    await loadSettings();
    void loadSources();
    void loadWebcams();
    if (captureMode === 'window') void loadWindows();
  });

  function evenDimLocal(v: number): number {
    const n = Math.max(2, Math.floor(v));
    return n % 2 === 0 ? n : n - 1;
  }

  async function loadSettings() {
    try {
      const s: RecorderSettings = await window.kcut.recordGetSettings();
      fps = s.fps === 30 ? 30 : 60;
      bitrate = s.bitrateMbps === 8 || s.bitrateMbps === 20 ? s.bitrateMbps : 12;
      desktopAudio = s.desktopAudio !== false;
      micAudio = s.micAudio !== false;
      desktopSource = s.desktopSource || "";
      micSource = s.micSource || "";
      captureMode = s.capture?.mode || 'full';
      prevMode = captureMode;
      region = s.capture?.region ? { ...s.capture.region } : null;
      winId = s.capture?.windowId || "";
      winTitle = s.capture?.windowTitle || "";
      winRect = s.capture?.windowRect ? { ...s.capture.windowRect } : null;
      webcamEnabled = s.webcamEnabled === true;
      webcamDevice = s.webcamDevice || "";
      pipCorner = s.pipCorner || 'bottom-right';
      pipScalePct = Math.round((Number.isFinite(s.pipScale) ? s.pipScale : 0.28) * 100);
      pipRadius = Number.isFinite(s.pipRadius) ? s.pipRadius : 24;
      pipBorderWidth = Number.isFinite(s.pipBorderWidth) ? s.pipBorderWidth : 3;
      pipBorderColor = s.pipBorderColor || '#ffffff';
    } catch {}
  }

  async function loadWebcams() {
    try {
      webcams = (await window.kcut.recordListWebcams()) || [];
    } catch {
      webcams = [];
    }
  }

  async function saveWebcam() {
    await savePatch({
      webcamEnabled,
      webcamDevice: webcamDevice || null,
      pipCorner,
      pipScale: Math.max(0.1, Math.min(0.6, pipScalePct / 100)),
      pipRadius,
      pipBorderWidth,
      pipBorderColor,
    });
  }

  async function loadSources() {
    try {
      sources = await window.kcut.recordListSources();
    } catch {
      sources = { desktop: [], mic: [] };
    }
  }

  async function loadWindows() {
    try {
      const r = await window.kcut.recordListWindows();
      windows = r.windows || [];
      winSource = r.source || 'none';
    } catch {
      windows = [];
      winSource = 'none';
    }
  }

  async function savePatch(patch: Partial<RecorderSettings>) {
    try {
      await window.kcut.recordSetSettings(patch);
    } catch {}
  }

  async function persistCapture() {
    await savePatch({
      capture: {
        mode: captureMode,
        region,
        windowId: winId || null,
        windowTitle: winTitle || null,
        windowRect: winRect,
      },
    });
  }

  async function saveBasic() {
    await savePatch({ fps, bitrateMbps: bitrate, desktopAudio, micAudio });
  }

  async function saveAudioDevices() {
    await savePatch({ desktopSource: desktopSource || null, micSource: micSource || null });
  }

  async function chooseRegion(fromMode = false) {
    if (recording || picking) return;
    const prev = prevMode;
    picking = true;
    try {
      const rect = await window.kcut.recordPickRegion();
      if (rect) {
        region = {
          x: Math.max(0, Math.floor(rect.x)),
          y: Math.max(0, Math.floor(rect.y)),
          width: evenDimLocal(rect.width),
          height: evenDimLocal(rect.height),
        };
        captureMode = 'region';
        prevMode = 'region';
        await persistCapture();
      } else if (fromMode) {
        captureMode = prev;
      }
    } catch {
      if (fromMode) captureMode = prev;
    } finally {
      picking = false;
    }
  }

  async function onModeChange() {
    if (recording) {
      captureMode = prevMode;
      return;
    }
    const chosen = captureMode;
    if (chosen === 'region') {
      await chooseRegion(true);
      return;
    }
    if (chosen === 'window') {
      await loadWindows();
      if (windows.length) {
        const match = windows.find((w) => w.id === winId);
        if (!match) selectWindow(windows[0].id);
        else {
          winTitle = match.title;
          winRect = { x: match.x, y: match.y, width: match.width, height: match.height };
        }
        prevMode = 'window';
        await persistCapture();
      } else {
        captureMode = prevMode;
        windows = [];
      }
      return;
    }
    prevMode = 'full';
    await persistCapture();
  }

  function selectWindow(id: string) {
    winId = id;
    const w = windows.find((x) => x.id === id);
    if (w) {
      winTitle = w.title;
      winRect = { x: w.x, y: w.y, width: w.width, height: w.height };
    }
    prevMode = 'window';
    void persistCapture();
  }

  function onWindowPick() {
    selectWindow(winId);
  }

  function captureSummary(): string {
    if (captureMode === 'region' && region) {
      return `Vùng ${region.width}×${region.height} tại (${region.x}, ${region.y})`;
    }
    if (captureMode === 'window') {
      if (winTitle || winId) {
        const size = winRect ? ` · ${winRect.width}×${winRect.height}` : '';
        return `Cửa sổ: ${winTitle || winId}${size}`;
      }
      return 'Cửa sổ (chưa chọn)';
    }
    return 'Toàn màn hình';
  }

  function sourceLabel(s: AudioSourceInfo): string {
    return s.description ? `${s.description} (${s.name})` : s.name;
  }

  function missingSavedDevice(saved: string, list: AudioSourceInfo[]): boolean {
    return Boolean(saved) && !list.some((s) => s.name === saved);
  }

  onDestroy(() => {
    if (unsubProgress) unsubProgress();
    if (unsubState) unsubState();
  });

  function formatBytes(n: number): string {
    if (!Number.isFinite(n) || n <= 0) return '0 MB';
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function fmtClock(seconds: number): string {
    const s = Math.max(0, Math.floor(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return h > 0
      ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
      : `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  async function start() {
    if (recording || starting) return;
    starting = true;
    errorMsg = '';
    stderrTail = '';
    elapsed = 0;
    sizeBytes = 0;
    dropped = null;
    last = null;
    try {
      const opts: RecorderOptions = {
        fps,
        bitrateMbps: bitrate,
        desktopAudio,
        micAudio,
        desktopSource: desktopSource || null,
        micSource: micSource || null,
      };
      const res = await window.kcut.recordStart(opts);
      if (res.ok) {
        recording = true;
        encoder = res.encoder;
        warnings = res.warnings || [];
      } else {
        recording = false;
        errorMsg = res.error || 'Không bắt đầu được ghi màn hình.';
        stderrTail = res.stderrTail || '';
        warnings = res.warnings || [];
      }
    } catch (err) {
      recording = false;
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      starting = false;
    }
  }

  async function stop() {
    if (!recording || stopping) return;
    stopping = true;
    errorMsg = '';
    stderrTail = '';
    try {
      const res = await window.kcut.recordStop();
      recording = false;
      if (res.ok) {
        last = res;
        warnings = res.warnings || [];
        encoder = res.encoder;
        const paths = [res.outputPath];
        if (res.webcamPath) paths.push(res.webcamPath);
        await editor.importMediaPaths(paths);
      } else {
        errorMsg = res.error || 'Dừng ghi thất bại.';
        stderrTail = res.stderrTail || '';
        warnings = res.warnings || [];
      }
    } catch (err) {
      recording = false;
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      stopping = false;
    }
  }

  async function putOnTimeline() {
    if (!last || importing) return;
    importing = true;
    try {
      await editor.importRecordingToTimeline(last.outputPath, {
        path: last.webcamPath || null,
        offsetMs: last.webcamOffsetMs ?? null,
        pip: last.webcamPip || null,
      });
    } finally {
      importing = false;
    }
  }
</script>

<section class="record-panel">
  <div class="head">
    <h3>Quay màn hình</h3>
    {#if recording}
      <span class="rec-live"><span class="red-dot"></span>Đang quay · {fmtClock(elapsed)}</span>
    {/if}
  </div>

  <div class="grid2">
    <div class="field">
      <label for="rec-fps">Khung hình/giây</label>
      <select id="rec-fps" bind:value={fps} onchange={saveBasic} disabled={recording}>
        <option value={30}>30 fps</option>
        <option value={60}>60 fps</option>
      </select>
    </div>
    <div class="field">
      <label for="rec-rate">Chất lượng</label>
      <select id="rec-rate" bind:value={bitrate} onchange={saveBasic} disabled={recording}>
        <option value={8}>8 Mb/giây</option>
        <option value={12}>12 Mb/giây</option>
        <option value={20}>20 Mb/giây</option>
      </select>
    </div>
  </div>

  <div class="field">
    <label for="rec-area">Vùng quay</label>
    <select id="rec-area" bind:value={captureMode} onchange={onModeChange} disabled={recording || picking}>
      <option value="full">Toàn màn hình</option>
      <option value="region">Chọn vùng…</option>
      <option value="window">Cửa sổ…</option>
    </select>
    <div class="choice-summary" id="rec-area-summary">
      {picking ? 'Đang chọn vùng trên màn hình…' : captureSummary()}
    </div>
    {#if captureMode === 'region'}
      <button type="button" class="mini-btn" id="rec-repick" onclick={() => chooseRegion(false)} disabled={recording || picking}>
        {picking ? 'Đang chọn…' : 'Chọn lại vùng'}
      </button>
    {/if}
    {#if captureMode === 'window'}
      <select id="rec-window" value={winId} onchange={(e) => { winId = (e.currentTarget as HTMLSelectElement).value; onWindowPick(); }} disabled={recording}>
        {#if !windows.length}
          <option value="">Không có cửa sổ khả dụng</option>
        {/if}
        {#each windows as w (w.id)}
          <option value={w.id}>{w.title || w.id} · {w.width}×{w.height}</option>
        {/each}
      </select>
      {#if winSource === 'none' && !windows.length}
        <div class="choice-summary">Không liệt kê được cửa sổ (thiếu xdotool/wmctrl/xwininfo).</div>
      {/if}
    {/if}
  </div>

  <div class="checks">
    <label><input type="checkbox" bind:checked={desktopAudio} onchange={saveBasic} disabled={recording} /> Tiếng game</label>
    <label><input type="checkbox" bind:checked={micAudio} onchange={saveBasic} disabled={recording} /> Micro</label>
  </div>

  <div class="field">
    <label for="rec-game-dev">Thiết bị tiếng game</label>
    <select id="rec-game-dev" bind:value={desktopSource} onchange={saveAudioDevices} disabled={recording}>
      <option value="">Mặc định hệ thống</option>
      {#if missingSavedDevice(desktopSource, sources.desktop)}
        <option value={desktopSource}>{desktopSource} (không có sẵn)</option>
      {/if}
      {#each sources.desktop as s (s.name)}
        <option value={s.name}>{sourceLabel(s)}</option>
      {/each}
    </select>
  </div>
  <div class="webcam-box">
    <div class="checks">
      <label><input type="checkbox" bind:checked={webcamEnabled} onchange={saveWebcam} disabled={recording} /> Quay webcam (ô mặt)</label>
    </div>
    {#if !webcams.length}
      <div class="choice-summary">Không thấy webcam</div>
    {:else}
      <div class="field">
        <label for="rec-webcam-dev">Thiết bị webcam</label>
        <select id="rec-webcam-dev" bind:value={webcamDevice} onchange={saveWebcam} disabled={recording}>
          <option value="">Tự động (webcam đầu tiên)</option>
          {#if webcamDevice && !webcams.some((w) => w.path === webcamDevice)}
            <option value={webcamDevice}>{webcamDevice} (không có sẵn)</option>
          {/if}
          {#each webcams as w (w.path)}
            <option value={w.path}>{w.name} · {w.path}</option>
          {/each}
        </select>
      </div>
    {/if}
    <div class="field">
      <label for="rec-pip-corner">Góc ô mặt</label>
      <select id="rec-pip-corner" bind:value={pipCorner} onchange={saveWebcam} disabled={recording}>
        <option value="bottom-right">Dưới phải</option>
        <option value="bottom-left">Dưới trái</option>
        <option value="top-right">Trên phải</option>
        <option value="top-left">Trên trái</option>
      </select>
    </div>
    <div class="field">
      <label for="rec-pip-scale">Kích thước ô mặt: {pipScalePct}%</label>
      <input id="rec-pip-scale" type="range" min="10" max="50" step="1" bind:value={pipScalePct} oninput={saveWebcam} disabled={recording} />
    </div>
    <div class="grid2">
      <div class="field">
        <label for="rec-pip-radius">Bo góc: {pipRadius} px</label>
        <input id="rec-pip-radius" type="range" min="0" max="100" step="1" bind:value={pipRadius} oninput={saveWebcam} disabled={recording} />
      </div>
      <div class="field">
        <label for="rec-pip-border">Viền: {pipBorderWidth} px</label>
        <input id="rec-pip-border" type="range" min="0" max="10" step="1" bind:value={pipBorderWidth} oninput={saveWebcam} disabled={recording} />
      </div>
    </div>
  </div>

  <div class="field">
    <label for="rec-mic-dev">Micro</label>
    <select id="rec-mic-dev" bind:value={micSource} onchange={saveAudioDevices} disabled={recording}>
      <option value="">Mặc định hệ thống</option>
      {#if missingSavedDevice(micSource, sources.mic)}
        <option value={micSource}>{micSource} (không có sẵn)</option>
      {/if}
      {#each sources.mic as s (s.name)}
        <option value={s.name}>{sourceLabel(s)}</option>
      {/each}
    </select>
  </div>

  {#if recording}
    <button class="stop-btn" onclick={stop} disabled={stopping}>
      {stopping ? 'Đang dừng…' : 'Dừng quay'}
    </button>
    <div class="live-meta">
      <span>{formatBytes(sizeBytes)}</span>
      {#if encoder}<span>· {encoder === 'h264_vaapi' ? 'VAAPI (GPU)' : 'libx264 (CPU)'}</span>{/if}
      {#if dropped !== null}<span>· rớt khung: {dropped}</span>{/if}
    </div>
  {:else}
    <button class="start-btn" onclick={start} disabled={starting || stopping}>
      {starting ? 'Đang khởi động…' : '● Bắt đầu quay'}
    </button>
  {/if}

  <p class="hint">Phím tắt: Ctrl+Shift+R · Lưu tệp vào ~/Videos/KCut</p>

  {#if warnings.length}
    <div class="warn">
      {#each warnings as w (w)}
        <div>{w}</div>
      {/each}
    </div>
  {/if}

  {#if errorMsg}
    <div class="error">
      <div class="error-title">Lỗi ghi màn hình</div>
      <div class="error-msg">{errorMsg}</div>
      {#if stderrTail}
        <pre class="stderr">{stderrTail}</pre>
      {/if}
    </div>
  {/if}

  {#if last}
    <div class="result">
      <div class="result-title">Đã quay xong · {formatTime(last.duration, 1)} · {formatBytes(last.sizeBytes)}</div>
      <div class="out-path" title={last.outputPath}>{last.outputPath}</div>
      {#if last.webcamPath}
        <div class="out-path" title={last.webcamPath}>Webcam: {last.webcamPath}{#if last.webcamOffsetMs !== null && last.webcamOffsetMs !== undefined} · lệch {last.webcamOffsetMs} ms{/if}</div>
      {/if}
      {#if last.warnings.length}
        {#each last.warnings as w (w)}
          <div class="warn-line">{w}</div>
        {/each}
      {/if}
      <button class="put-btn" onclick={putOnTimeline} disabled={importing}>
        {importing ? 'Đang thêm…' : 'Đưa vào timeline'}
      </button>
    </div>
  {/if}
</section>

<style>
  .record-panel {
    padding: 10px 12px;
    border-top: 1px solid #232a33;
    background: #0f1318;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 8px;
  }
  h3 {
    margin: 0;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #7f8ea3;
  }
  .rec-live {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    font-weight: 600;
    color: #fca5a5;
    font-variant-numeric: tabular-nums;
  }
  .red-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #ef4444;
    box-shadow: 0 0 6px #ef4444;
    animation: pulse 1s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.35; }
  }
  .grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 3px;
    margin-bottom: 7px;
    font-size: 10px;
    color: #8b99ad;
  }
  select {
    background: #0b0f14;
    border: 1px solid #2a3542;
    color: #e6edf6;
    border-radius: 4px;
    padding: 5px 6px;
    font-size: 11px;
    font-family: inherit;
  }
  select:focus {
    outline: none;
    border-color: #3b82f6;
  }
  .webcam-box {
    padding: 7px 8px;
    border: 1px solid #232a33;
    border-radius: 5px;
    margin-bottom: 8px;
  }
  .webcam-box input[type='range'] {
    accent-color: #3b82f6;
    width: 100%;
  }
  .checks {
    display: flex;
    gap: 12px;
    font-size: 11px;
    color: #9fb2c8;
    margin-bottom: 8px;
  }
  .choice-summary {
    font-size: 10px;
    color: #9fb2c8;
    margin-top: 2px;
    line-height: 1.3;
    word-break: break-word;
  }
  .mini-btn {
    margin-top: 4px;
    align-self: flex-start;
    font-size: 10px;
    padding: 3px 8px;
    background: #17212d;
    border-color: #2a3542;
    color: #cfe0f5;
  }
  .mini-btn:hover:not(:disabled) {
    background: #1f2d3c;
  }
  .checks label {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    cursor: pointer;
  }
  .start-btn, .stop-btn {
    width: 100%;
    font-size: 12px;
    padding: 8px 10px;
    font-weight: 600;
  }
  .start-btn {
    background: #7f1d1d;
    border-color: #b91c1c;
    color: #fee2e2;
  }
  .start-btn:hover:not(:disabled) {
    background: #991b1b;
  }
  .stop-btn {
    background: #374151;
    border-color: #4b5563;
  }
  .live-meta {
    display: flex;
    gap: 6px;
    margin-top: 5px;
    font-size: 10px;
    color: #9fb2c8;
    font-variant-numeric: tabular-nums;
  }
  .hint {
    margin: 8px 0 0;
    font-size: 10px;
    color: #64748b;
    line-height: 1.4;
  }
  .warn {
    margin-top: 7px;
    padding: 5px 7px;
    border: 1px solid #6b5a2a;
    background: #241f12;
    border-radius: 4px;
    font-size: 10px;
    color: #fde68a;
    line-height: 1.4;
  }
  .warn-line {
    font-size: 10px;
    color: #fde68a;
    line-height: 1.4;
  }
  .error {
    margin-top: 8px;
    padding: 7px 8px;
    border: 1px solid #6b2a2a;
    background: #241414;
    border-radius: 5px;
  }
  .error-title {
    font-size: 11px;
    color: #fca5a5;
    font-weight: 600;
    margin-bottom: 3px;
  }
  .error-msg {
    font-size: 10px;
    color: #fecaca;
    line-height: 1.4;
    word-break: break-word;
  }
  .stderr {
    margin: 6px 0 0;
    font-size: 9px;
    color: #f88;
    max-height: 100px;
    overflow: auto;
    white-space: pre-wrap;
    background: #0a0d11;
    padding: 6px;
    border-radius: 4px;
  }
  .result {
    margin-top: 8px;
    padding: 7px 8px;
    border: 1px solid #24553a;
    background: #12241a;
    border-radius: 5px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .result-title {
    font-size: 11px;
    color: #86efac;
    font-weight: 600;
  }
  .out-path {
    font-size: 10px;
    color: #b7d7c2;
    word-break: break-all;
  }
  .put-btn {
    align-self: flex-start;
    font-size: 10px;
    padding: 4px 9px;
    background: #1d4ed8;
    border-color: #2563eb;
    font-weight: 600;
  }
  .put-btn:hover:not(:disabled) {
    background: #2563eb;
  }
</style>
