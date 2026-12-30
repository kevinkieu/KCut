<script lang="ts">
  import type { Editor } from '../lib/editor.svelte';
  import * as P from '../lib/project';
  import { formatDuration, kindLabel, trackRoleLabel } from '../lib/format';
  import AutoSubtitle from './AutoSubtitle.svelte';

  let { editor }: { editor: Editor } = $props();

  let clip = $derived(editor.selectedClip);
  let isText = $derived(clip ? P.isTextClip(clip) : false);
  let media = $derived(clip && clip.mediaId ? P.getMedia(editor.project, clip.mediaId) ?? null : null);
  let track = $derived(clip ? P.getTrack(editor.project, clip.trackId) ?? null : null);
  let transitionEffective = $derived(clip ? P.transitionDuration(editor.project, clip) : 0);
  let nextClip = $derived(clip ? P.adjacentNextClip(editor.project, clip) : null);

  const TEXT_ALIGNS: P.TextAlign[] = ['left', 'center', 'right'];

  function onText(e: Event) {
    if (!clip) return;
    editor.updateClipProps(clip.id, { text: (e.currentTarget as HTMLTextAreaElement).value });
  }

  function onTextNum(e: Event, key: 'fontSize' | 'outlineWidth' | 'backgroundOpacity') {
    if (!clip) return;
    const v = num(e);
    if (v === null) {
      resetInput(e, (clip[key] as number) ?? 0);
      return;
    }
    editor.updateClipProps(clip.id, { [key]: v });
  }

  function onTextColor(e: Event, key: 'color' | 'outlineColor' | 'backgroundColor') {
    if (!clip) return;
    editor.updateClipProps(clip.id, { [key]: (e.currentTarget as HTMLInputElement).value });
  }

  function onFont(e: Event) {
    if (!clip) return;
    editor.updateClipProps(clip.id, { fontFamily: (e.currentTarget as HTMLSelectElement).value });
  }

  function toggleBold() {
    if (!clip) return;
    editor.updateClipProps(clip.id, { bold: !clip.bold });
  }

  function setAlign(align: P.TextAlign) {
    if (!clip) return;
    editor.updateClipProps(clip.id, { align });
  }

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

  function onSpeed(e: Event) {
    if (!clip) return;
    const v = num(e);
    if (v === null) return resetInput(e, P.clipSpeed(clip));
    if (!editor.updateClipProps(clip.id, { speed: v })) {
      const cur = P.getClip(editor.project, clip.id);
      resetInput(e, P.clipSpeed(cur ?? clip));
    }
  }

  function setSpeed(speed: number) {
    if (!clip) return;
    editor.updateClipProps(clip.id, { speed });
  }

  function onFade(e: Event, key: 'fadeIn' | 'fadeOut') {
    if (!clip) return;
    const v = num(e);
    if (v === null) {
      return resetInput(e, key === 'fadeIn' ? P.clipFadeIn(clip) : P.clipFadeOut(clip));
    }
    editor.updateClipProps(clip.id, { [key]: v });
  }

  function onTransition(e: Event) {
    if (!clip) return;
    const v = num(e);
    if (v === null) return resetInput(e, clip.transitionToNext ?? 0);
    editor.updateClipProps(clip.id, { transitionToNext: v });
  }

  type EffectNumKey =
    | 'cropLeft'
    | 'cropRight'
    | 'cropTop'
    | 'cropBottom'
    | 'rotation'
    | 'brightness'
    | 'contrast'
    | 'saturation'
    | 'cornerRadius'
    | 'borderWidth';

  let fx = $derived(clip && !isText ? P.clipEffects(clip) : P.DEFAULT_CLIP_EFFECTS);

  function onEffect(e: Event, key: EffectNumKey, percent = false) {
    if (!clip) return;
    const v = num(e);
    if (v === null) {
      const cur = fx[key];
      resetInput(e, percent ? cur * 100 : cur);
      return;
    }
    const value = percent ? v / 100 : v;
    editor.updateClipProps(clip.id, { [key]: value });
  }

  function onBorderColor(e: Event) {
    if (!clip) return;
    editor.updateClipProps(clip.id, { borderColor: (e.currentTarget as HTMLInputElement).value });
  }

  function setRotation(value: number) {
    if (!clip) return;
    editor.updateClipProps(clip.id, { rotation: value });
  }

  function resetEffects() {
    if (!clip) return;
    editor.updateClipProps(clip.id, { ...P.DEFAULT_CLIP_EFFECTS });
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
      <div class="clip-title" title={isText ? clip.text : media?.name}>
        {isText ? (clip.text || 'Chữ').split('\n')[0] : media?.name ?? 'Clip'}
      </div>
      <div class="clip-sub">
        {#if isText}<span class="badge">Chữ</span>{/if}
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
        {#if !isText}
          <label>
            <span>Nguồn vào (s)</span>
            <input type="number" step="0.1" min="0" value={Number(clip.sourceIn.toFixed(3))} onchange={onSourceIn} />
          </label>
          <label>
            <span>Nguồn ra (s)</span>
            <input type="number" step="0.1" min="0" value={Number(clip.sourceOut.toFixed(3))} onchange={onSourceOut} />
          </label>
        {/if}
      </div>
    </div>

    {#if !isText && media && media.hasAudio && media.kind !== 'image'}
      <AutoSubtitle editor={editor} clipId={clip.id} />
    {/if}

    {#if isText}
      <div class="group">
        <h3>Nội dung chữ</h3>
        <label class="block">
          <span>Văn bản (nhiều dòng)</span>
          <textarea rows="3" value={clip.text ?? ''} oninput={onText} aria-label="Nội dung chữ"></textarea>
        </label>
        <div class="field-grid">
          <label>
            <span>Phông chữ</span>
            <select value={clip.fontFamily ?? P.DEFAULT_FONT_FAMILY} onchange={onFont}>
              {#each P.FONT_FAMILIES as family}
                <option value={family}>{family}</option>
              {/each}
            </select>
          </label>
          <label>
            <span>Cỡ chữ (px @1080p)</span>
            <input type="number" step="1" min="8" max="400" value={Number((clip.fontSize ?? P.DEFAULT_FONT_SIZE).toFixed(0))} onchange={(e) => onTextNum(e, 'fontSize')} />
          </label>
        </div>
        <div class="field-grid" style="margin-top:8px">
          <label>
            <span>Màu chữ</span>
            <input type="color" value={clip.color ?? P.DEFAULT_TEXT_COLOR} oninput={(e) => onTextColor(e, 'color')} />
          </label>
          <label>
            <span>Màu viền</span>
            <input type="color" value={clip.outlineColor ?? P.DEFAULT_OUTLINE_COLOR} oninput={(e) => onTextColor(e, 'outlineColor')} />
          </label>
          <label>
            <span>Độ dày viền (px)</span>
            <input type="number" step="0.5" min="0" max="50" value={Number((clip.outlineWidth ?? 0).toFixed(1))} onchange={(e) => onTextNum(e, 'outlineWidth')} />
          </label>
          <label>
            <span>Màu nền</span>
            <input type="color" value={clip.backgroundColor ?? P.DEFAULT_BACKGROUND_COLOR} oninput={(e) => onTextColor(e, 'backgroundColor')} />
          </label>
          <label>
            <span>Độ đậm nền (0–1)</span>
            <input type="number" step="0.05" min="0" max="1" value={Number((clip.backgroundOpacity ?? 0).toFixed(2))} onchange={(e) => onTextNum(e, 'backgroundOpacity')} />
          </label>
          <label>
            <span>Độ trong suốt (0–1)</span>
            <input type="number" step="0.05" min="0" max="1" value={Number(clip.opacity.toFixed(3))} onchange={(e) => onProp(e, 'opacity')} />
          </label>
        </div>
        <div class="style-row">
          <button class={clip.bold ? 'on' : ''} onclick={toggleBold} title="In đậm">Đậm</button>
          {#each TEXT_ALIGNS as a}
            <button class={clip.align === a ? 'on' : ''} onclick={() => setAlign(a)} title={`Căn ${a === 'left' ? 'trái' : a === 'center' ? 'giữa' : 'phải'}`}>
              {a === 'left' ? 'Trái' : a === 'center' ? 'Giữa' : 'Phải'}
            </button>
          {/each}
        </div>
        <div class="field-grid" style="margin-top:8px">
          <label>
            <span>Vị trí X (px)</span>
            <input type="number" step="1" value={Number(clip.x.toFixed(2))} onchange={(e) => onProp(e, 'x')} />
          </label>
          <label>
            <span>Vị trí Y (px)</span>
            <input type="number" step="1" value={Number(clip.y.toFixed(2))} onchange={(e) => onProp(e, 'y')} />
          </label>
        </div>
        <p class="note">X/Y tính từ tâm canvas; dương sang phải / xuống dưới. Y mặc định đặt phụ đề gần đáy khung hình.</p>
      </div>
    {:else}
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

      {#if track?.kind === 'video' && media && media.kind !== 'audio'}
        <div class="group">
          <h3>Hiệu ứng</h3>
          <div class="fx-grid">
            <div class="fx-row">
              <span class="fx-label">Cắt trái (%)</span>
              <input type="range" min="0" max="45" step="1" value={Number((fx.cropLeft * 100).toFixed(1))} oninput={(e) => onEffect(e, 'cropLeft', true)} aria-label="Cắt trái" />
              <input type="number" min="0" max="45" step="1" value={Number((fx.cropLeft * 100).toFixed(1))} onchange={(e) => onEffect(e, 'cropLeft', true)} />
            </div>
            <div class="fx-row">
              <span class="fx-label">Cắt phải (%)</span>
              <input type="range" min="0" max="45" step="1" value={Number((fx.cropRight * 100).toFixed(1))} oninput={(e) => onEffect(e, 'cropRight', true)} aria-label="Cắt phải" />
              <input type="number" min="0" max="45" step="1" value={Number((fx.cropRight * 100).toFixed(1))} onchange={(e) => onEffect(e, 'cropRight', true)} />
            </div>
            <div class="fx-row">
              <span class="fx-label">Cắt trên (%)</span>
              <input type="range" min="0" max="45" step="1" value={Number((fx.cropTop * 100).toFixed(1))} oninput={(e) => onEffect(e, 'cropTop', true)} aria-label="Cắt trên" />
              <input type="number" min="0" max="45" step="1" value={Number((fx.cropTop * 100).toFixed(1))} onchange={(e) => onEffect(e, 'cropTop', true)} />
            </div>
            <div class="fx-row">
              <span class="fx-label">Cắt dưới (%)</span>
              <input type="range" min="0" max="45" step="1" value={Number((fx.cropBottom * 100).toFixed(1))} oninput={(e) => onEffect(e, 'cropBottom', true)} aria-label="Cắt dưới" />
              <input type="number" min="0" max="45" step="1" value={Number((fx.cropBottom * 100).toFixed(1))} onchange={(e) => onEffect(e, 'cropBottom', true)} />
            </div>
            <div class="fx-row">
              <span class="fx-label">Xoay (độ)</span>
              <input type="range" min="-180" max="180" step="1" value={Number(fx.rotation.toFixed(1))} oninput={(e) => onEffect(e, 'rotation')} aria-label="Xoay" />
              <input type="number" min="-180" max="180" step="1" value={Number(fx.rotation.toFixed(1))} onchange={(e) => onEffect(e, 'rotation')} />
            </div>
            <div class="preset-row fx-buttons">
              {#each [0, 90, 180, -90] as deg}
                <button class={Math.abs(fx.rotation - deg) < 0.01 ? 'on' : ''} onclick={() => setRotation(deg)} title={`Xoay ${deg}°`}>{deg}°</button>
              {/each}
            </div>
            <div class="fx-row">
              <span class="fx-label">Sáng</span>
              <input type="range" min="-0.5" max="0.5" step="0.01" value={Number(fx.brightness.toFixed(2))} oninput={(e) => onEffect(e, 'brightness')} aria-label="Sáng" />
              <input type="number" min="-0.5" max="0.5" step="0.01" value={Number(fx.brightness.toFixed(2))} onchange={(e) => onEffect(e, 'brightness')} />
            </div>
            <div class="fx-row">
              <span class="fx-label">Tương phản</span>
              <input type="range" min="0.5" max="1.5" step="0.01" value={Number(fx.contrast.toFixed(2))} oninput={(e) => onEffect(e, 'contrast')} aria-label="Tương phản" />
              <input type="number" min="0.5" max="1.5" step="0.01" value={Number(fx.contrast.toFixed(2))} onchange={(e) => onEffect(e, 'contrast')} />
            </div>
            <div class="fx-row">
              <span class="fx-label">Bão hòa</span>
              <input type="range" min="0" max="2" step="0.01" value={Number(fx.saturation.toFixed(2))} oninput={(e) => onEffect(e, 'saturation')} aria-label="Bão hòa" />
              <input type="number" min="0" max="2" step="0.01" value={Number(fx.saturation.toFixed(2))} onchange={(e) => onEffect(e, 'saturation')} />
            </div>
            <div class="fx-row">
              <span class="fx-label">Bo góc (px)</span>
              <input type="range" min="0" max="200" step="1" value={Number(fx.cornerRadius.toFixed(0))} oninput={(e) => onEffect(e, 'cornerRadius')} aria-label="Bo góc" />
              <input type="number" min="0" max="200" step="1" value={Number(fx.cornerRadius.toFixed(0))} onchange={(e) => onEffect(e, 'cornerRadius')} />
            </div>
            <div class="fx-row">
              <span class="fx-label">Viền (px)</span>
              <input type="range" min="0" max="20" step="1" value={Number(fx.borderWidth.toFixed(0))} oninput={(e) => onEffect(e, 'borderWidth')} aria-label="Viền" />
              <input type="number" min="0" max="20" step="1" value={Number(fx.borderWidth.toFixed(0))} onchange={(e) => onEffect(e, 'borderWidth')} />
            </div>
            <div class="fx-row">
              <span class="fx-label">Màu viền</span>
              <input type="color" value={fx.borderColor} oninput={onBorderColor} aria-label="Màu viền" />
            </div>
          </div>
          <div class="style-row">
            <button onclick={resetEffects} title="Xóa mọi hiệu ứng clip">Đặt lại hiệu ứng</button>
          </div>
          <p class="note">
            Cắt, xoay, chỉnh màu và bo góc + viền được áp dụng cho clip video/ảnh trên cả xem trước và xuất video.
          </p>
        </div>
      {/if}

      <div class="group">
        <h3>Âm thanh</h3>
        <div class="field-grid single">
          <label>
            <span>Âm lượng (0–1)</span>
            <input type="number" step="0.05" min="0" max="1" value={Number(clip.volume.toFixed(3))} onchange={(e) => onProp(e, 'volume')} />
          </label>
        </div>
      </div>

      <div class="group">
        <h3>Tốc độ &amp; hiệu ứng</h3>
        <div class="field-grid">
          <label>
            <span>Tốc độ (0.25–4×)</span>
            <input
              type="number"
              step="0.05"
              min={P.MIN_SPEED}
              max={P.MAX_SPEED}
              value={Number(P.clipSpeed(clip).toFixed(2))}
              onchange={onSpeed}
            />
          </label>
          <div class="preset-col">
            <span class="mini-label">Tốc độ nhanh</span>
            <div class="preset-row">
              {#each P.SPEED_PRESETS as s}
                <button
                  class={Math.abs(P.clipSpeed(clip) - s) < 1e-3 ? 'on' : ''}
                  onclick={() => setSpeed(s)}
                  title={`Đặt tốc độ ${s}×`}
                >{s}×</button>
              {/each}
            </div>
          </div>
          <label>
            <span>Hiện dần (s)</span>
            <input
              type="number"
              step="0.1"
              min="0"
              max={clip.duration / 2}
              value={Number(P.clipFadeIn(clip).toFixed(2))}
              onchange={(e) => onFade(e, 'fadeIn')}
            />
          </label>
          <label>
            <span>Mờ dần (s)</span>
            <input
              type="number"
              step="0.1"
              min="0"
              max={clip.duration / 2}
              value={Number(P.clipFadeOut(clip).toFixed(2))}
              onchange={(e) => onFade(e, 'fadeOut')}
            />
          </label>
        </div>
        {#if track?.kind === 'video'}
          <div class="field-grid single" style="margin-top:8px">
            <label>
              <span>Chuyển cảnh sang clip kế tiếp (s)</span>
              <input
                type="number"
                step="0.1"
                min="0"
                max={clip.duration / 2}
                value={Number((clip.transitionToNext ?? 0).toFixed(2))}
                onchange={onTransition}
              />
            </label>
          </div>
          {#if transitionEffective > 0 && nextClip}
            <p class="note ok">
              Đang hoạt động: hòa trộn {transitionEffective.toFixed(2)}s với clip kế tiếp
              ({nextClip.mediaId ? P.getMedia(editor.project, nextClip.mediaId)?.name ?? 'clip' : 'clip'}).
              Tổng thời lượng timeline không đổi; clip sau lấy khung cuối cùng cho phần đuôi mở rộng.
            </p>
          {:else if (clip.transitionToNext ?? 0) > 0.001}
            <p class="note warn">
              Không hoạt động: không có clip video liền kề ngay sau clip này trên cùng track.
              Chuyển cảnh bị bỏ qua khi xem trước và xuất video.
            </p>
          {:else}
            <p class="note">
              Hòa trộn vào clip kế tiếp khi hai clip liền kề trên cùng track video (tối đa ½ thời lượng mỗi clip).
            </p>
          {/if}
        {/if}
        <p class="note">
          Thời lượng clip là thời lượng trên timeline; vùng nguồn = thời lượng × tốc độ.
          Đổi tốc độ giữ nguyên vùng nguồn. Xem trước đổi cao độ khi đổi tốc độ; xuất video giữ nguyên cao độ.
        </p>
      </div>
    {/if}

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
  textarea,
  select {
    width: 100%;
    box-sizing: border-box;
    background: #0b0f14;
    border: 1px solid #2a3542;
    color: #e6edf6;
    border-radius: 4px;
    padding: 5px 6px;
    font-size: 12px;
    font-family: inherit;
    resize: vertical;
  }
  textarea:focus,
  select:focus {
    outline: none;
    border-color: #3b82f6;
  }
  label.block { margin-bottom: 8px; }
  input[type='color'] {
    width: 100%;
    height: 26px;
    padding: 1px;
    background: #0b0f14;
    border: 1px solid #2a3542;
    border-radius: 4px;
  }
  .style-row {
    display: flex;
    gap: 5px;
    margin-top: 8px;
  }
  .style-row button {
    flex: 1;
    font-size: 11px;
    padding: 4px 6px;
  }
  .style-row button.on {
    border-color: #3b82f6;
    background: #1d3a63;
    color: #bfdbfe;
  }
  .note {
    margin: 8px 0 0;
    font-size: 10px;
    color: #64748b;
    line-height: 1.4;
  }
  .note.ok { color: #6ee7b7; }
  .note.warn { color: #fbbf24; }
  .fx-grid {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .fx-row {
    display: grid;
    grid-template-columns: 82px 1fr 58px;
    align-items: center;
    gap: 6px;
    font-size: 10px;
    color: #8b99ad;
  }
  .fx-label { white-space: nowrap; }
  .fx-row input[type='number'] { padding: 3px 4px; }
  .fx-row input[type='range'] {
    width: 100%;
    accent-color: #3b82f6;
  }
  .fx-buttons { margin-top: 0; }
  .fx-buttons button {
    flex: 1 1 auto;
    font-size: 10px;
    padding: 3px 4px;
  }
  .fx-buttons button.on {
    border-color: #3b82f6;
    background: #1d3a63;
    color: #bfdbfe;
  }
  .preset-col {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .mini-label {
    font-size: 10px;
    color: #8b99ad;
  }
  .preset-row {
    display: flex;
    flex-wrap: wrap;
    gap: 3px;
  }
  .preset-row button {
    font-size: 10px;
    padding: 3px 4px;
    flex: 1 0 auto;
  }
  .preset-row button.on {
    border-color: #3b82f6;
    background: #1d3a63;
    color: #bfdbfe;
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
