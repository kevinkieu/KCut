import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';

const FFMPEG = process.env.KCUT_FFMPEG || `${process.env.HOME}/.local/bin/ffmpeg`;
const dir = path.resolve(process.cwd(), 'samples');
mkdirSync(dir, { recursive: true });

const jobs = [
  { out: 'main-a.mp4', args: ['-y','-f','lavfi','-i','testsrc2=size=1920x1080:rate=30','-f','lavfi','-i','sine=frequency=440:sample_rate=48000','-t','10','-c:v','libx264','-preset','ultrafast','-crf','18','-c:a','aac','-b:a','128k','-shortest', path.join(dir,'main-a.mp4')] },
  { out: 'main-b.mp4', args: ['-y','-f','lavfi','-i','smptebars=size=1920x1080:rate=30','-f','lavfi','-i','sine=frequency=660:sample_rate=48000','-t','10','-c:v','libx264','-preset','ultrafast','-crf','18','-c:a','aac','-b:a','128k','-shortest', path.join(dir,'main-b.mp4')] },
  { out: 'overlay.mp4', args: ['-y','-f','lavfi','-i','color=c=0x00aa66:size=1280x720:rate=30','-f','lavfi','-i','sine=frequency=880:sample_rate=48000','-t','10','-c:v','libx264','-preset','ultrafast','-crf','18','-c:a','aac','-b:a','128k','-shortest', path.join(dir,'overlay.mp4')] },
  { out: '4k.mp4', args: ['-y','-f','lavfi','-i','testsrc2=size=3840x2160:rate=30','-t','5','-an','-c:v','libx264','-preset','ultrafast','-crf','28', path.join(dir,'4k.mp4')] },
];

for (const j of jobs) {
  const outPath = path.join(dir, j.out);
  if (existsSync(outPath)) { console.log('reuse', j.out); continue; }
  console.log('generating', j.out);
  const r = spawnSync(FFMPEG, j.args, { stdio: 'inherit' });
  if (r.status !== 0) { console.error('FAILED', j.out); process.exit(1); }
}
console.log('samples ready in', dir);
