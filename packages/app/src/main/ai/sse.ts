/**
 * Server-sent events, as far as a streamed answer needs them: the data of each event from a
 * stream of bytes, cut anywhere. Lines end in LF, CRLF or CR; several `data` lines make one
 * event; comments and other fields are skipped; `[DONE]` is the last event. An event the stream
 * ends in the middle of is dropped, as the standard says.
 */

import { AiError } from './backend.ts';

/** The most bytes one event may have. */
const MAX_EVENT_BYTES = 8 << 20;

export async function* sseData(stream: ReadableStream<Uint8Array>): AsyncGenerator<string, void, undefined> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let line = '';
  let data: string[] = [];
  // the sizes of the line and of the event's data so far, counted piece by piece
  let lineBytes = 0;
  let dataBytes = 0;
  /** The last character read was a CR: an LF that comes next belongs to it. */
  let cr = false;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return;
      let text = decoder.decode(chunk.value, { stream: true });
      if (text === '') continue; // part of a character
      if (cr && text.startsWith('\n')) text = text.slice(1);
      cr = text.endsWith('\r');
      const pieces = text.split(/\r\n|\r|\n/);
      for (const [i, piece] of pieces.entries()) {
        line += piece;
        lineBytes += Buffer.byteLength(piece);
        if (dataBytes + lineBytes > MAX_EVENT_BYTES) throw new AiError('The server’s answer has an event of more than 8 MB, which TeXforge does not read.');
        if (i === pieces.length - 1) break; // the line goes on
        if (line === '') {
          const event = data.join('\n');
          data = [];
          dataBytes = 0;
          if (event !== '') yield event;
          if (event === '[DONE]') return;
        } else if (line === 'data' || line.startsWith('data:')) {
          data.push(line.slice(line.startsWith('data: ') ? 6 : 5));
          dataBytes += lineBytes;
        }
        line = '';
        lineBytes = 0;
      }
    }
  } finally {
    // closes the connection when the reader stops early; a stream that failed has nothing to close
    await reader.cancel().catch(() => undefined);
  }
}
