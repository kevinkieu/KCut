<script lang="ts">
  import { onMount, onDestroy, untrack } from 'svelte';
  import type { Editor } from '../lib/editor.svelte';
  import * as P from '../lib/project';
  import type { Clip, MediaAsset } from '../lib/project';
  import { loadClip, getVideoFrame, disposeClip, type Clip as MediaClip } from '../lib/media';
  import { getMediaBlob } from '../lib/assetCache';
  import { AudioEngine } from '../lib/audio';
  import { formatTime } from '../lib/format';

  let { editor }: { editor: Editor } = $props();

  const W = 960;
  const H = 540;
  const MAX_LAYERS = 6;

  let canvasEl: HTMLCanvasElement;
  let gl: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let vbo: WebGLBuffer | null = null;
  const textures: WebGLTexture[] = [];
  const layerCanvases: HTMLCanvasElement[] = [];
  let textCanvas: HTMLCanvasElement | null = null;
  let textTexture: WebGLTexture | null = null;

  let previewFps = $state(0);
  let renderError = $state('');
  let missingNotice = $state('');
  let activeLayerCount = $state(0);

  let rafId = 0;
  let rendering = false;
  let lastKey = '';
  let redrawNonce = 0;
  let fpsCount = 0;
  let fpsLast = 0;
  let lastFrame = 0;

  interface LoadedMedia {
    kind: 'video' | 'image';
    aspect: number;
    video?: MediaClip;
    bitmap?: ImageBitmap;
  }

  const mediaCache = new Map<string, LoadedMedia>();
  const mediaLoading = new Map<string, Promise<LoadedMedia | null>>();

  interface IterState {
    clipId: string;
    rangeStart: number;
    rangeEnd: number;
    iter: AsyncIterator<any>;
    current: any | null;
    next: any | null;
    done: boolean;
    lastTarget: number;
  }
  const iterStates = new Map<string, IterState>();
  const scrubCache = new Map<string, { sample: any; time: number }>();

  const audio = new AudioEngine();

  function closeSample(sample: any) {
    try { sample?.close?.(); } catch {}
  }

  function closeAllIterStates() {
    for (const st of iterStates.values()) {
      closeSample(st.current);
      closeSample(st.next);
    }
    iterStates.clear();
  }

  function closeAllScrub() {
    for (const entry of scrubCache.values()) closeSample(entry.sample);
    scrubCache.clear();
  }

  async function loadMediaEntry(media: MediaAsset): Promise<LoadedMedia | null> {
    if (media.kind === 'audio') return null;
    const cached = mediaCache.get(media.id);
    if (cached) return cached;
    let pending = mediaLoading.get(media.id);
    if (!pending) {
      pending = (async () => {
        try {
          const blob = await getMediaBlob(media.path);
          if (media.kind === 'image') {
            const bitmap = await createImageBitmap(blob);
            const entry: LoadedMedia = {
              kind: 'image',
              aspect: bitmap.width / Math.max(1, bitmap.height),
              bitmap,
            };
            mediaCache.set(media.id, entry);
            return entry;
          }
          const video = await loadClip(blob, media.name);
          const aspect =
            media.width > 0 && media.height > 0
              ? media.width / media.height
              : video.width / Math.max(1, video.height);
          const entry: LoadedMedia = { kind: 'video', aspect, video };
          mediaCache.set(media.id, entry);
          return entry;
        } catch (err) {
          renderError = `Không tải được ${media.name}: ${err instanceof Error ? err.message : String(err)}`;
          return null;
        } finally {
          mediaLoading.delete(media.id);
          redrawNonce += 1;
        }
      })();
      mediaLoading.set(media.id, pending);
    }
    return await pending;
  }

  function resetIterState(clip: Clip, mediaClip: MediaClip): IterState {
    const old = iterStates.get(clip.id);
    if (old) {
      closeSample(old.current);
      closeSample(old.next);
    }
    const base = mediaClip.firstTs || 0;
    const rangeStart = base + clip.sourceIn;
    const rangeEnd = base + clip.sourceOut;
    const iter = mediaClip.videoSink.samples(rangeStart, rangeEnd);
    const state: IterState = {
      clipId: clip.id,
      rangeStart,
      rangeEnd,
      iter,
      current: null,
      next: null,
      done: false,
      lastTarget: -Infinity,
    };
    iterStates.set(clip.id, state);
    return state;
  }

  async function getPlayingSample(
    clip: Clip,
    mediaClip: MediaClip,
    sourceTime: number,
  ): Promise<any | null> {
    const base = mediaClip.firstTs || 0;
    const target = base + sourceTime;
    let st = iterStates.get(clip.id);
    const expectedStart = base + clip.sourceIn;
    const expectedEnd = base + clip.sourceOut;
    if (
      !st ||
      Math.abs(st.rangeStart - expectedStart) > 1e-4 ||
      Math.abs(st.rangeEnd - expectedEnd) > 1e-4
    ) {
      st = resetIterState(clip, mediaClip);
    }
    if (target < st.lastTarget - 0.08) {
      st = resetIterState(clip, mediaClip);
    }
    while (!st.done) {
      if (!st.next) {
        const r = await st.iter.next();
        if (r.done) {
          st.done = true;
          break;
        }
        st.next = r.value;
      }
      if (st.next.timestamp <= target + 0.035) {
        closeSample(st.current);
        st.current = st.next;
        st.next = null;
      } else {
        break;
      }
    }
    st.lastTarget = target;
    return st.current;
  }

  async function getPausedSample(
    clip: Clip,
    mediaClip: MediaClip,
    sourceTime: number,
  ): Promise<any | null> {
    const cached = scrubCache.get(clip.id);
    if (cached && Math.abs(cached.time - sourceTime) < 1e-4) return cached.sample;
    if (cached) closeSample(cached.sample);
    const res = await getVideoFrame(mediaClip, sourceTime);
    const sample = res?.sample ?? null;
    scrubCache.set(clip.id, { sample, time: sourceTime });
    return sample;
  }

  function compile(type: number, src: string) {
    const s = gl!.createShader(type)!;
    gl!.shaderSource(s, src);
    gl!.compileShader(s);
    if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS)) {
      throw new Error(gl!.getShaderInfoLog(s) || 'shader compile failed');
    }
    return s;
  }

  async function initGL() {
    gl = canvasEl.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl) throw new Error('Trình duyệt không hỗ trợ WebGL2');
    const vs = `#version 300 es
    in vec2 a_pos; in vec2 a_uv; out vec2 v_uv;
    void main(){ gl_Position = vec4(a_pos,0.0,1.0); v_uv = a_uv; }`;
    const fs = `#version 300 es
    precision highp float;
    in vec2 v_uv; out vec4 o;
    uniform sampler2D u_tex;
    uniform float u_alpha;
    uniform vec4 u_crop;        // left, right, top, bottom fractions
    uniform vec3 u_color;       // brightness, contrast, saturation
    uniform vec2 u_size;        // clip box size in preview pixels
    uniform float u_radius;     // corner radius in preview pixels
    uniform float u_borderWidth;// border width in preview pixels
    uniform vec4 u_borderColor;
    void main(){
      vec2 uv = vec2(
        u_crop.x + v_uv.x * (1.0 - u_crop.x - u_crop.y),
        u_crop.z + v_uv.y * (1.0 - u_crop.z - u_crop.w)
      );
      vec4 c = texture(u_tex, uv);
      vec3 rgb = c.rgb;
      // Colour adjust: brightness/contrast around 0.5, then saturation via luma.
      rgb = (rgb - 0.5) * u_color.y + 0.5 + u_color.x;
      float luma = dot(rgb, vec3(0.299, 0.587, 0.114));
      rgb = mix(vec3(luma), rgb, u_color.z);
      float alpha = c.a;
      if (u_radius > 0.0 || u_borderWidth > 0.0) {
        vec2 half_ = u_size * 0.5;
        vec2 p = v_uv * u_size - half_;
        float r = min(u_radius, min(half_.x, half_.y));
        vec2 q = abs(p) - (half_ - vec2(r));
        float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
        float inside = 1.0 - smoothstep(-0.5, 0.5, dist);
        alpha *= inside;
        if (u_borderWidth > 0.0 && dist > -u_borderWidth) {
          rgb = mix(rgb, u_borderColor.rgb, inside);
        }
      }
      o = vec4(clamp(rgb, 0.0, 1.0), alpha * u_alpha);
    }`;
    const vsh = compile(gl.VERTEX_SHADER, vs);
    const fsh = compile(gl.FRAGMENT_SHADER, fs);
    program = gl.createProgram()!;
    gl.attachShader(program, vsh);
    gl.attachShader(program, fsh);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'link failed');
    }
    gl.useProgram(program);
    const verts = new Float32Array([
      -1, -1, 0, 1,
       1, -1, 1, 1,
      -1,  1, 0, 0,
       1,  1, 1, 0,
    ]);
    vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    const posLoc = gl.getAttribLocation(program, 'a_pos');
    const uvLoc = gl.getAttribLocation(program, 'a_uv');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(uvLoc);
    gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);
    for (let i = 0; i < MAX_LAYERS; i++) {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = H;
      layerCanvases.push(c);
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      textures.push(tex);
    }
    // Text overlay canvas/texture (preview size, transparent background).
    textCanvas = document.createElement('canvas');
    textCanvas.width = W;
    textCanvas.height = H;
    textTexture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, textTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  function drawTextClip(
    ctx: CanvasRenderingContext2D,
    clip: Clip,
    canvasW: number,
    canvasH: number,
    t: number,
  ) {
    const text = clip.text ?? '';
    if (!text.trim()) return;
    const opacity = Math.min(1, Math.max(0, clip.opacity)) * P.clipFadeFactor(clip, t);
    if (opacity <= 0.001) return;
    const sx = W / canvasW;
    const sy = H / canvasH;
    const fontSize = Math.max(1, (clip.fontSize ?? 48) * sx);
    const family = clip.fontFamily || 'DejaVu Sans';
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.font = `${clip.bold ? 'bold ' : ''}${fontSize}px "${family}", sans-serif`;
    ctx.textAlign = clip.align === 'left' ? 'left' : clip.align === 'right' ? 'right' : 'center';
    ctx.textBaseline = 'middle';
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const lineHeight = fontSize * 1.2;
    const totalH = lines.length * lineHeight;
    const ax = W / 2 + (clip.x ?? 0) * sx;
    const ay = H / 2 + (clip.y ?? 0) * sy;
    let maxW = 0;
    for (const line of lines) maxW = Math.max(maxW, ctx.measureText(line).width);
    const bgOpacity = Math.min(1, Math.max(0, clip.backgroundOpacity ?? 0));
    if (bgOpacity > 0.01) {
      const padding = ((clip.outlineWidth ?? 0) + (clip.fontSize ?? 48) * 0.2) * sx;
      let x0: number;
      if (ctx.textAlign === 'left') x0 = ax - padding;
      else if (ctx.textAlign === 'right') x0 = ax - maxW - padding;
      else x0 = ax - maxW / 2 - padding;
      const y0 = ay - totalH / 2 - padding;
      ctx.globalAlpha = opacity * bgOpacity;
      ctx.fillStyle = clip.backgroundColor || '#000000';
      ctx.fillRect(x0, y0, maxW + padding * 2, totalH + padding * 2);
      ctx.globalAlpha = opacity;
    }
    const outline = Math.max(0, clip.outlineWidth ?? 0);
    for (let i = 0; i < lines.length; i++) {
      const y = ay - totalH / 2 + lineHeight * (i + 0.5);
      if (outline > 0) {
        ctx.lineJoin = 'round';
        ctx.lineWidth = outline * 2 * sx;
        ctx.strokeStyle = clip.outlineColor || '#000000';
        ctx.strokeText(lines[i], ax, y);
      }
      ctx.fillStyle = clip.color || '#ffffff';
      ctx.fillText(lines[i], ax, y);
    }
    ctx.restore();
  }

  function uploadCanvas(tex: WebGLTexture, canvas: HTMLCanvasElement) {
    gl!.bindTexture(gl!.TEXTURE_2D, tex);
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, canvas);
  }

  interface LayerFx {
    crop?: [number, number, number, number];
    color?: [number, number, number];
    sizePx?: [number, number];
    radiusPx?: number;
    borderPx?: number;
    borderColor?: [number, number, number];
    rotation?: number;
    cxPx?: number;
    cyPx?: number;
  }

  function hexToRgb(hex: string | undefined): [number, number, number] {
    const m = /^#?([0-9a-fA-F]{6})$/.exec((hex ?? '').trim());
    if (!m) return [1, 1, 1];
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 0xff) / 255, ((n >> 8) & 0xff) / 255, (n & 0xff) / 255];
  }

  function drawLayer(
    tex: WebGLTexture,
    alpha: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    fx: LayerFx = {},
  ) {
    const crop = fx.crop ?? [0, 0, 0, 0];
    const color = fx.color ?? [0, 1, 1];
    const sizePx = fx.sizePx ?? [0, 0];
    let quad: [number, number][];
    if (fx.rotation && fx.sizePx) {
      // Rotate the quad around the clip centre (screen coords, y down; positive = clockwise).
      const cx = fx.cxPx ?? 0;
      const cy = fx.cyPx ?? 0;
      const halfW = fx.sizePx[0] / 2;
      const halfH = fx.sizePx[1] / 2;
      const rad = (fx.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const corners: [number, number][] = [
        [-halfW, -halfH],
        [halfW, -halfH],
        [-halfW, halfH],
        [halfW, halfH],
      ];
      quad = corners.map(([dx, dy]) => {
        const sx = cx + dx * cos - dy * sin;
        const sy = cy + dx * sin + dy * cos;
        return [(sx / W) * 2 - 1, 1 - (sy / H) * 2];
      });
    } else {
      quad = [
        [x0, y0],
        [x1, y0],
        [x0, y1],
        [x1, y1],
      ];
    }
    const [q0, q1, q2, q3] = quad;
    const verts = new Float32Array([
      q0[0], q0[1], 0, 1,
      q1[0], q1[1], 1, 1,
      q2[0], q2[1], 0, 0,
      q3[0], q3[1], 1, 0,
    ]);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, vbo);
    gl!.bufferSubData(gl!.ARRAY_BUFFER, 0, verts);
    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, tex);
    gl!.uniform1i(gl!.getUniformLocation(program!, 'u_tex'), 0);
    gl!.uniform1f(gl!.getUniformLocation(program!, 'u_alpha'), alpha);
    gl!.uniform4f(gl!.getUniformLocation(program!, 'u_crop'), crop[0], crop[1], crop[2], crop[3]);
    gl!.uniform3f(gl!.getUniformLocation(program!, 'u_color'), color[0], color[1], color[2]);
    gl!.uniform2f(gl!.getUniformLocation(program!, 'u_size'), sizePx[0], sizePx[1]);
    gl!.uniform1f(gl!.getUniformLocation(program!, 'u_radius'), fx.radiusPx ?? 0);
    gl!.uniform1f(gl!.getUniformLocation(program!, 'u_borderWidth'), fx.borderPx ?? 0);
    const bc = fx.borderColor ?? [1, 1, 1];
    gl!.uniform4f(gl!.getUniformLocation(program!, 'u_borderColor'), bc[0], bc[1], bc[2], 1);
    gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
  }

  async function renderFrame(t: number, playing: boolean) {
    if (!gl || !program) return;
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const project = editor.project;
    // Bottom-to-top: project.tracks is [V2, V1, A1]; reverse video tracks -> V1 then V2.
    const videoTracks = project.tracks.filter((tr) => tr.kind === 'video').slice().reverse();
    const layers: { clip: Clip; media: MediaAsset; transitionAlpha: number }[] = [];
    let missingName = '';
    for (const track of videoTracks) {
      const clip = P.clipAtTime(project, track.id, t);
      if (!clip) continue;
      const media = clip.mediaId ? P.getMedia(project, clip.mediaId) : undefined;
      if (!media) continue;
      if (editor.isMediaMissing(media.id)) {
        missingName = media.name;
        continue;
      }
      layers.push({ clip, media, transitionAlpha: 1 });
      // Crossfade window: last d seconds of this clip blend into the next adjacent clip.
      const d = P.transitionDuration(project, clip);
      if (d > 0) {
        const next = P.adjacentNextClip(project, clip);
        if (next && t >= next.start - d && t < next.start) {
          const nextMedia = next.mediaId ? P.getMedia(project, next.mediaId) : undefined;
          if (nextMedia && !editor.isMediaMissing(nextMedia.id)) {
            const progress = Math.min(1, Math.max(0, (t - (next.start - d)) / d));
            layers.push({ clip: next, media: nextMedia, transitionAlpha: progress });
          }
        }
      }
    }
    missingNotice = missingName;
    activeLayerCount = layers.length;
    const activeIds = new Set(layers.map((l) => l.clip.id));

    const canvasAspect = project.canvas.width / project.canvas.height;
    let layerIndex = 0;

    for (const { clip, media, transitionAlpha } of layers) {
      if (layerIndex >= MAX_LAYERS) break;
      const entry = await loadMediaEntry(media);
      if (!entry) continue;
      const canvas = layerCanvases[layerIndex];
      const ctx = canvas.getContext('2d')!;
      const aspect = entry.aspect || (media.width > 0 && media.height > 0 ? media.width / media.height : 16 / 9);
      let cw = Math.max(1, Math.round(H * aspect));
      let ch = H;
      if (cw > 1920) {
        cw = 1920;
        ch = Math.max(1, Math.round(1920 / aspect));
      }
      if (canvas.width !== cw || canvas.height !== ch) {
        canvas.width = cw;
        canvas.height = ch;
      }
      ctx.clearRect(0, 0, cw, ch);

      let drew = false;
      if (entry.kind === 'image' && entry.bitmap) {
        ctx.drawImage(entry.bitmap, 0, 0, cw, ch);
        drew = true;
      } else if (entry.kind === 'video' && entry.video) {
        // speed: source time advances by (timeline offset * speed). Incoming
        // crossfade clips start early (at start - inc) and freeze after sourceOut.
        const speed = P.clipSpeed(clip);
        const inc = P.incomingTransitionDuration(project, clip);
        const streamStart = clip.start - inc;
        const rawSource = clip.sourceIn + (t - streamStart) * speed;
        const sourceTime = Math.min(
          Math.max(clip.sourceIn, clip.sourceOut - 0.0005),
          Math.max(clip.sourceIn, rawSource),
        );
        const sample = playing
          ? await getPlayingSample(clip, entry.video, sourceTime)
          : await getPausedSample(clip, entry.video, sourceTime);
        if (sample) {
          sample.draw(ctx, 0, 0, cw, ch);
          drew = true;
        }
      }
      if (!drew) continue;

      uploadCanvas(textures[layerIndex], canvas);

      const fx = P.clipEffects(clip);
      let baseW: number;
      let baseH: number;
      if (aspect > canvasAspect) {
        baseW = W * clip.scale;
        baseH = baseW / aspect;
      } else {
        baseH = H * clip.scale;
        baseW = baseH * aspect;
      }
      // Crop shrinks the visible box; UV sub-rect is sampled in the shader.
      baseW *= 1 - fx.cropLeft - fx.cropRight;
      baseH *= 1 - fx.cropTop - fx.cropBottom;
      const cx = W / 2 + clip.x * (W / project.canvas.width);
      const cy = H / 2 + clip.y * (H / project.canvas.height);
      const x0 = ((cx - baseW / 2) / W) * 2 - 1;
      const x1 = ((cx + baseW / 2) / W) * 2 - 1;
      const yTop = 1 - ((cy - baseH / 2) / H) * 2;
      const yBot = 1 - ((cy + baseH / 2) / H) * 2;
      const alpha =
        Math.max(0, Math.min(1, clip.opacity)) * P.clipFadeFactor(clip, t) * transitionAlpha;
      // Effect radii/widths are defined at project canvas scale (0..200 / 0..20 px).
      const canvasScaleX = W / project.canvas.width;
      const canvasScaleY = H / project.canvas.height;
      const radiusPx = fx.cornerRadius * canvasScaleX;
      const borderPx = fx.borderWidth * canvasScaleX;
      const hasFx =
        fx.cropLeft > 0 ||
        fx.cropRight > 0 ||
        fx.cropTop > 0 ||
        fx.cropBottom > 0 ||
        Math.abs(fx.rotation) > 1e-4 ||
        Math.abs(fx.brightness) > 1e-4 ||
        Math.abs(fx.contrast - 1) > 1e-4 ||
        Math.abs(fx.saturation - 1) > 1e-4 ||
        radiusPx > 0.01 ||
        borderPx > 0.01;
      if (hasFx) {
        drawLayer(textures[layerIndex], alpha, x0, yBot, x1, yTop, {
          crop: [fx.cropLeft, fx.cropRight, fx.cropTop, fx.cropBottom],
          color: [fx.brightness, fx.contrast, fx.saturation],
          sizePx: [baseW, baseH],
          radiusPx,
          borderPx,
          borderColor: hexToRgb(fx.borderColor),
          rotation: fx.rotation,
          cxPx: cx,
          cyPx: cy,
        });
      } else {
        drawLayer(textures[layerIndex], alpha, x0, yBot, x1, yTop);
      }
      void canvasScaleY;
      layerIndex += 1;
    }

    // Text clips on text tracks, composited on top of all video layers.
    const textTracks = project.tracks.filter((tr) => tr.kind === 'text');
    if (textCanvas && textTexture) {
      const tctx = textCanvas.getContext('2d')!;
      tctx.clearRect(0, 0, W, H);
      let anyText = false;
      for (const track of textTracks) {
        const clip = P.clipAtTime(project, track.id, t);
        if (!clip) continue;
        drawTextClip(tctx, clip, project.canvas.width, project.canvas.height, t);
        anyText = true;
      }
      if (anyText) {
        uploadCanvas(textTexture, textCanvas);
        drawLayer(textTexture, 1, -1, -1, 1, 1);
      }
    }

    // Prune inactive clip decoders/samples.
    for (const [clipId, st] of iterStates) {
      if (!activeIds.has(clipId)) {
        closeSample(st.current);
        closeSample(st.next);
        iterStates.delete(clipId);
      }
    }
    for (const [clipId, entry] of scrubCache) {
      if (!activeIds.has(clipId)) {
        closeSample(entry.sample);
        scrubCache.delete(clipId);
      }
    }
  }

  $effect(() => {
    const playing = editor.playing;
    editor.revision;
    if (playing) {
      untrack(() => {
        void audio.start(editor.project, () => editor.playhead, () => editor.playing);
      });
    } else {
      audio.stop();
    }
  });

  $effect(() => {
    const playing = editor.playing;
    if (!playing) {
      closeAllIterStates();
    } else {
      closeAllScrub();
    }
  });

  onMount(async () => {
    try {
      await initGL();
    } catch (err) {
      renderError = err instanceof Error ? err.message : String(err);
      return;
    }
    lastFrame = performance.now();
    fpsLast = lastFrame;
    const loop = (now: number) => {
      const dt = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));
      lastFrame = now;
      if (editor.playing) editor.advance(dt);
      fpsCount += 1;
      if (now - fpsLast >= 1000) {
        previewFps = fpsCount;
        fpsCount = 0;
        fpsLast = now;
      }
      const key = `${editor.revision}|${editor.playhead.toFixed(5)}|${editor.playing}|${redrawNonce}`;
      if (!rendering && key !== lastKey) {
        rendering = true;
        lastKey = key;
        renderFrame(editor.playhead, editor.playing)
          .catch((err) => {
            renderError = err instanceof Error ? err.message : String(err);
          })
          .finally(() => {
            rendering = false;
          });
      }
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
  });

  onDestroy(() => {
    cancelAnimationFrame(rafId);
    audio.dispose();
    closeAllIterStates();
    closeAllScrub();
    for (const entry of mediaCache.values()) {
      if (entry.video) disposeClip(entry.video);
      if (entry.bitmap) {
        try { entry.bitmap.close(); } catch {}
      }
    }
    mediaCache.clear();
  });
