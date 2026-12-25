export function formatTime(seconds: number, decimals = 1): string {
  let s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const whole = Math.floor(s);
  const frac = decimals > 0 ? (s - whole).toFixed(decimals).slice(1) : '';
  return `${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}${frac}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds)) return '0.0s';
  return `${Math.max(0, seconds).toFixed(1)}s`;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function kindLabel(kind: 'video' | 'image' | 'audio'): string {
  if (kind === 'video') return 'Video';
  if (kind === 'image') return 'Hình ảnh';
  return 'Âm thanh';
}

export function trackRoleLabel(trackId: string): string {
  if (trackId === 'T1') return 'Chữ';
  if (trackId === 'V2') return 'Lớp phủ';
  if (trackId === 'V1') return 'Chính';
  if (trackId === 'A1') return 'Âm thanh';
  return '';
}
