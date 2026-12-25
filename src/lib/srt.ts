// Pure SRT subtitle parser. No DOM or Node dependencies.
// Handles BOM, CRLF, multi-line cues, HTML tags, overlapping cues and malformed blocks.

export interface SrtCue {
  index: number;
  start: number;
  end: number;
  text: string;
}

export interface SrtParseResult {
  cues: SrtCue[];
  /** Blocks that were malformed, empty, or dropped. */
  skipped: number;
  /** Cues that overlapped a previous cue (clamped when possible). */
  overlapping: number;
}

const EPS = 1e-6;
export const SRT_MIN_CUE_DURATION = 0.1;

/** Parses `HH:MM:SS,mmm` (or `.mmm`) into seconds. Returns null when invalid. */
export function parseSrtTime(value: string): number | null {
  const m = /^\s*(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})\s*$/.exec(value);
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  const seconds = Number(m[3]);
  const ms = Number(m[4].padEnd(3, '0'));
  if (minutes >= 60 || seconds >= 60) return null;
  const total = hours * 3600 + minutes * 60 + seconds + ms / 1000;
  return Number.isFinite(total) ? total : null;
}

/** Removes HTML-like tags (<i>, <font ...>, <b>, ...) and decodes common entities. */
export function stripHtmlTags(text: string): string {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&');
}

export function parseSrt(input: string): SrtParseResult {
  const source = typeof input === 'string' ? input : '';
  const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);

  const raw: SrtCue[] = [];
  let skipped = 0;
  let sequence = 0;

  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.replace(/\s+$/, ''));
    let cursor = 0;
    let declaredIndex = 0;
    if (lines.length > 1 && /^\d+$/.test(lines[0].trim())) {
      declaredIndex = Number(lines[0].trim());
      cursor = 1;
    }
    const arrowLine = lines[cursor] ?? '';
    const arrowIdx = arrowLine.indexOf('-->');
    if (arrowIdx < 0) {
      skipped += 1;
      continue;
    }
    const left = arrowLine.slice(0, arrowIdx).trim();
    const rightFull = arrowLine.slice(arrowIdx + 3).trim();
    const right = rightFull.split(/\s+/)[0] ?? '';
    const start = parseSrtTime(left);
    const end = parseSrtTime(right);
    if (start === null || end === null || end <= start + EPS) {
      skipped += 1;
      continue;
    }
    const textLines = lines
      .slice(cursor + 1)
      .map((l) => stripHtmlTags(l).trim())
      .filter((l, i, arr) => l.length > 0 || (i > 0 && i < arr.length - 1));
    const text = textLines.join('\n').trim();
    if (!text) {
      skipped += 1;
      continue;
    }
    sequence += 1;
    raw.push({ index: declaredIndex > 0 ? declaredIndex : sequence, start, end, text });
  }

  // Sort by start (stable) and resolve overlaps by clamping the later cue start.
  const sorted = raw
    .map((cue, order) => ({ cue, order }))
    .sort((a, b) => a.cue.start - b.cue.start || a.order - b.order)
    .map((x) => x.cue);

  const cues: SrtCue[] = [];
  let overlapping = 0;
  let prevEnd = 0;
  for (const cue of sorted) {
    let start = cue.start;
    if (start < prevEnd - EPS) {
      overlapping += 1;
      start = prevEnd;
      if (cue.end - start < SRT_MIN_CUE_DURATION - EPS) {
        skipped += 1;
        continue;
      }
    }
    cues.push({ ...cue, start, end: cue.end });
    prevEnd = Math.max(prevEnd, cue.end);
  }

  return { cues, skipped, overlapping };
}
