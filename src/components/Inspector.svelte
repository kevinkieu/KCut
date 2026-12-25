<script lang="ts">
  import type { Editor } from '../lib/editor.svelte';
  import * as P from '../lib/project';
  import { formatDuration, kindLabel, trackRoleLabel } from '../lib/format';

  let { editor }: { editor: Editor } = $props();

  let clip = $derived(editor.selectedClip);
  let media = $derived(clip ? P.getMedia(editor.project, clip.mediaId) ?? null : null);
  let track = $derived(clip ? P.getTrack(editor.project, clip.trackId) ?? null : null);

  function num(e: Event): number | null {
    const input = e.currentTarget as HTMLInputElement;
    const v = input.valueAsNumber;
    if (!Number.isFinite(v)) return null;
    return v;
  }

  function resetInput(e: Event, value: number) {
    const input = e.currentTarget as HTMLInputElement;
    input.value = String(Number(value.toFixed(3)));
  }

  function onStart(e: Event) {
    if (!clip) return;
    const v = num(e);
    if (v === null) return resetInput(e, clip.start);
    if (!editor.setClipStart(clip.id, v)) resetInput(e, clip.start);
  }

  function onDuration(e: Event) {
    if (!clip) return;
    const v = num(e);
    if (v === null) return resetInput(e, clip.duration);
    if (!editor.setClipDuration(clip.id, v)) resetInput(e, clip.duration);
  }

  function onSourceIn(e: Event) {
    if (!clip) return;
    const v = num(e);
    if (v === null) return resetInput(e, clip.sourceIn);
    if (!editor.setClipSourceIn(clip.id, v)) resetInput(e, clip.sourceIn);
  }

  function onSourceOut(e: Event) {
    if (!clip) return;
    const v = num(e);
    if (v === null) return resetInput(e, clip.sourceOut);
    if (!editor.setClipSourceOut(clip.id, v)) resetInput(e, clip.sourceOut);
  }

  function onProp(
    e: Event,
    key: 'volume' | 'opacity' | 'scale' | 'x' | 'y',
  ) {
    if (!clip) return;
    const v = num(e);
    if (v === null) return resetInput(e, clip[key]);
    editor.updateClipProps(clip.id, { [key]: v });
  }
</script>

