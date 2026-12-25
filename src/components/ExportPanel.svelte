<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { Editor } from '../lib/editor.svelte';
  import { formatTime } from '../lib/format';
  import {
    EXPORT_PRESETS,
    EXPORT_ENCODERS,
    type ExportPreset,
    type ExportEncoder,
  } from '../../electron/exportGraph';

  let { editor }: { editor: Editor } = $props();

  let preset = $state<ExportPreset>('1080p');
  let encoder = $state<ExportEncoder>('libx264');
  let phase = $state<'idle' | 'running' | 'success' | 'error' | 'cancelled'>('idle');
  let percent = $state(0);
  let elapsedMs = $state(0);
  let outputPath = $state('');
  let errorMsg = $state('');
  let stderrTail = $state('');
  let cancelRequested = $state(false);
  let starting = $state(false);

  let currentId = '';
  let unsub: (() => void) | null = null;
  let ticker: ReturnType<typeof setInterval> | null = null;

  onDestroy(() => {
    if (unsub) unsub();
    if (ticker) clearInterval(ticker);
  });

  function stopTicker() {
    if (ticker) {
      clearInterval(ticker);
      ticker = null;
    }
  }

  async function startExport() {
    if (phase === 'running' || starting) return;
    starting = true;
    errorMsg = '';
    stderrTail = '';
    outputPath = '';
    percent = 0;
    elapsedMs = 0;
    cancelRequested = false;
    try {
      // Svelte $state proxies cannot cross Electron IPC structured clone.
      const plain = JSON.parse(JSON.stringify(editor.project));
      const validation = await window.kcut.validateExport(plain);
      if (!validation.ok) {
        phase = 'error';
        errorMsg = validation.errors.join(' ');
        return;
      }
      const target = await window.kcut.pickExportOutput({ projectName: editor.project.name });
      if (!target) return;
      const id = `exp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      currentId = id;
      phase = 'running';
      const startedAt = Date.now();
      if (unsub) unsub();
      unsub = window.kcut.onTimelineExportProgress((p) => {
        if (p.id !== currentId) return;
        percent = Math.max(0, Math.min(100, p.percent));
        elapsedMs = Math.max(p.elapsedMs, Date.now() - startedAt);
      });
      stopTicker();
      ticker = setInterval(() => {
        elapsedMs = Date.now() - startedAt;
      }, 200);
      const res = await window.kcut.startTimelineExport({
        id,
        project: plain,
        preset,
        encoder,
        outputPath: target,
      });
      if (res.ok) {
        phase = 'success';
        percent = 100;
        outputPath = res.outputPath || target;
        elapsedMs = Date.now() - startedAt;
      } else if (res.cancelled) {
        phase = 'cancelled';
        errorMsg = res.error || 'Đã hủy xuất video.';
      } else {
        phase = 'error';
        errorMsg = res.error || 'Xuất video thất bại.';
        stderrTail = res.stderrTail || '';
      }
    } catch (err) {
      phase = 'error';
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      starting = false;
      stopTicker();
      if (unsub) {
        unsub();
        unsub = null;
      }
    }
  }

  async function cancelExport() {
    if (phase !== 'running' || !currentId || cancelRequested) return;
    cancelRequested = true;
    try {
      await window.kcut.cancelTimelineExport(currentId);
    } catch {}
  }

  async function revealOutput() {
    if (!outputPath) return;
    try {
      await window.kcut.revealExport(outputPath);
    } catch {}
  }
</script>

<section class="export-panel">
  <h3>Xuất video</h3>
  <div class="field">
    <label for="export-preset">Độ phân giải</label>
    <select id="export-preset" bind:value={preset} disabled={phase === 'running'}>
      {#each Object.entries(EXPORT_PRESETS) as [value, info]}
        <option value={value}>{info.label}</option>
      {/each}
    </select>
  </div>
  <div class="field">
    <label for="export-encoder">Bộ mã hóa</label>
    <select id="export-encoder" bind:value={encoder} disabled={phase === 'running'}>
      {#each Object.entries(EXPORT_ENCODERS) as [value, label]}
        <option value={value}>{label}</option>
      {/each}
    </select>
  </div>

  {#if phase === 'running'}
    <div class="progress-wrap" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}>
      <div class="bar"><div class="fill" style="width:{percent}%"></div></div>
      <div class="progress-meta">
        <span>{Math.round(percent)}%</span>
        <span>Đã trôi qua {formatTime(elapsedMs / 1000, 1)}</span>
      </div>
    </div>
    <div class="btn-row">
      <button class="cancel-btn" onclick={cancelExport} disabled={cancelRequested}>
        {cancelRequested ? 'Đang hủy…' : 'Hủy'}
      </button>
    </div>
  {:else}
    <div class="btn-row">
      <button class="primary-btn" onclick={startExport} disabled={starting || editor.project.clips.length === 0}>
        {starting ? 'Đang kiểm tra…' : 'Xuất video'}
      </button>
    </div>
  {/if}

  {#if editor.project.clips.length === 0}
    <p class="hint">Timeline trống — hãy thêm clip trước khi xuất.</p>
  {/if}

  {#if phase === 'success'}
    <div class="success">
      <div class="success-title">Xuất thành công · {formatTime(elapsedMs / 1000, 1)}</div>
      <div class="out-path" title={outputPath}>{outputPath}</div>
      <button class="reveal-btn" onclick={revealOutput}>Mở thư mục</button>
    </div>
  {:else if phase === 'error'}
    <div class="error">
      <div class="error-title">Lỗi xuất video</div>
      <div class="error-msg">{errorMsg}</div>
      {#if stderrTail}
        <pre class="stderr">{stderrTail}</pre>
      {/if}
    </div>
  {:else if phase === 'cancelled'}
    <div class="cancelled">{errorMsg}</div>
  {/if}
</section>

<style>
  .export-panel {
    padding: 10px 12px;
    border-top: 1px solid #232a33;
    background: #0f1318;
  }
  h3 {
    margin: 0 0 8px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #7f8ea3;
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
  .btn-row {
    display: flex;
    gap: 6px;
    margin-top: 8px;
  }
  .btn-row button {
    font-size: 11px;
    flex: 1;
  }
  .primary-btn {
    background: #1d4ed8;
    border-color: #2563eb;
    font-weight: 600;
  }
  .primary-btn:hover:not(:disabled) {
    background: #2563eb;
  }
  .cancel-btn {
    background: #3b1d1d;
    border-color: #7f2a2a;
    color: #fecaca;
  }
  .progress-wrap {
    margin-top: 6px;
  }
  .bar {
    height: 8px;
    border-radius: 4px;
    background: #1b222c;
    border: 1px solid #2a3542;
    overflow: hidden;
  }
  .fill {
    height: 100%;
    background: linear-gradient(90deg, #2563eb, #38bdf8);
    transition: width 0.15s linear;
  }
  .progress-meta {
    display: flex;
    justify-content: space-between;
    margin-top: 4px;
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
  .success {
    margin-top: 9px;
    padding: 7px 8px;
    border: 1px solid #24553a;
    background: #12241a;
    border-radius: 5px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .success-title {
    font-size: 11px;
    color: #86efac;
    font-weight: 600;
  }
  .out-path {
    font-size: 10px;
    color: #b7d7c2;
    word-break: break-all;
  }
  .reveal-btn {
    align-self: flex-start;
    font-size: 10px;
    padding: 3px 8px;
  }
  .error {
    margin-top: 9px;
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
    max-height: 110px;
    overflow: auto;
    white-space: pre-wrap;
    background: #0a0d11;
    padding: 6px;
    border-radius: 4px;
  }
  .cancelled {
    margin-top: 8px;
    font-size: 10px;
    color: #fbbf24;
  }
</style>