</script>

<svelte:window
  onpointerdown={() => { void audio.unlock(); }}
  onkeydown={() => { void audio.unlock(); }}
/>

<section class="preview-panel">
  <div class="preview-stage">
    <canvas bind:this={canvasEl} width={W} height={H}></canvas>
    {#if renderError}
      <div class="preview-error">{renderError}</div>
    {/if}
    {#if missingNotice}
      <div class="preview-missing">Thiếu tệp: {missingNotice} — hãy bấm "Gắn lại" trong Thư viện media</div>
    {/if}
  </div>
  <div class="preview-stats">
    <span>FPS: {previewFps}</span>
    <span>t: {formatTime(editor.playhead, 2)} / {formatTime(editor.duration, 1)}</span>
    <span>Lớp: {activeLayerCount}</span>
    <span>Canvas: {editor.project.canvas.width}×{editor.project.canvas.height} @ {editor.project.canvas.fps}fps</span>
    <span class="stats-note">Xem trước WebGL2 · Mediabunny/WebCodecs · âm thanh Web Audio</span>
  </div>
</section>

<style>
  .preview-panel {
    flex: 1;
    min-width: 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 12px;
    background: #0b0e13;
  }
  .preview-stage {
    position: relative;
    width: 100%;
    max-width: 960px;
    display: flex;
    justify-content: center;
  }
  canvas {
    width: 100%;
    max-width: 960px;
    aspect-ratio: 16 / 9;
    max-height: calc(100vh - 430px);
    object-fit: contain;
    background: #000;
    border: 1px solid #2a3440;
    border-radius: 4px;
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.5);
  }
  .preview-error {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 10px;
    background: rgba(60, 15, 15, 0.9);
    border: 1px solid #7f1d1d;
    color: #fecaca;
    font-size: 11px;
    padding: 6px 8px;
    border-radius: 4px;
  }
  .preview-missing {
    position: absolute;
    left: 10px;
    right: 10px;
    bottom: 10px;
    background: rgba(60, 15, 15, 0.92);
    border: 1px solid #b91c1c;
    color: #fee2e2;
    font-size: 11px;
    padding: 6px 8px;
    border-radius: 4px;
  }
  .preview-stats {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 12px;
    font-size: 11px;
    color: #8b99ad;
    font-variant-numeric: tabular-nums;
  }
  .stats-note { color: #5b6b80; }
</style>