<section class="inspector">
  <div class="panel-head">
    <h2>Thuộc tính clip</h2>
  </div>

  {#if !clip}
    <div class="empty">
      <p>Chọn một clip trên timeline để chỉnh sửa.</p>
      <div class="project-summary">
        <div><span>Canvas</span><strong>{editor.project.canvas.width}×{editor.project.canvas.height} @ {editor.project.canvas.fps}fps</strong></div>
        <div><span>Thời lượng</span><strong>{formatDuration(editor.duration)}</strong></div>
        <div><span>Media</span><strong>{editor.project.media.length}</strong></div>
        <div><span>Clip</span><strong>{editor.project.clips.length}</strong></div>
      </div>
    </div>
  {:else}
    <div class="clip-head">
      <div class="clip-title" title={media?.name}>{media?.name ?? 'Clip'}</div>
      <div class="clip-sub">
        {#if media}<span class="badge">{kindLabel(media.kind)}</span>{/if}
        {#if track}<span class="badge track">{track.name} · {trackRoleLabel(track.id)}</span>{/if}
        {#if media}<span class="muted">nguồn {formatDuration(media.duration)}</span>{/if}
      </div>
    </div>

    <div class="group">
      <h3>Thời gian</h3>
      <div class="field-grid">
        <label>
          <span>Bắt đầu (s)</span>
          <input type="number" step="0.1" min="0" value={Number(clip.start.toFixed(3))} onchange={onStart} />
        </label>
        <label>
          <span>Thời lượng (s)</span>
          <input type="number" step="0.1" min={P.MIN_CLIP_DURATION} value={Number(clip.duration.toFixed(3))} onchange={onDuration} />
        </label>
        <label>
          <span>Nguồn vào (s)</span>
          <input type="number" step="0.1" min="0" value={Number(clip.sourceIn.toFixed(3))} onchange={onSourceIn} />
        </label>
        <label>
          <span>Nguồn ra (s)</span>
          <input type="number" step="0.1" min="0" value={Number(clip.sourceOut.toFixed(3))} onchange={onSourceOut} />
        </label>
      </div>
    </div>

    <div class="group">
      <h3>Biến đổi &amp; hiển thị</h3>
      <div class="field-grid">
        <label>
          <span>Độ trong suốt (0–1)</span>
          <input type="number" step="0.05" min="0" max="1" value={Number(clip.opacity.toFixed(3))} onchange={(e) => onProp(e, 'opacity')} />
        </label>
        <label>
          <span>Tỉ lệ (scale)</span>
          <input type="number" step="0.05" min="0.01" value={Number(clip.scale.toFixed(3))} onchange={(e) => onProp(e, 'scale')} />
        </label>
        <label>
          <span>Vị trí X (px)</span>
          <input type="number" step="1" value={Number(clip.x.toFixed(2))} onchange={(e) => onProp(e, 'x')} />
        </label>
        <label>
          <span>Vị trí Y (px)</span>
          <input type="number" step="1" value={Number(clip.y.toFixed(2))} onchange={(e) => onProp(e, 'y')} />
        </label>
      </div>
      <p class="note">X/Y tính từ tâm canvas; dương sang phải / xuống dưới.</p>
    </div>

    <div class="group">
      <h3>Âm thanh</h3>
      <div class="field-grid single">
        <label>
          <span>Âm lượng (0–1)</span>
          <input type="number" step="0.05" min="0" max="1" value={Number(clip.volume.toFixed(3))} onchange={(e) => onProp(e, 'volume')} />
        </label>
      </div>
    </div>

    <div class="actions">
      <button onclick={() => editor.splitAtPlayhead()} title="S">Tách tại playhead</button>
      <button onclick={() => editor.duplicateSelected()} title="Ctrl+D">Nhân bản</button>
      <button class="danger" onclick={() => editor.deleteSelected()} title="Delete">Xóa clip</button>
    </div>
  {/if}
</section>

<style>
  .inspector {
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: #11151a;
    overflow-y: auto;
  }
  .panel-head {
    padding: 10px 10px 6px;
  }
  h2 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
    color: #dfe7f1;
  }
  .empty {
    padding: 8px 12px 16px;
    font-size: 12px;
    color: #8b99ad;
  }
  .empty p { margin: 0 0 10px; line-height: 1.45; }
  .project-summary {
    display: flex;
    flex-direction: column;
    gap: 4px;
    background: #161b22;
    border: 1px solid #252e39;
    border-radius: 6px;
    padding: 8px;
  }
  .project-summary div {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    color: #8b99ad;
  }
  .project-summary strong { color: #cfdae8; font-weight: 500; }
  .clip-head {
    padding: 4px 12px 10px;
    border-bottom: 1px solid #1f2731;
  }
  .clip-title {
    font-size: 13px;
    font-weight: 600;
    color: #edf3fb;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .clip-sub {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    margin-top: 5px;
    font-size: 10px;
    color: #8b99ad;
  }
  .badge {
    background: #1b2635;
    border: 1px solid #2b3a4d;
    color: #9cc4f5;
    padding: 1px 5px;
    border-radius: 4px;
  }
  .badge.track { color: #a7e3c8; border-color: #26473a; background: #14261f; }
  .muted { color: #6f7f94; }
  .group {
    padding: 10px 12px;
    border-bottom: 1px solid #1f2731;
  }
  h3 {
    margin: 0 0 8px;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    color: #7f8ea3;
    font-weight: 600;
  }
  .field-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .field-grid.single { grid-template-columns: 1fr; }
  label {
    display: flex;
    flex-direction: column;
    gap: 3px;
    font-size: 10px;
    color: #8b99ad;
  }
  input[type='number'] {
    width: 100%;
    box-sizing: border-box;
    background: #0b0f14;
    border: 1px solid #2a3542;
    color: #e6edf6;
    border-radius: 4px;
    padding: 5px 6px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  input[type='number']:focus {
    outline: none;
    border-color: #3b82f6;
  }
  .note {
    margin: 8px 0 0;
    font-size: 10px;
    color: #64748b;
    line-height: 1.4;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 10px 12px;
  }
  .actions button { font-size: 11px; }
  .danger {
    border-color: #6b2a2a;
    background: #2a1717;
    color: #fca5a5;
  }
  .danger:hover { background: #3d1f1f; }
</style>
