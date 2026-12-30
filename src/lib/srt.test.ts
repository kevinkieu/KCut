import { describe, expect, it } from 'vitest';
import {
  formatSrtTime,
  offsetSrtCues,
  parseSrt,
  parseSrtTime,
  serializeSrt,
  stripHtmlTags,
  textClipsToSrt,
} from './srt';

describe('parseSrtTime', () => {
  it('parses comma and dot milliseconds and rejects invalid values', () => {
    expect(parseSrtTime('00:00:01,500')).toBe(1.5);
    expect(parseSrtTime('01:02:03,004')).toBe(3723.004);
    expect(parseSrtTime('00:00:02.25')).toBe(2.25);
    expect(parseSrtTime('00:99:00,000')).toBeNull();
    expect(parseSrtTime('abc')).toBeNull();
  });
});

describe('stripHtmlTags', () => {
  it('removes tags and decodes basic entities', () => {
    expect(stripHtmlTags('<i>Xin chào</i> <font color="#ff0">bạn</font>')).toBe('Xin chào bạn');
    expect(stripHtmlTags('A &amp; B &lt;3')).toBe('A & B <3');
  });
});

describe('parseSrt', () => {
  it('parses a valid multi-line SRT file', () => {
    const srt = [
      '1',
      '00:00:01,000 --> 00:00:03,500',
      'Xin chào',
      'Việt Nam',
      '',
      '2',
      '00:00:04,000 --> 00:00:06,000',
      'Dòng hai',
      '',
    ].join('\n');
    const res = parseSrt(srt);
    expect(res.skipped).toBe(0);
    expect(res.overlapping).toBe(0);
    expect(res.cues).toHaveLength(2);
    expect(res.cues[0]).toMatchObject({ index: 1, start: 1, end: 3.5, text: 'Xin chào\nViệt Nam' });
    expect(res.cues[1]).toMatchObject({ index: 2, start: 4, end: 6, text: 'Dòng hai' });
  });

  it('handles BOM, CRLF line endings and missing index lines', () => {
    const srt =
      '\uFEFF1\r\n00:00:00,500 --> 00:00:02,000\r\nChào bạn\r\n\r\n00:00:02,500 --> 00:00:04,000\r\nHẹn gặp lại\r\n';
    const res = parseSrt(srt);
    expect(res.skipped).toBe(0);
    expect(res.cues).toHaveLength(2);
    expect(res.cues[0].text).toBe('Chào bạn');
    expect(res.cues[1].text).toBe('Hẹn gặp lại');
  });

  it('strips HTML tags such as <i> and <font>', () => {
    const srt =
      '1\n00:00:01,000 --> 00:00:02,000\n<i>Xin chào</i>\n<font color="#ff0000">Việt Nam</font>\n';
    const res = parseSrt(srt);
    expect(res.cues[0].text).toBe('Xin chào\nViệt Nam');
  });

  it('clamps overlapping cues and counts them', () => {
    const srt = [
      '1',
      '00:00:01,000 --> 00:00:04,000',
      'Cue một',
      '',
      '2',
      '00:00:02,000 --> 00:00:05,000',
      'Cue hai',
      '',
      '3',
      '00:00:02,500 --> 00:00:02,700',
      'Cue quá ngắn',
      '',
    ].join('\n');
    const res = parseSrt(srt);
    expect(res.overlapping).toBe(2);
    // Cue 2 overlaps cue 1 and is clamped to start at 4.0s.
    expect(res.cues).toHaveLength(2);
    expect(res.cues[1]).toMatchObject({ text: 'Cue hai', start: 4, end: 5 });
    // Cue 3 ends before the clamped start, so it is skipped.
    expect(res.skipped).toBe(1);
  });

  it('skips malformed blocks and empty cues with a count', () => {
    const srt = [
      'garbage without timing',
      '',
      '1',
      'not a time --> 00:00:02,000',
      'Bad timing',
      '',
      '2',
      '00:00:03,000 --> 00:00:02,000',
      'End before start',
      '',
      '3',
      '00:00:04,000 --> 00:00:05,000',
      '   ',
      '',
      '4',
      '00:00:06,000 --> 00:00:07,000',
      'Cue tốt',
      '',
    ].join('\n');
    const res = parseSrt(srt);
    expect(res.skipped).toBe(4);
    expect(res.cues).toHaveLength(1);
    expect(res.cues[0].text).toBe('Cue tốt');
  });
});

describe('SRT serialization helpers', () => {
  it('formats SRT timestamps', () => {
    expect(formatSrtTime(0)).toBe('00:00:00,000');
    expect(formatSrtTime(1.5)).toBe('00:00:01,500');
    expect(formatSrtTime(3723.004)).toBe('01:02:03,004');
    expect(formatSrtTime(-5)).toBe('00:00:00,000');
  });

  it('offsets cues by the clip start', () => {
    const cues = [{ index: 1, start: 1, end: 2.5, text: 'Xin chào' }];
    expect(offsetSrtCues(cues, 10)).toEqual([{ index: 1, start: 11, end: 12.5, text: 'Xin chào' }]);
    expect(offsetSrtCues(cues, Number.NaN)).toEqual(cues);
  });

  it('serializes cues to SRT', () => {
    expect(
      serializeSrt([
        { index: 0, start: 0, end: 1.2, text: 'Xin chào' },
        { index: 0, start: 2, end: 3, text: 'Tạm biệt' },
      ]),
    ).toBe('1\n00:00:00,000 --> 00:00:01,200\nXin chào\n\n2\n00:00:02,000 --> 00:00:03,000\nTạm biệt\n');
    expect(serializeSrt([])).toBe('');
  });

  it('builds SRT from text clips sorted by start, skipping empty/non-text', () => {
    const clips = [
      { kind: 'text', start: 5, duration: 1, text: 'Sau' },
      { kind: 'media', start: 0, duration: 4, text: 'bỏ' },
      { kind: 'text', start: 1, duration: 1, text: 'Trước' },
      { kind: 'text', start: 2, duration: 1, text: '   ' },
    ];
    expect(textClipsToSrt(clips)).toBe(
      '1\n00:00:01,000 --> 00:00:02,000\nTrước\n\n2\n00:00:05,000 --> 00:00:06,000\nSau\n',
    );
  });
});
