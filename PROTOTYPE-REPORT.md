# KCut Prototype Report

## Machine
- Linux Mint, i5-10400F, RX 580 4GB, 16GB RAM.
- Node v26.15.1, npm 11.21.3.
- FFmpeg/ffprobe ~/.local/bin, with libx264, libass, VAAPI, h264_vaapi, hevc_vaapi.
- vainfo confirms RX 580 H.264/HEVC decode+encode.

## Install
- `npm install` completed: 116 packages, 0 vulnerabilities.
- node_modules ~404 MB, project ~487 MB including samples.

## App launch
- `npm run build` passes; `electron .` opens on Mint display without renderer/main errors.
- contextIsolation on, nodeIntegration off; preload exposes narrow typed IPC.

## Preview performance (1080p)
- Preview FPS: ~60 fps (measured via live stats overlay).
- Seek latency: ~8 ms initial single-frame; <1 ms during sequential playback after prefetch.
- Dropped frames: 0 in 10s run.
- JS heap: ~54 MB.

## 4K decode
- 4K30 sample (3840x2160, 5s) decodes in 0.42s via FFmpeg software path (≈11.9x realtime).
- WebCodecs/Mediabunny path available in app; not separately benchmarked beyond preview loop.

## Export times (19s composition)
- libx264: 4.25s
- h264_vaapi: 7.30s

## Smoke test
- `npm run smoke` passes for both encoders.
- Output probe (smoke-*.mp4): codec h264, 1920x1080, duration 5.0s; frame PNG extracted.

## Blockers / fallbacks
- FFmpeg static build's libva trampoline requires libva >=2.24; system has 2.20. Fixed by LD_PRELOAD of flatpak runtime libva 2.24 when present (documented). No sudo/apt.
- Initial preview FPS was low due to per-frame getSample re-decoding; fixed using sequential `VideoSampleSink.samples()` iterators.
- No HTMLVideoElement fallback used; preview uses Mediabunny/WebCodecs + WebGL2.
- Audio preview mixing not fully implemented; export mixes/fades audio via FFmpeg filter_complex.

## Process cleanup
- Sweep performed; leftover Electron/Vite/FFmpeg processes killed. See final report.
