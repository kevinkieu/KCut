<script lang="ts">
  import { onMount } from 'svelte';
  import type { Editor } from '../lib/editor.svelte';
  import * as P from '../lib/project';
  import type { Clip, MediaAsset, Track } from '../lib/project';
  import { formatDuration, formatTime, trackRoleLabel } from '../lib/format';
  import ClipWaveform from './ClipWaveform.svelte';

  let { editor }: { editor: Editor } = $props();

  const ROW_H = 64;
  const RULER_H = 26;
  const SNAP_PX = 8;

  let scrollEl: HTMLDivElement;
  let contentEl: HTMLDivElement;
  let tracksEl: HTMLDivElement;
  let dragOverTrackId = $state<string | null>(null);

  let mediaById = $derived.by(() => {
    const map: Record<string, MediaAsset> = {};
    for (const m of editor.project.media) map[m.id] = m;
    return map;
  });

  let clipRowsByTrack = $derived.by(() => {
    const map: Record<string, { clip: Clip; media: MediaAsset | undefined }[]> = {};
    for (const track of editor.project.tracks) {
      map[track.id] = P.clipsOnTrack(editor.project, track.id).map((clip) => ({
        clip,
        media: clip.mediaId ? mediaById[clip.mediaId] : undefined,
      }));
    }
    return map;
  });

  let contentDuration = $derived(Math.max(20, editor.duration + 5, editor.playhead + 2));
  let contentWidth = $derived(Math.round(contentDuration * editor.zoom));
  let playheadX = $derived(editor.playhead * editor.zoom);

  interface Tick {
    t: number;
    x: number;
    label: string;
    major: boolean;
  }

  let ticks = $derived.by<Tick[]>(() => {
    const zoom = editor.zoom;
    const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    const step = steps.find((s) => s * zoom >= 55) ?? 300;
    const decimals = step < 1 ? 1 : 0;
    const out: Tick[] = [];
    for (let t = 0; t <= contentDuration + 1e-6; t += step) {
      const rounded = Math.round(t * 1000) / 1000;
      out.push({
        t: rounded,
        x: rounded * zoom,
        label: formatTime(rounded, decimals),
        major: Math.abs(rounded % (step * 5)) < 1e-6 || rounded === 0,
      });
    }
    return out;
  });

  onMount(() => {
    const el = scrollEl;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (!contentEl) return;
      const oldZoom = editor.zoom;
      const contentRect = contentEl.getBoundingClientRect();
      const scrollRect = scrollEl.getBoundingClientRect();
      const timeAtCursor = (e.clientX - contentRect.left) / oldZoom;
      const factor = Math.exp(-e.deltaY * 0.0015);
      const newZoom = Math.min(240, Math.max(12, oldZoom * factor));
      editor.zoom = newZoom;
      requestAnimationFrame(() => {
        const offsetInViewport = e.clientX - scrollRect.left;
        scrollEl.scrollLeft = Math.max(0, timeAtCursor * newZoom - offsetInViewport);
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  function timeFromClientX(clientX: number): number {
    if (!contentEl) return 0;
    const rect = contentEl.getBoundingClientRect();
    return Math.max(0, (clientX - rect.left) / editor.zoom);
  }

  function snapTime(value: number, targets: number[]): number {
    const threshold = SNAP_PX / editor.zoom;
    let best = value;
    let bestDist = threshold + 1e-9;
    for (const t of targets) {
      const d = Math.abs(value - t);
      if (d <= threshold && d < bestDist) {
        bestDist = d;
        best = t;
      }
    }
    return best;
  }

  function snapMove(start: number, duration: number, targets: number[]): number {
    const threshold = SNAP_PX / editor.zoom;
    let best = start;
    let bestDist = threshold + 1e-9;
    for (const t of targets) {
      const dStart = Math.abs(start - t);
      if (dStart <= threshold && dStart < bestDist) {
        bestDist = dStart;
        best = t;
      }
      const dEnd = Math.abs(start + duration - t);
      if (dEnd <= threshold && dEnd < bestDist) {
        bestDist = dEnd;
        best = t - duration;
      }
    }
    return Math.max(0, best);
  }

  // ----- ruler drag playhead -----
  function rulerPointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    e.preventDefault();
    editor.seek(timeFromClientX(e.clientX));
    const move = (ev: PointerEvent) => {
      editor.playhead = Math.min(Math.max(0, editor.duration), timeFromClientX(ev.clientX));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  // ----- clip move / trim -----
  interface DragState {
    mode: 'move' | 'trim-l' | 'trim-r';
    clipId: string;
    origStart: number;
    origDuration: number;
    origTrackId: string;
    media: MediaAsset | undefined;
    startClientX: number;
    startClientY: number;
    rowRects: { trackId: string; top: number; bottom: number }[];
  }

  function collectRowRects() {
    if (!tracksEl) return [];
    const rows = [...tracksEl.querySelectorAll<HTMLElement>('.track-row')];
    return rows.map((row) => {
      const rect = row.getBoundingClientRect();
      return {
        trackId: row.dataset.trackId || '',
        top: rect.top,
        bottom: rect.bottom,
      };
    });
  }

  function startDrag(e: PointerEvent, clip: Clip, mode: DragState['mode']) {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    editor.selectedClipId = clip.id;
    const track = P.getTrack(editor.project, clip.trackId);
    if (!track || track.locked) return;
    const media = clip.mediaId ? P.getMedia(editor.project, clip.mediaId) : undefined;
    const state: DragState = {
      mode,
      clipId: clip.id,
      origStart: clip.start,
      origDuration: clip.duration,
      origTrackId: clip.trackId,
      media,
      startClientX: e.clientX,
      startClientY: e.clientY,
      rowRects: collectRowRects(),
    };
    editor.beginGesture();

    const move = (ev: PointerEvent) => {
      const dxSec = (ev.clientX - state.startClientX) / editor.zoom;
      if (state.mode === 'move') {
        const targets = editor.snapTargets(state.clipId);
        const desiredStart = Math.max(0, state.origStart + dxSec);
        const snappedStart = snapMove(desiredStart, state.origDuration, targets);
        let targetTrackId = state.origTrackId;
        for (const row of state.rowRects) {
          if (ev.clientY >= row.top && ev.clientY <= row.bottom) {
            const t = P.getTrack(editor.project, row.trackId);
            if (t && !t.locked && state.media && P.trackAcceptsMedia(t, state.media)) {
              targetTrackId = row.trackId;
            }
            break;
          }
        }
        editor.moveClip(state.clipId, targetTrackId, snappedStart, { silent: true });
      } else if (state.mode === 'trim-l') {
        const targets = editor.snapTargets(state.clipId);
        const desired = Math.max(0, state.origStart + dxSec);
        const snapped = snapTime(desired, targets);
        editor.trimClipStart(state.clipId, snapped, { silent: true });
      } else {
        const targets = editor.snapTargets(state.clipId);
        const origEnd = state.origStart + state.origDuration;
        const desired = origEnd + dxSec;
        const snapped = snapTime(desired, targets);
        editor.trimClipEnd(state.clipId, snapped, { silent: true });
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      editor.endGesture();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  function onClipPointerDown(e: PointerEvent, clip: Clip) {
    startDrag(e, clip, 'move');
  }

  function onHandleDown(e: PointerEvent, clip: Clip, mode: 'trim-l' | 'trim-r') {
    startDrag(e, clip, mode);
  }

  function onTrackBackgroundPointerDown(e: PointerEvent) {
    if (e.target !== e.currentTarget) return;
    if (e.button !== 0) return;
    editor.selectedClipId = null;
    editor.seek(timeFromClientX(e.clientX));
  }

  // ----- drag media from bin -----
  function handleTrackDragOver(e: DragEvent, track: Track) {
    if (!e.dataTransfer?.types.includes('application/x-kcut-media')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    dragOverTrackId = track.id;
  }

  function handleTrackDrop(e: DragEvent, track: Track) {
    dragOverTrackId = null;
    const mediaId = e.dataTransfer?.getData('application/x-kcut-media');
    if (!mediaId) return;
    e.preventDefault();
    const media = P.getMedia(editor.project, mediaId);
    if (!media) return;
    if (track.locked) {
      editor.toast(`Track ${track.name} đang khóa`);
      return;
    }
    if (!P.trackAcceptsMedia(track, media)) {
      editor.toast(`Track ${track.name} không nhận media loại ${media.kind}`);
      return;
    }
    const at = timeFromClientX(e.clientX);
    editor.addMediaToTrack(mediaId, track.id, at);
  }
</script>

<section class="timeline-panel">
  <div class="tl-toolbar">
    <button class="play-btn" onclick={() => editor.togglePlay()} title="Space">
      {editor.playing ? '⏸ Tạm dừng' : '▶ Phát'}
    </button>
    <span class="time-readout">{formatTime(editor.playhead, 2)} / {formatTime(editor.duration, 1)}</span>
    <label class="zoom-control">
      <span>Thu phóng</span>
      <input type="range" min="12" max="240" step="1" bind:value={editor.zoom} aria-label="Thu phóng timeline" />
      <span class="zoom-value">{Math.round(editor.zoom)} px/s</span>
    </label>
    <button class="text-btn" onclick={() => editor.addTextClip()} title="Thêm clip chữ tại playhead trên track T1">+ Chữ</button>
    <button class="text-btn" onclick={() => void editor.importSrtDialog()} title="Nhập tệp phụ đề .srt thành clip chữ">Nhập phụ đề .srt</button>
    <button class="text-btn" onclick={() => void editor.exportSrtDialog()} title="Xuất toàn bộ phụ đề trên track T1 thành tệp .srt">Xuất phụ đề .srt</button>
    <span class="snap-hint">Bắt dính: playhead · mép clip · 00:00 (≤{SNAP_PX}px) · Ctrl+lăn chuột để zoom</span>
  </div>

  <div class="tl-body">
    <div class="track-heads">
      <div class="ruler-spacer" style="height:{RULER_H}px">Track</div>
      {#each editor.project.tracks as track (track.id)}
        <div class={'track-head' + (track.locked ? ' locked' : '')} style="height:{ROW_H}px">
          <div class="th-title">
            <span class="th-name">{track.name}</span>
            <span class="th-role">{trackRoleLabel(track.id)}</span>
          </div>
          <div class="th-btns">
            <button
              class={track.locked ? 'on' : ''}
              title={track.locked ? 'Mở khóa track' : 'Khóa track'}
              aria-label="Khóa track"
              onclick={() => editor.updateTrack(track.id, { locked: !track.locked })}
            >{track.locked ? '🔒' : '🔓'}</button>
            <button
              class={track.muted ? 'on' : ''}
              title={track.muted ? 'Bật tiếng track' : 'Tắt tiếng track'}
              aria-label="Tắt tiếng track"
              onclick={() => editor.updateTrack(track.id, { muted: !track.muted })}
            >{track.muted ? '🔇' : '🔊'}</button>
          </div>
        </div>
      {/each}
    </div>

    <div class="tl-scroll" bind:this={scrollEl}>
      <div class="tl-content" bind:this={contentEl} style="width:{contentWidth}px">
        <div
          class="ruler"
          role="slider"
          tabindex="0"
          aria-label="Playhead"
          aria-valuemin={0}
          aria-valuemax={contentDuration}
          aria-valuenow={Number(editor.playhead.toFixed(2))}
          style="height:{RULER_H}px; width:{contentWidth}px"
          onpointerdown={rulerPointerDown}
          onkeydown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              editor.seek(editor.playhead - (e.shiftKey ? 1 : 0.1));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              editor.seek(editor.playhead + (e.shiftKey ? 1 : 0.1));
            }
          }}
          title="Kéo để di chuyển playhead"
        >
          {#each ticks as tick (tick.t)}
            <div class="tick" style="left:{tick.x}px">
              <span class={'tick-line' + (tick.major ? ' major' : '')}></span>
              <span class="tick-label">{tick.label}</span>
            </div>
          {/each}
        </div>

        <div class="tracks" bind:this={tracksEl}>
          {#each editor.project.tracks as track (track.id)}
            <div
              class={'track-row' + (track.locked ? ' locked' : '') + (dragOverTrackId === track.id ? ' drag-over' : '')}
              role="row"
              tabindex="-1"
              aria-label="Track {track.name}"
              data-track-id={track.id}
              style="height:{ROW_H}px"
              ondragover={(e) => handleTrackDragOver(e, track)}
              ondragleave={() => { if (dragOverTrackId === track.id) dragOverTrackId = null; }}
              ondrop={(e) => handleTrackDrop(e, track)}
              onpointerdown={onTrackBackgroundPointerDown}
            >
              {#each clipRowsByTrack[track.id] ?? [] as row (row.clip.id)}
                {@const transitionSec = P.transitionDuration(editor.project, row.clip)}
                <div
                  class={'clip kind-' + (row.clip.kind === 'text' ? 'text' : row.media?.kind ?? 'video') + (editor.selectedClipId === row.clip.id ? ' selected' : '') + (track.locked ? ' locked' : '') + (!row.clip.kind?.startsWith('text') && row.clip.mediaId && editor.isMediaMissing(row.clip.mediaId) ? ' missing' : '')}
                  role="button"
                  tabindex="0"
                  aria-label="{(row.clip.kind === 'text' ? (row.clip.text || 'Chữ') : row.media?.name ?? 'Clip')} {formatDuration(row.clip.duration)}{row.clip.kind !== 'text' && row.clip.mediaId && editor.isMediaMissing(row.clip.mediaId) ? ' — thiếu tệp' : ''}"
                  style="left:{row.clip.start * editor.zoom}px; width:{Math.max(4, row.clip.duration * editor.zoom)}px"
                  title="{row.clip.kind === 'text' ? (row.clip.text || 'Chữ') : row.media?.name ?? 'Clip'} · {formatDuration(row.clip.duration)}{row.clip.kind !== 'text' && row.clip.mediaId && editor.isMediaMissing(row.clip.mediaId) ? ' · Thiếu tệp — hãy gắn lại trong Thư viện media' : ''}"
                  onpointerdown={(e) => onClipPointerDown(e, row.clip)}
                  onkeydown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      editor.selectedClipId = row.clip.id;
                    }
                  }}
                >
                  {#if row.clip.kind !== 'text' && row.media && row.media.kind !== 'image' && row.media.hasAudio && row.clip.mediaId && !editor.isMediaMissing(row.clip.mediaId)}
                    <ClipWaveform {editor} media={row.media} clip={row.clip} />
                  {/if}
                  {#if P.clipFadeIn(row.clip) > 0}
                    <div
                      class="fade-overlay fade-in"
                      style="width:{Math.max(2, P.clipFadeIn(row.clip) * editor.zoom)}px"
                      title="Hiện dần {P.clipFadeIn(row.clip).toFixed(2)}s"
                    ></div>
                  {/if}
                  {#if P.clipFadeOut(row.clip) > 0}
                    <div
                      class="fade-overlay fade-out"
                      style="width:{Math.max(2, P.clipFadeOut(row.clip) * editor.zoom)}px"
                      title="Mờ dần {P.clipFadeOut(row.clip).toFixed(2)}s"
                    ></div>
                  {/if}
                  {#if row.clip.kind !== 'text' && track.kind === 'video'}
                    {#if transitionSec > 0}
                      <div
                        class="transition-zone"
                        style="width:{Math.max(6, transitionSec * editor.zoom)}px"
                        title="Chuyển cảnh hòa trộn {transitionSec.toFixed(2)}s với clip kế tiếp"
                      >⤫ {transitionSec.toFixed(2)}s</div>
                    {:else if (row.clip.transitionToNext ?? 0) > 0.001}
                      <div
                        class="transition-inactive"
                        title="Chuyển cảnh không hoạt động: clip kế tiếp không liền kề trên cùng track video"
                      >⤫ lỗi</div>
                    {/if}
                  {/if}
                  <div
                    class="trim-handle left"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Cắt đầu clip"
                    title="Kéo để cắt đầu clip"
                    onpointerdown={(e) => onHandleDown(e, row.clip, 'trim-l')}
                  ></div>
                  <div class="clip-label">
                    {#if row.clip.kind !== 'text' && row.clip.mediaId && editor.isMediaMissing(row.clip.mediaId)}
                      <span class="missing-pill">Thiếu file</span>
                    {/if}
                    <span class="clip-name">{row.clip.kind === 'text' ? (row.clip.text || 'Chữ').split('\n')[0] : row.media?.name ?? '?'}</span>
                    {#if row.clip.kind !== 'text' && Math.abs(P.clipSpeed(row.clip) - 1) > 1e-3}
                      <span class="clip-speed">{P.clipSpeed(row.clip)}×</span>
                    {/if}
                    <span class="clip-dur">{formatDuration(row.clip.duration)}</span>
                  </div>
                  <div
                    class="trim-handle right"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Cắt cuối clip"
                    title="Kéo để cắt cuối clip"
                    onpointerdown={(e) => onHandleDown(e, row.clip, 'trim-r')}
                  ></div>
                </div>
              {/each}
            </div>
          {/each}
        </div>

        <div class="playhead-line" style="left:{playheadX}px" aria-hidden="true"></div>
      </div>
    </div>
  </div>

  <div class="shortcut-bar">
    <span><kbd>Space</kbd> phát/dừng</span>
    <span><kbd>S</kbd> tách tại playhead</span>
    <span><kbd>Delete</kbd> xóa clip</span>
    <span><kbd>Ctrl+D</kbd> nhân bản</span>
    <span><kbd>Ctrl+Z</kbd> hoàn tác</span>
    <span><kbd>Ctrl+Shift+Z</kbd>/<kbd>Ctrl+Y</kbd> làm lại</span>
    <span><kbd>Ctrl+S</kbd> lưu</span>
  </div>
</section>

<style>
  .timeline-panel {
    display: flex;
    flex-direction: column;
    background: #10141a;
    border-top: 1px solid #232a33;
    min-height: 0;
  }
  .tl-toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 6px 10px;
    background: #141920;
    border-bottom: 1px solid #232a33;
    font-size: 11px;
    color: #a9b7c9;
    flex-wrap: wrap;
  }
  .play-btn {
    min-width: 92px;
    font-weight: 600;
  }
  .time-readout {
    font-variant-numeric: tabular-nums;
    color: #e6edf6;
    background: #0b0e13;
    border: 1px solid #26303c;
    padding: 3px 8px;
    border-radius: 4px;
    font-size: 12px;
  }
  .zoom-control {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .zoom-control input {
    width: 120px;
  }
  .zoom-value {
    width: 58px;
    color: #7f8ea3;
    font-variant-numeric: tabular-nums;
  }
  .snap-hint {
    color: #6f7f94;
    margin-left: auto;
    font-size: 10px;
  }
  .tl-body {
    display: flex;
    min-height: 0;
    overflow: hidden;
  }
  .track-heads {
    width: 132px;
    flex: 0 0 132px;
    background: #12171e;
    border-right: 1px solid #232a33;
    z-index: 2;
  }
  .ruler-spacer {
    box-sizing: border-box;
    border-bottom: 1px solid #2a3440;
    display: flex;
    align-items: center;
    padding-left: 10px;
    font-size: 10px;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: #6f7f94;
    background: #161c24;
  }
  .track-head {
    box-sizing: border-box;
    border-bottom: 1px solid #1f2731;
    padding: 7px 8px;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .track-head.locked { opacity: 0.72; }
  .th-title { display: flex; align-items: baseline; gap: 6px; }
  .th-name { font-size: 13px; font-weight: 700; color: #dce6f2; }
  .th-role { font-size: 10px; color: #7f8ea3; }
  .th-btns { display: flex; gap: 4px; }
  .th-btns button {
    padding: 1px 5px;
    font-size: 11px;
    line-height: 16px;
    background: #1b222c;
  }
  .th-btns button.on { border-color: #f59e0b; color: #fbbf24; }
  .tl-scroll {
    flex: 1;
    overflow-x: auto;
    overflow-y: hidden;
    background: #0d1116;
  }
  .tl-content {
    position: relative;
    min-height: 100%;
  }
  .ruler {
    position: relative;
    background: #161c24;
    border-bottom: 1px solid #2a3440;
    cursor: col-resize;
    user-select: none;
    overflow: hidden;
  }
  .tick {
    position: absolute;
    top: 0;
    bottom: 0;
    pointer-events: none;
  }
  .tick-line {
    position: absolute;
    left: 0;
    bottom: 0;
    width: 1px;
    height: 6px;
    background: #3c4958;
  }
  .tick-line.major { height: 10px; background: #5b6c81; }
  .tick-label {
    position: absolute;
    left: 4px;
    top: 3px;
    font-size: 10px;
    color: #8b9bb0;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .tracks { position: relative; }
  .track-row {
    position: relative;
    box-sizing: border-box;
    border-bottom: 1px solid #1f2731;
    background: repeating-linear-gradient(90deg, transparent 0 59px, #141a21 59px 60px);
  }
  .track-row.locked { opacity: 0.6; }
  .track-row.drag-over { background-color: rgba(59, 130, 246, 0.12); }
  .clip {
    position: absolute;
    top: 6px;
    bottom: 6px;
    box-sizing: border-box;
    border-radius: 5px;
    border: 1px solid rgba(255, 255, 255, 0.16);
    cursor: grab;
    user-select: none;
    overflow: hidden;
    display: flex;
    align-items: center;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
  }
  .clip.kind-video { background: linear-gradient(180deg, #2b5d9e, #1e4478); }
  .clip.kind-image { background: linear-gradient(180deg, #6b4a9c, #4c3372); }
  .clip.kind-audio { background: linear-gradient(180deg, #1f7a5c, #155b43); }
  .clip.kind-text { background: linear-gradient(180deg, #b45309, #7c3a0a); }
  .text-btn {
    font-size: 11px;
    padding: 3px 8px;
  }
  .clip.missing {
    background: repeating-linear-gradient(135deg, #4a1a1a 0 8px, #2a1212 8px 16px);
    border-color: #ef4444;
  }
  .clip.missing.selected {
    border-color: #fca5a5;
    box-shadow: 0 0 0 2px rgba(239, 68, 68, 0.55), 0 2px 5px rgba(0, 0, 0, 0.5);
  }
  .missing-pill {
    flex: 0 0 auto;
    font-size: 9px;
    font-weight: 700;
    color: #fee2e2;
    background: #b91c1c;
    border-radius: 3px;
    padding: 1px 4px;
    white-space: nowrap;
  }
  .clip.selected {
    border-color: #7dd3fc;
    box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.55), 0 2px 5px rgba(0, 0, 0, 0.5);
    z-index: 1;
  }
  .clip.locked { cursor: default; }
  .clip-label {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 0 9px;
    pointer-events: none;
    font-size: 11px;
    color: #f0f6ff;
    position: relative;
    z-index: 1;
  }
  .clip-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .clip-dur {
    flex: 0 0 auto;
    font-size: 10px;
    color: rgba(240, 246, 255, 0.8);
    font-variant-numeric: tabular-nums;
  }
  .clip-speed {
    flex: 0 0 auto;
    font-size: 9px;
    font-weight: 700;
    color: #fde68a;
    background: rgba(0, 0, 0, 0.35);
    border-radius: 3px;
    padding: 0 3px;
  }
  .fade-overlay {
    position: absolute;
    top: 0;
    bottom: 0;
    pointer-events: none;
    z-index: 1;
  }
  .fade-overlay.fade-in {
    left: 0;
    background: linear-gradient(90deg, rgba(0, 0, 0, 0.72), rgba(0, 0, 0, 0));
    clip-path: polygon(0 0, 100% 0, 0 100%);
  }
  .fade-overlay.fade-out {
    right: 0;
    background: linear-gradient(270deg, rgba(0, 0, 0, 0.72), rgba(0, 0, 0, 0));
    clip-path: polygon(100% 0, 0 0, 100% 100%);
  }
  .transition-zone {
    position: absolute;
    top: 0;
    bottom: 0;
    right: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    white-space: nowrap;
    font-size: 9px;
    font-weight: 700;
    color: #fde68a;
    background: repeating-linear-gradient(45deg, rgba(250, 204, 21, 0.35) 0 4px, rgba(250, 204, 21, 0.12) 4px 8px);
    border-left: 1px dashed #fbbf24;
    pointer-events: none;
  }
  .transition-inactive {
    position: absolute;
    top: 2px;
    right: 2px;
    z-index: 2;
    font-size: 9px;
    font-weight: 700;
    color: #fecaca;
    background: rgba(127, 29, 29, 0.85);
    border-radius: 3px;
    padding: 0 3px;
    pointer-events: none;
  }
  .trim-handle {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 8px;
    cursor: ew-resize;
    z-index: 2;
    background: transparent;
  }
  .trim-handle.left { left: 0; }
  .trim-handle.right { right: 0; }
  .trim-handle:hover { background: rgba(255, 255, 255, 0.28); }
  .clip.locked .trim-handle { display: none; }
  .playhead-line {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 2px;
    margin-left: -1px;
    background: #ef4444;
    pointer-events: none;
    z-index: 3;
  }
  .playhead-line::before {
    content: '';
    position: absolute;
    top: 0;
    left: -4px;
    border-left: 5px solid transparent;
    border-right: 5px solid transparent;
    border-top: 7px solid #ef4444;
  }
  .shortcut-bar {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
    padding: 5px 10px;
    background: #12171e;
    border-top: 1px solid #232a33;
    font-size: 10px;
    color: #7f8ea3;
  }
  kbd {
    background: #1b222c;
    border: 1px solid #303c4b;
    border-radius: 3px;
    padding: 0 4px;
    font-family: inherit;
    font-size: 10px;
    color: #b9c7da;
  }
</style>
