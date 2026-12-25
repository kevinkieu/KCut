import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const FFMPEG = process.env.KCUT_FFMPEG || `${process.env.HOME}/.local/bin/ffmpeg`;
const FFPROBE = FFMPEG.replace(/ffmpeg$/, 'ffprobe');
// Work around ffmpeg static build's libva trampoline requiring libva >=2.24 on this Mint install.
import { existsSync as _ex } from 'node:fs';
const _flatVa = '/var/lib/flatpak/runtime/org.freedesktop.Platform/x86_64/26.08/55c0997eecae4eeeb6701b6f95c830388eee17280bb4d9e48f5e50368200188b/files/lib/x86_64-linux-gnu/libva.so.2';
if (_ex(_flatVa)) process.env.LD_PRELOAD = _flatVa + (process.env.LD_PRELOAD ? ' ' + process.env.LD_PRELOAD : '');
const root = process.cwd();
const samples = path.join(root, 'samples');
const outDir = path.join(root, 'samples');

// generate samples
const gen = spawnSync(process.execPath, [path.join(root, 'scripts', 'generate-samples.mjs')], { stdio: 'inherit' });
if (gen.status !== 0) { console.error('sample generation failed'); process.exit(1); }

const mainA = path.join(samples, 'main-a.mp4');
const mainB = path.join(samples, 'main-b.mp4');
const overlay = path.join(samples, 'overlay.mp4');

function runFfmpeg(args) {
  console.log('>>', FFMPEG, args.join(' '));
  const r = spawnSync(FFMPEG, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0) {
    console.error('FFmpeg failed status', r.status);
    console.error(r.stderr?.toString().slice(-2000));
    process.exit(1);
  }
  return r;
}

function ffprobe(file) {
  const r = spawnSync(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], { encoding: 'utf8' });
  if (r.status !== 0) { console.error('ffprobe failed', r.stderr); process.exit(1); }
  return JSON.parse(r.stdout);
}

const aDur = 3, bDur = 3, xfade = 1, total = aDur + bDur - xfade;
const width = 1920, height = 1080, fps = 30;
const pipW = Math.round(width * 0.32), pipH = Math.round(height * 0.32);

for (const encoder of ['libx264', 'h264_vaapi']) {
  const out = path.join(samples, `smoke-${encoder}.mp4`);
  const args = ['-y',
    '-ss','0','-t',String(aDur),'-i',mainA,
    '-ss','0','-t',String(bDur),'-i',mainB,
    '-ss','0','-t',String(total+1),'-i',overlay,
  ];
  const fcLines = [
    `[0:v]scale=${width}:${height},setsar=1,fps=${fps},format=yuv420p[v0]`,
    `[1:v]scale=${width}:${height},setsar=1,fps=${fps},format=yuv420p[v1]`,
    `[2:v]scale=${pipW}:${pipH},setsar=1,fps=${fps},format=yuva420p[pip]`,
    `[v0][v1]xfade=transition=fade:duration=${xfade}:offset=${aDur-xfade}[vxf]`,
    `[vxf][pip]overlay=W-w-20:20:enable='between(t,0,${total})'[vov]`,
    `[vov]drawtext=text='KCut Smoke':fontsize=48:fontcolor=white:x=(w-text_w)/2:y=h-80:box=1:boxcolor=black@0.5:boxborderw=10[vtext]`,
  ];
  if (encoder === 'h264_vaapi') fcLines.push(`[vtext]format=nv12,hwupload[vout]`);
  else fcLines.push(`[vtext]null[vout]`);
  fcLines.push(`[0:a]atrim=start=0,asetpts=PTS-STARTPTS,afade=t=out:st=${aDur-xfade}:d=${xfade}[a0]`);
  fcLines.push(`[1:a]atrim=start=0,asetpts=PTS-STARTPTS,adelay=${Math.round((aDur-xfade)*1000)}|${Math.round((aDur-xfade)*1000)},afade=t=in:st=0:d=${xfade}[a1]`);
  fcLines.push(`[a0][a1]amix=inputs=2:duration=longest:dropout_transition=0,alimiter=limit=0.95[aout]`);
  args.push('-filter_complex', fcLines.join(';'));
  args.push('-map','[vout]','-map','[aout]');
  if (encoder === 'h264_vaapi') {
    args.push('-vaapi_device','/dev/dri/renderD128','-c:v','h264_vaapi');
  } else {
    args.push('-c:v','libx264','-preset','medium','-crf','20');
  }
  args.push('-c:a','aac','-b:a','128k','-r',String(fps),'-t',String(total), out);
  runFfmpeg(args);

  // verify
  const info = ffprobe(out);
  const vstream = info.streams.find(s => s.codec_type === 'video');
  const astream = info.streams.find(s => s.codec_type === 'audio');
  console.log(encoder, vstream.codec_name, vstream.width, 'x', vstream.height, 'dur=', info.format.duration);
  if (vstream.codec_name !== 'h264') { console.error('codec mismatch', vstream.codec_name); process.exit(1); }
  if (vstream.width !== width || vstream.height !== height) { console.error('resolution mismatch'); process.exit(1); }
  const dur = Number(info.format.duration);
  if (!(dur > total - 1 && dur < total + 1)) { console.error('duration mismatch', dur); process.exit(1); }
  // extract frame
  const png = path.join(samples, `smoke-${encoder}-frame.png`);
  runFfmpeg(['-y','-i',out,'-frames:v','1',png]);
  if (!existsSync(png)) { console.error('frame png missing'); process.exit(1); }
  console.log(encoder, 'OK ->', out);
}

// 4K decode benchmark: decode with ffmpeg hw? just probe
const fourk = path.join(samples, '4k.mp4');
const info4 = ffprobe(fourk);
console.log('4k', info4.streams[0].width, 'x', info4.streams[0].height, info4.format.duration);

console.log('SMOKE OK');
