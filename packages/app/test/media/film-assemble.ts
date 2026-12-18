/**
 * The web page's film and its poster from the frames film.ts recorded, in real time.
 *
 *   node packages/app/test/media/film-assemble.ts <work-dir> <typing.mp4> <typing-poster.jpg>
 *
 * Each frame of <work-dir>/film is shown for as long as it was on screen: until the next frame's
 * capture time (frames.json), through ffmpeg's concat demuxer, then sampled at 30 fps. H.264 at
 * CRF 23 (x264's slow preset), yuv420p in TV range (the frames are full-range JPEGs), the index at the front for streaming (+faststart), no
 * audio: as the page's earlier films. The poster is the last frame. Needs ffmpeg on the PATH.
 */

import { execFileSync } from 'node:child_process';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [work, film, poster] = process.argv.slice(2).map((a) => path.resolve(a));
if (!work || !film || !poster) throw new Error('usage: film-assemble.ts <work-dir> <typing.mp4> <typing-poster.jpg>');
const dir = path.join(work, 'film');
const { frames } = JSON.parse(await readFile(path.join(dir, 'frames.json'), 'utf8')) as { frames: Array<{ file: string; t: number }> };
if (frames.length < 2) throw new Error(`${dir}: ${frames.length} frames`);

const lines: string[] = [];
for (let i = 0; i < frames.length; i++) {
  const f = frames[i]!;
  lines.push(`file '${f.file}'`);
  // the last frame for a second, so that the film ends on it
  const until = i + 1 < frames.length ? frames[i + 1]!.t : f.t + 1;
  lines.push(`duration ${Math.max(0, until - f.t).toFixed(6)}`);
}
// the concat demuxer takes the last entry's duration only if the file is named again
lines.push(`file '${frames.at(-1)!.file}'`);
const list = path.join(dir, 'concat.txt');
await writeFile(list, `${lines.join('\n')}\n`);

execFileSync(
  'ffmpeg',
  ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'fps=30,scale=in_range=pc:out_range=tv,format=yuv420p', '-c:v', 'libx264', '-preset', 'slow', '-crf', '23', '-an', '-movflags', '+faststart', film],
  { stdio: 'inherit' },
);
await copyFile(path.join(dir, frames.at(-1)!.file), poster);
const seconds = frames.at(-1)!.t + 1 - frames[0]!.t;
console.log(`${path.basename(film)}: ${frames.length} frames, ${seconds.toFixed(1)} s; poster ${path.basename(poster)}`);
