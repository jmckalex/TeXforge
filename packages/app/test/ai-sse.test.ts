/**
 * Server-sent events (main/ai/sse.ts): the data of each event, however the bytes are cut.
 */

import { describe, expect, test } from 'vitest';

import { AiError } from '../src/main/ai/backend.ts';
import { sseData } from '../src/main/ai/sse.ts';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

function streamOf(chunks: readonly Uint8Array[], cancelled?: () => void): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(c) {
      const chunk = chunks[i++];
      if (chunk) c.enqueue(chunk);
      else c.close();
    },
    cancel: cancelled,
  });
}

async function all(chunks: readonly Uint8Array[]): Promise<string[]> {
  const out: string[] = [];
  for await (const data of sseData(streamOf(chunks))) out.push(data);
  return out;
}

describe('events', () => {
  test('several data lines make one event; comments, other fields and empty events are skipped', async () => {
    const text = ': keep-alive\n\nevent: x\nid: 1\nretry: 5\ndata: one\n\ndata: two\ndata:  three\ndata:four\n\ndata\n\ndata: \n\n\n\ndata: five\n\n';
    expect(await all([bytes(text)])).toEqual(['one', 'two\n three\nfour', 'five']);
  });

  test('lines cut anywhere, also inside a character, ending in LF, CRLF or CR', async () => {
    const whole = bytes('data: {"t":"é𝑥한"}\r\n\r\ndata: a\r\ndata: b\r\n\r\ndata: c\r\rdata: d\n\n');
    const events = ['{"t":"é𝑥한"}', 'a\nb', 'c', 'd'];
    expect(await all([whole])).toEqual(events);
    for (let i = 1; i < whole.length; i++) expect(await all([whole.subarray(0, i), whole.subarray(i)]), `cut at ${i}`).toEqual(events);
    expect(await all(Array.from(whole, (b) => Uint8Array.of(b)))).toEqual(events);
    expect(await all(Array.from(whole, (b) => [Uint8Array.of(b), new Uint8Array(0)]).flat())).toEqual(events);
  });

  test('[DONE] is the last event', async () => {
    expect(await all([bytes('data: 1\n\ndata: [DONE]\n\ndata: 2\n\n')])).toEqual(['1', '[DONE]']);
  });

  test('an event the stream ends in the middle of is not given', async () => {
    expect(await all([bytes('data: 1\n\ndata: 2\n')])).toEqual(['1']);
    expect(await all([bytes('data: 1\n\ndata: 2')])).toEqual(['1']);
  });

  test('an event may have at most 8 MB', async () => {
    const mb = 1 << 20;
    const long = bytes(`data: ${'x'.repeat(9 * mb)}\n\n`);
    await expect(all([long])).rejects.toThrow(AiError);
    await expect(all([long])).rejects.toThrow('8 MB');
    // in many pieces and many lines; a line that never ends
    const line = bytes(`data: ${'한'.repeat(mb)}\n`); // 3 MB of UTF-8
    await expect(all([line, line, line])).rejects.toThrow('8 MB');
    const comment = bytes(`: ${'x'.repeat(mb)}`);
    await expect(all(Array.from({ length: 9 }, () => comment))).rejects.toThrow('8 MB');
    // many events, and many comments, are not one event
    const event = bytes(`data: ${'x'.repeat(5 * mb)}\n\n: ${'y'.repeat(5 * mb)}\n`);
    expect(await all([event, event])).toHaveLength(2);
  });

  test('a reader that stops early closes the stream', async () => {
    let cancelled = false;
    const stream = streamOf([bytes('data: 1\n\n'), bytes('data: 2\n\n')], () => (cancelled = true));
    for await (const data of sseData(stream)) {
      expect(data).toBe('1');
      break;
    }
    expect(cancelled).toBe(true);
  });
});
