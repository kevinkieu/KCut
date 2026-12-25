<script lang="ts">
  import { onMount, onDestroy } from 'svelte';
  import { loadClip, getVideoFrame, disposeClip, type Clip } from './lib/media';

  // --- state ---
  let mainA: Clip | null = $state(null);
  let itA: any = $state(null);
  let itB: any = $state(null);
  let itO: any = $state(null);
  let itUser: any = $state(null);
  let mainB: Clip | null = $state(null);
  let overlay: Clip | null = $state(null);
  let userClip: Clip | null = $state(null);
  let userMode = $state(false);

  let trimAStart = $state(0);
  let trimAEnd = $state(10);
  let trimBStart = $state(0);
  let trimBEnd = $state(10);
  let overlayScale = $state(0.32);
  let overlayOpacity = $state(0.85);
  let text = $state('KCut Prototype');
  let volume = $state(0.8);

  let playing = $state(false);
  let currentTime = $state(0);
  let totalDuration = $derived(() => {
    const a = trimAEnd - trimAStart;
    const b = trimBEnd - trimBStart;
    return Math.max(0.1, a + b - 1);
  });

  // stats
  let previewFps = $state(0);
  let decodeLatency = $state(0);
  let droppedFrames = $state(0);
  let lateFrames = $state(0);
  let currentRes = $state('—');
  let jsHeap = $state('—');
  let exportStatus = $state('');
  let exportStderr = $state('');

  // canvas
  let canvasEl: HTMLCanvasElement;
  let gl: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let vbo: WebGLBuffer | null = null;
  let texA: WebGLTexture | null = null;
  let texB: WebGLTexture | null = null;
  let texOverlay: WebGLTexture | null = null;
  let texText: WebGLTexture | null = null;

  // intermediate canvases
  let cA: HTMLCanvasElement;
  let cB: HTMLCanvasElement;
  let cO: HTMLCanvasElement;
  let cText: HTMLCanvasElement;

  let rafId = 0;
  let rendering = false;
  let lastFrameTime = 0;
  let fpsCount = 0;
  let fpsLast = 0;

  const W = 960, H = 540;

  onMount(async () => {
    await initGL();
    cA = document.createElement('canvas'); cA.width = W; cA.height = H;
    cB = document.createElement('canvas'); cB.width = W; cB.height = H;
    cO = document.createElement('canvas'); cO.width = Math.round(W*overlayScale); cO.height = Math.round(H*overlayScale);
    cText = document.createElement('canvas'); cText.width = W; cText.height = H;
    // load samples
    await loadSamples();
    startLoop();
  });

  async function initGL() {
    gl = canvasEl.getContext('webgl2', { alpha: false, antialias: false });
    if (!gl) throw new Error('no webgl2');
    const vs = `#version 300 es
    in vec2 a_pos; in vec2 a_uv; out vec2 v_uv;
    void main(){ gl_Position = vec4(a_pos,0.0,1.0); v_uv = a_uv; }`;
    const fs = `#version 300 es
    precision mediump float;
    in vec2 v_uv; out vec4 o;
    uniform sampler2D u_tex; uniform float u_alpha;
    void main(){ vec4 c = texture(u_tex, v_uv); o = vec4(c.rgb, c.a*u_alpha); }`;
    const vsh = compile(gl.VERTEX_SHADER, vs);
    const fsh = compile(gl.FRAGMENT_SHADER, fs);
    program = gl.createProgram()!;
    gl.attachShader(program, vsh); gl.attachShader(program, fsh);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) || '');
    gl.useProgram(program);
    const verts = new Float32Array([
      -1, -1, 0, 1,
       1, -1, 1, 1,
      -1,  1, 0, 0,
       1,  1, 1, 0,
    ]);
    vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    const posLoc = gl.getAttribLocation(program, 'a_pos');
    const uvLoc = gl.getAttribLocation(program, 'a_uv');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(uvLoc);
    gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 16, 8);
    texA = gl.createTexture(); texB = gl.createTexture(); texOverlay = gl.createTexture(); texText = gl.createTexture();
    for (const t of [texA, texB, texOverlay, texText]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  function compile(type: number, src: string) {
    const s = gl!.createShader(type)!;
    gl!.shaderSource(s, src);
    gl!.compileShader(s);
    if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS)) throw new Error(gl!.getShaderInfoLog(s) || '');
    return s;
  }

  async function loadSamples() {
    const dir = await window.kcut.getSamplesDir();
    const aPath = await window.kcut.getSamplePath('main-a.mp4');
    const bPath = await window.kcut.getSamplePath('main-b.mp4');
    const oPath = await window.kcut.getSamplePath('overlay.mp4');
    // read
    const aBuf = await window.kcut.readFile(aPath);
    const bBuf = await window.kcut.readFile(bPath);
    const oBuf = await window.kcut.readFile(oPath);
    mainA = await loadClip(new Blob([aBuf]), 'main-a');
    mainB = await loadClip(new Blob([bBuf]), 'main-b');
    overlay = await loadClip(new Blob([oBuf]), 'overlay');
    trimAEnd = Math.min(10, mainA.duration);
    trimBEnd = Math.min(10, mainB.duration);
    currentRes = `${mainA.width}x${mainA.height}`;
    itA = { clip: mainA, iter: mainA.videoSink.samples(trimAStart, trimAEnd), current: null, next: null, done: false, start: trimAStart, end: trimAEnd };
    itB = { clip: mainB, iter: mainB.videoSink.samples(trimBStart, trimBEnd), current: null, next: null, done: false, start: trimBStart, end: trimBEnd };
    itO = { clip: overlay, iter: overlay.videoSink.samples(0, overlay.duration), current: null, next: null, done: false, start: 0, end: overlay.duration };
  }

  async function openUserVideo() {
    const p = await window.kcut.openVideo();
    if (!p) return;
    const buf = await window.kcut.readFile(p);
    userClip = await loadClip(new Blob([buf]), p.split('/').pop() || 'user');
    userMode = true;
    currentRes = `${userClip.width}x${userClip.height}`;
    itUser = { clip: userClip, iter: userClip.videoSink.samples(0, userClip.duration), current: null, next: null, done: false, start: 0, end: userClip.duration };
  }

  function uploadCanvas(tex: WebGLTexture, canvas: HTMLCanvasElement) {
    gl!.bindTexture(gl!.TEXTURE_2D, tex);
    gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, canvas);
  }

  function drawLayer(tex: WebGLTexture, alpha: number, x0: number, y0: number, x1: number, y1: number) {
    // x0,y0,x1,y1 in clip space [-1,1]
    const verts = new Float32Array([
      x0, y0, 0, 1,
      x1, y0, 1, 1,
      x0, y1, 0, 0,
      x1, y1, 1, 0,
    ]);
    gl!.bindBuffer(gl!.ARRAY_BUFFER, vbo);
    gl!.bufferSubData(gl!.ARRAY_BUFFER, 0, verts);
    gl!.activeTexture(gl!.TEXTURE0);
    gl!.bindTexture(gl!.TEXTURE_2D, tex);
    gl!.uniform1i(gl!.getUniformLocation(program!, 'u_tex'), 0);
    gl!.uniform1f(gl!.getUniformLocation(program!, 'u_alpha'), alpha);
    gl!.drawArrays(gl!.TRIANGLE_STRIP, 0, 4);
  }

  async function resetIter(st: any, start: number, end: number) {
    if (!st) return;
    if (st.current) { st.current.close?.(); st.current = null; }
    if (st.next) { st.next.close?.(); st.next = null; }
    st.start = start; st.end = end; st.done = false;
    st.iter = st.clip.videoSink.samples(start, end);
  }

  async function advanceIter(st: any, targetTs: number) {
    if (!st) return null;
    if (targetTs < st.start) {
      await resetIter(st, st.start, st.end);
    }
    while (!st.done) {
      if (!st.next) {
        const r = await st.iter.next();
        if (r.done) { st.done = true; break; }
        st.next = r.value;
      }
      if (st.next.timestamp <= targetTs + 0.05) {
        if (st.current) st.current.close?.();
        st.current = st.next;
        st.next = null;
      } else {
        break;
      }
    }
    // overlay loop
    if (st.done && st.current && st.clip === overlay) {
      // restart
      await resetIter(st, 0, st.clip.duration);
      return advanceIter(st, targetTs % st.clip.duration);
    }
    return st.current;
  }

  async function renderOnce(t: number) {
    if (!gl || !program) return;
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);

    if (userMode && userClip) {
      const target = (t % userClip.duration) + (itUser?.start ?? 0);
      const ds = performance.now();
      const s = await advanceIter(itUser, target);
      decodeLatency = performance.now() - ds;
      if (s) {
        const ctx = cA.getContext('2d')!;
        ctx.clearRect(0, 0, W, H);
        s.draw(ctx, 0, 0, W, H);
        decodeLatency = 0;
        uploadCanvas(texA!, cA);
        drawLayer(texA!, 1, -1, -1, 1, 1);
      }
      return;
    }
    if (!mainA || !mainB || !overlay) return;

    const aDur = trimAEnd - trimAStart;
    const bDur = trimBEnd - trimBStart;
    const xfade = 1;
    const transStart = aDur - xfade;

    // main frames
    let aAlpha = 0, bAlpha = 0;
    let showA = false, showB = false;
    if (t < transStart) { showA = true; aAlpha = 1; }
    else if (t < aDur) { showA = true; showB = true; const k = (t - transStart) / xfade; bAlpha = k; aAlpha = 1 - k; }
    else { showB = true; bAlpha = 1; }

    if (showA) {
      const tt = t; // A timeline
      const target = Math.min(mainA.duration - 0.001, trimAStart + tt);
      const ds = performance.now();
      const s = await advanceIter(itA, target);
      decodeLatency = performance.now() - ds;
      if (s) {
        const ctx = cA.getContext('2d')!;
        ctx.clearRect(0, 0, W, H);
        s.draw(ctx, 0, 0, W, H);
        decodeLatency = 0;
        uploadCanvas(texA!, cA);
        drawLayer(texA!, aAlpha, -1, -1, 1, 1);
      }
    }
    if (showB) {
      const tt = t - transStart; // B timeline (B starts at transStart)
      const target = Math.min(mainB.duration - 0.001, trimBStart + Math.max(0, tt));
      const s = await advanceIter(itB, target);
      if (s) {
        const ctx = cB.getContext('2d')!;
        ctx.clearRect(0, 0, W, H);
        s.draw(ctx, 0, 0, W, H);
        uploadCanvas(texB!, cB);
        drawLayer(texB!, bAlpha, -1, -1, 1, 1);
      }
    }

    // overlay pip
    const pipW = Math.round(W * overlayScale);
    const pipH = Math.round(H * overlayScale);
    if (cO.width !== pipW || cO.height !== pipH) { cO.width = pipW; cO.height = pipH; }
    const ot = (t) % Math.max(0.1, overlay.duration);
    const os = await advanceIter(itO, ot + (itO?.start ?? 0));
    if (os) {
      const ctx = cO.getContext('2d')!;
      ctx.clearRect(0, 0, pipW, pipH);
      os.draw(ctx, 0, 0, pipW, pipH);
      uploadCanvas(texOverlay!, cO);
      // top-right rect in clip space
      const rx0 = 1 - (pipW / W) * 2 - (20 / W) * 2;
      const ry0 = 1 - (pipH / H) * 2 - (20 / H) * 2; // top? clip y up; top-right means y near +1
      // We'll compute: right edge x=1-20/W*2? Let's do simpler: center at top-right
      const cx = 1 - (pipW / W); // center x in clip (approx)
      const cy = 1 - (pipH / H);
      const hx = pipW / W;
      const hy = pipH / H;
      drawLayer(texOverlay!, overlayOpacity, cx - hx, cy - hy, cx + hx, cy + hy);
    }

    // text texture
    const tctx = cText.getContext('2d')!;
    tctx.clearRect(0, 0, W, H);
    tctx.font = 'bold 48px sans-serif';
    tctx.fillStyle = 'rgba(255,255,255,0.95)';
    tctx.textAlign = 'center';
    tctx.shadowColor = 'rgba(0,0,0,0.8)';
    tctx.shadowBlur = 8;
    tctx.fillText(text, W / 2, H - 60);
    uploadCanvas(texText!, cText);
    drawLayer(texText!, 1, -1, -1, 1, 1);
  }

  function startLoop() {
    lastFrameTime = performance.now();
    fpsLast = performance.now();
    const loop = (now: number) => {
      const dt = (now - lastFrameTime) / 1000;
      lastFrameTime = now;
      if (playing) {
        currentTime += dt;
        if (currentTime >= totalDuration()) { currentTime = totalDuration(); playing = false; }
      }
      // fps count
      fpsCount++;
      if (now - fpsLast >= 1000) {
        previewFps = fpsCount;
        fpsCount = 0;
        fpsLast = now;
        // dropped frame heuristic
        if (dt > 1.5 / 30) droppedFrames++;
        const mem = (performance as any).memory;
        if (mem) jsHeap = (mem.usedJSHeapSize / 1048576).toFixed(0) + ' MB';
      }
      if (!rendering) { rendering = true; renderOnce(currentTime).finally(() => { rendering = false; }).catch(() => {}); }
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
  }

  function togglePlay() {
    playing = !playing;
    if (!playing) {} 
  }

  function scrub(e: Event) {
    const v = Number((e.target as HTMLInputElement).value);
    currentTime = v;
    playing = false;
  }

  async function runExport(encoder: string) {
    exportStatus = 'running...';
    exportStderr = '';
    const samplesDir = await window.kcut.getSamplesDir();
    const mainAPath = await window.kcut.getSamplePath('main-a.mp4');
    const mainBPath = await window.kcut.getSamplePath('main-b.mp4');
    const overlayPath = await window.kcut.getSamplePath('overlay.mp4');
    const outPath = samplesDir + `/export-${encoder}.mp4`;
    const unsub = window.kcut.onExportProgress((p) => { exportStatus = `${encoder}: ${p.time}`; });
    const res = await window.kcut.runExport({
      encoder,
      outputPath: outPath,
      width: 1920, height: 1080, fps: 30,
      mainA: mainAPath, mainB: mainBPath, overlay: overlayPath,
      text,
      trimAStart, trimAEnd, trimBStart, trimBEnd,
    });
    unsub();
    if (res.ok) { exportStatus = `${encoder}: done -> ${res.outputPath}`; }
    else { exportStatus = `${encoder}: ERROR`; }
    exportStderr = res.stderrTail;
  }

  $effect(() => {
    if (itA && mainA) resetIter(itA, trimAStart, trimAEnd);
  });
  $effect(() => {
    if (itB && mainB) resetIter(itB, trimBStart, trimBEnd);
  });

  onDestroy(() => {
    cancelAnimationFrame(rafId);
    mainA && disposeClip(mainA);
    mainB && disposeClip(mainB);
    overlay && disposeClip(overlay);
    userClip && disposeClip(userClip);
  });
</script>

<div class="app">
  <header>🎬 KCut Prototype — Electron + Svelte 5 + Mediabunny/WebCodecs + WebGL2</header>
  <div class="main">
    <div class="preview">
      <canvas bind:this={canvasEl} width={W} height={H}></canvas>
      <div class="stats">
        <span>FPS: {previewFps}</span>
        <span>Decode: {decodeLatency.toFixed(1)} ms</span>
        <span>Dropped: {droppedFrames}</span>
        <span>Late: {lateFrames}</span>
        <span>t: {currentTime.toFixed(2)}s / {totalDuration().toFixed(2)}s</span>
        <span>Res: {currentRes}</span>
        <span>Heap: {jsHeap}</span>
      </div>
    </div>
    <div class="controls">
      <div class="row">
        <button onclick={togglePlay}>{playing ? '⏸ Pause' : '▶ Play'}</button>
        <input type="range" min="0" max={totalDuration()} step="0.01" value={currentTime} oninput={scrub} />
      </div>
      <div class="group">
        <h4>Trim A</h4>
        <label>start <input type="number" step="0.1" bind:value={trimAStart} /></label>
        <label>end <input type="number" step="0.1" bind:value={trimAEnd} /></label>
      </div>
      <div class="group">
        <h4>Trim B</h4>
        <label>start <input type="number" step="0.1" bind:value={trimBStart} /></label>
        <label>end <input type="number" step="0.1" bind:value={trimBEnd} /></label>
      </div>
      <div class="group">
        <h4>Overlay</h4>
        <label>scale <input type="range" min="0.15" max="0.6" step="0.01" bind:value={overlayScale} /></label>
        <label>opacity <input type="range" min="0" max="1" step="0.01" bind:value={overlayOpacity} /></label>
      </div>
      <div class="group">
        <label>Text <input type="text" bind:value={text} /></label>
        <label>Volume <input type="range" min="0" max="1" step="0.01" bind:value={volume} /></label>
      </div>
      <div class="group">
        <button onclick={() => runExport('libx264')}>Export libx264</button>
        <button onclick={() => runExport('h264_vaapi')}>Export h264_vaapi</button>
        <button onclick={openUserVideo}>Open user video</button>
        {#if userMode}<button onclick={() => userMode = false}>Back to demo</button>{/if}
      </div>
      <div class="status">{exportStatus}</div>
      <pre class="stderr">{exportStderr}</pre>
    </div>
  </div>
  <div class="timeline">
    <div class="strip">Timeline: A ({trimAStart}-{trimAEnd}) → xfade → B ({trimBStart}-{trimBEnd}) + PiP overlay + text</div>
  </div>
</div>

<style>
  .app { background:#0b0d10; color:#e6e6e6; height:100vh; display:flex; flex-direction:column; font-family:system-ui,sans-serif; }
  header { padding:8px 12px; background:#14181d; border-bottom:1px solid #222; }
  .main { display:flex; flex:1; overflow:hidden; }
  .preview { flex:1; display:flex; flex-direction:column; padding:12px; gap:8px; }
  canvas { width:100%; max-width:960px; aspect-ratio:16/9; background:#000; border:1px solid #333; }
  .stats { display:flex; flex-wrap:wrap; gap:12px; font-size:12px; color:#9aa; }
  .controls { width:320px; padding:12px; border-left:1px solid #222; overflow:auto; display:flex; flex-direction:column; gap:10px; }
  .row { display:flex; gap:8px; align-items:center; }
  .row input { flex:1; }
  .group { background:#14181d; padding:8px; border-radius:6px; display:flex; flex-direction:column; gap:4px; }
  .group h4 { margin:0 0 4px; font-size:13px; }
  label { display:flex; align-items:center; gap:6px; font-size:12px; }
  label input { flex:1; }
  button { background:#2a313a; color:#fff; border:1px solid #3a4450; padding:6px 10px; border-radius:4px; cursor:pointer; }
  button:hover { background:#3a4450; }
  .status { font-size:12px; color:#8cf; }
  .stderr { font-size:10px; color:#f88; max-height:160px; overflow:auto; white-space:pre-wrap; }
  .timeline { padding:8px 12px; background:#14181d; border-top:1px solid #222; font-size:12px; }
</style>
