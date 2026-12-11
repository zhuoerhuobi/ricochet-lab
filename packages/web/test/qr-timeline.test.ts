import { afterEach, describe, expect, it, vi } from 'vitest';
import qrcode from 'qrcode-generator';
import type { GameEvent } from '@ricochet/shared';
import { challengeUrl, copyText, qrPoster, recoveryToken, recoveryUrl } from '../src/lib/qr';
import { leadIn, markers, roundNumber, roundResult, timeLabel } from '../src/lib/timeline';

afterEach(() => vi.unstubAllGlobals());
describe('portable QR cards and clipboard', () => {
  const origin = 'https://arena.example:4173';
  it('encodes arbitrary tank IDs into a single challenge path segment', () => {
    expect(challengeUrl(origin, 'A/车?#')).toBe(origin + '/challenge/A%2F%E8%BD%A6%3F%23');
  });
  it('round-trips raw, absolute and relative private recovery links', () => {
    const token = 'abc_De-f7',
      url = recoveryUrl(origin, token);
    expect(url).toBe(origin + '/workshop?recover=' + token);
    for (const value of [url, '  ' + token + '\n', url.slice(origin.length)])
      expect(recoveryToken(value)).toBe(token);
  });
  it.each(['', 'two words', origin + '/challenge/id', origin + '/workshop?recover=', 'javascript:alert(1)'])(
    'rejects invalid recovery input',
    value => {
      expect(() => recoveryToken(value)).toThrow(/恢复/);
    },
  );
  it('encodes exactly the QR modules, four quiet-zone modules and an escaped title', () => {
    const url = challengeUrl(origin, 'scout'),
      { svg, dataUrl } = qrPoster(url, '<x>& "');
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const modules: string[] = [];
    for (let y = 0; y < qr.getModuleCount(); y++)
      for (let x = 0; x < qr.getModuleCount(); x++)
        if (qr.isDark(y, x)) modules.push('M' + x + ' ' + y + 'h1v1h-1z');
    expect(svg).toContain('d="' + modules.join('') + '"');
    const size = (qr.getModuleCount() + 8) * Math.floor(240 / (qr.getModuleCount() + 8));
    expect(svg).toContain('width="' + size + '" height="' + size + '" fill="white"');
    expect(svg).toContain('&lt;x&gt;&amp; &quot;');
    expect(decodeURIComponent(dataUrl.split(',')[1]!)).toBe(svg);
    expect(qrPoster(recoveryUrl(origin, 'secret'), 'pilot', true).svg).toContain('请勿转发');
  });
  it('reports whether the platform copied or the manual-copy dialog is needed', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('disabled'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(await copyText('one')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('one');
    expect(await copyText('two')).toBe(false);
    vi.stubGlobal('navigator', {});
    expect(await copyText('three')).toBe(false);
  });
});
describe('replay navigation and annotations', () => {
  it('formats tenths at the actual tick rate across minute boundaries', () => {
    expect(timeLabel(0, 60)).toBe('00:00.0');
    expect(timeLabel(3599, 60)).toBe('00:59.9');
    expect(timeLabel(3606, 60)).toBe('01:00.1');
    expect(timeLabel(45, 30)).toBe('00:01.5');
  });
  it('clamps round deep-links and defaults malformed values to one', () => {
    for (const raw of [null, '-2', '0', '1.5', 'NaN']) expect(roundNumber(raw, 5)).toBe(1);
    expect(roundNumber('002', 5)).toBe(2);
    expect(roundNumber('99', 5)).toBe(5);
  });
  it('uses a 90-tick pre-roll without seeking before the start', () => {
    expect(leadIn(32)).toBe(0);
    expect(leadIn(107)).toBe(17);
  });
  it('maps win, loss and draw relative to the chosen seat', () => {
    expect([null, 0, 2].map(w => roundResult(w, 2))).toEqual(['平', '负', '胜']);
  });
  it('preserves chronology and simultaneous markers while omitting ordinary shots', () => {
    const xy = { x: 1, y: 3, tick: 10 };
    const events: GameEvent[] = [
      { ...xy, type: 'fire', heading: 0, owner: 0, count: 1 },
      { ...xy, type: 'upgrade', target: 1, level: 2 },
      { ...xy, type: 'zone_change', cell: 4, zoneId: 'cp-2', level: 2 },
      {
        ...xy,
        tick: 50,
        type: 'hit',
        vx: 0,
        vy: 1,
        owner: 1,
        target: 0,
        reason: 'ricochet',
        bulletId: 1,
        bounces: 1,
        tankX: 0,
        tankY: 0,
        heading: 0,
      },
    ];
    expect(markers(events)).toEqual(events.slice(1));
    expect(markers([])).toEqual([]);
  });
});
