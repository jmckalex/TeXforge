/**
 * Download and Open, the parts without Electron (main/update-fetch.ts downloads and runs the
 * checks, main/updates.ts offers it and shows what happens): which disk image, under which name
 * (`reservePart`, `finishPart`), what the network lock lets through while it downloads, and how a
 * download is judged before it is opened.
 *
 * - Only on a Mac (`canDownload`): there are no releases for Windows or Linux yet, so there the
 *   offer stays the release page.
 * - The image is the one for the machine, not for the running copy (`macMachine`): Apple silicon
 *   gets arm64 even when this copy is the Intel build under Rosetta.
 * - The asset must be named exactly `TeXforge-<version>-<machine>.dmg`, at exactly the address
 *   GitHub gives a release's files, with a size and a SHA-256 digest (`chooseAsset`). Nothing
 *   else is downloaded.
 * - It is saved in the Downloads folder as a browser would save it (`uniqueName`: ` (1)` when
 *   the name is taken), written to `<name>.part` first, and given its name only when every check
 *   has passed.
 * - The checks: the size and the SHA-256 against GitHub's answer (which came over TLS from
 *   api.github.com); then Gatekeeper's verdict on the image ("Notarized Developer ID") and the
 *   image's Team Identifier against the running app's own (`judgeSignature`). Team identifiers
 *   are compared here and nowhere kept, written or shown.
 */

import { existsSync } from 'node:fs';
import { link, open, rename, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';

import { RELEASES_API, RELEASES_PAGE, type ReleaseAsset } from './update-check.ts';

// ---------------------------------------------------------------- where and which

/** Download and Open is offered on a Mac only; elsewhere the offer is the release page. */
export function canDownload(platform: string): boolean {
  return platform === 'darwin';
}

export type Machine = 'arm64' | 'x64';

/**
 * What the Mac is, from `process.arch` and two sysctl values (null when sysctl has no such
 * name): `hw.optional.arm64` is 1 on Apple silicon, and `sysctl.proc_translated` is 1 for a
 * process under Rosetta. `process.arch` alone says x64 for the Intel build under Rosetta.
 */
export function macMachine(f: { arch: string; optionalArm64: string | null; procTranslated: string | null }): Machine {
  if (f.arch === 'arm64') return 'arm64';
  if (f.optionalArm64?.trim() === '1' || f.procTranslated?.trim() === '1') return 'arm64';
  return 'x64';
}

/** The name of a release's disk image for a machine. */
export function imageName(version: string, machine: Machine): string {
  return `TeXforge-${version}-${machine}.dmg`;
}

/** A disk image this large is not TeXforge's (they are about 130 MB). */
export const MAX_IMAGE_BYTES = 2 * 1024 ** 3;

/** A tag as TeXforge's releases have them (`v0.7.2`): safe in a path as it stands. */
const SAFE_TAG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** `sha256:<64 hex digits>` as GitHub gives it; the digits in lower case, or null. */
export function parseDigest(digest: string | null | undefined): string | null {
  const m = typeof digest === 'string' ? /^sha256:([0-9a-fA-F]{64})$/.exec(digest.trim()) : null;
  return m ? m[1]!.toLowerCase() : null;
}

/** Whether a SHA-256 computed (hex) is the one expected (hex, as `parseDigest` gives it). */
export function digestMatches(expected: string, actual: string): boolean {
  return /^[0-9a-f]{64}$/.test(expected) && expected === actual.toLowerCase();
}

/** Why a release offers nothing to download. */
export type NoImageWhy = 'no-asset' | 'no-digest' | 'bad-size';

export interface ChosenImage {
  /** `TeXforge-<version>-<machine>.dmg`. */
  name: string;
  /** GitHub's `browser_download_url`, on github.com; GitHub redirects it to its asset host. */
  url: string;
  size: number;
  /** The SHA-256 GitHub gives, in lower-case hex. */
  sha256: string;
  version: string;
}

export type ImageChoice = ({ kind: 'image' } & ChosenImage) | { kind: 'none'; why: NoImageWhy; name: string };

/**
 * The disk image to download for this machine: the asset named exactly `imageName(version,
 * machine)`, whose address is exactly `<releases>/download/<tag>/<name>`, with a size and a
 * SHA-256 digest. Anything else: none, and why.
 */
export function chooseAsset(release: { version: string; tag: string; assets: readonly ReleaseAsset[] }, machine: Machine): ImageChoice {
  const name = imageName(release.version, machine);
  const asset = release.assets.find((a) => a.name === name);
  if (!asset || !SAFE_TAG.test(release.tag) || asset.url !== `${RELEASES_PAGE}/download/${release.tag}/${name}`) return { kind: 'none', why: 'no-asset', name };
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_IMAGE_BYTES) return { kind: 'none', why: 'bad-size', name };
  const sha256 = parseDigest(asset.digest);
  if (!sha256) return { kind: 'none', why: 'no-digest', name };
  return { kind: 'image', name, url: asset.url, size: asset.size, sha256, version: release.version };
}

// ---------------------------------------------------------------- the file

/** The suffix of the file being written; it gets its name only when every check has passed. */
export const PART = '.part';

/**
 * The name a browser would give a download whose name is taken: `name (1).dmg`, `name (2).dmg`…
 * `taken` says whether a name is in use (the caller counts `<name>.part` as using it too).
 */
export function uniqueName(name: string, taken: (n: string) => boolean): string {
  if (!taken(name)) return name;
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let i = 1; i < 10_000; i++) {
    const n = `${stem} (${i})${ext}`;
    if (!taken(n)) return n;
  }
  throw new Error('no free name for the download');
}

export interface Reserved {
  /** The name asked for (`TeXforge-0.7.2-arm64.dmg`). */
  base: string;
  /** The name the image will have in the folder (`TeXforge-0.7.2-arm64 (1).dmg`). */
  name: string;
  /** `<folder>/<name>.part`, created empty and held open. */
  part: string;
  handle: FileHandle;
}

const isTaken = (dir: string) => (n: string): boolean => existsSync(path.join(dir, n)) || existsSync(path.join(dir, n + PART));

/** Create `<name>.part` in `dir` under the first name that neither it nor its `.part` has. */
export async function reservePart(dir: string, name: string): Promise<Reserved> {
  for (let tries = 0; tries < 20; tries++) {
    const chosen = uniqueName(name, isTaken(dir));
    const part = path.join(dir, chosen + PART);
    try {
      const handle = await open(part, 'wx', 0o644);
      return { base: name, name: chosen, part, handle };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  throw new Error('no free name for the download');
}

/**
 * Give the checked `.part` its name: a hard link, which never replaces a file (a name taken in the
 * meantime gets the next free one), then the `.part` removed. The full path given.
 */
export async function finishPart(dir: string, r: Pick<Reserved, 'base' | 'name' | 'part'>): Promise<string> {
  // a name is taken by a file of its own, or by another download's `.part` (not this one's)
  const taken = (n: string): boolean => existsSync(path.join(dir, n)) || (path.join(dir, n + PART) !== r.part && existsSync(path.join(dir, n + PART)));
  let name = r.name;
  for (let tries = 0; tries < 20; tries++) {
    const final = path.join(dir, name);
    try {
      await link(r.part, final);
      await unlink(r.part).catch(() => undefined);
      return final;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') {
        name = uniqueName(r.base, taken);
        continue;
      }
      // a volume without hard links: a rename, the name checked just before
      if (code === 'EPERM' || code === 'ENOTSUP' || code === 'EXDEV' || code === 'ENOSYS') {
        if (taken(name)) {
          name = uniqueName(r.base, taken);
          continue;
        }
        await rename(r.part, final);
        return final;
      }
      throw err;
    }
  }
  throw new Error('no free name for the download');
}

// ---------------------------------------------------------------- the network lock

/**
 * GitHub's hosts for release files, to which a release's `browser_download_url` on github.com
 * redirects (release-assets.githubusercontent.com in December 2026; objects.githubusercontent.com
 * before).
 */
export const ASSET_ORIGINS: readonly string[] = ['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com'];

/** At most this many redirects from the asset's address (GitHub makes one). */
export const MAX_REDIRECTS = 3;

/** What one download may reach: its own address, and what that redirects to on `origins`. */
export interface DownloadRoute {
  start: string;
  origins: readonly string[];
}

/** Whether a redirect target is one the download may follow: https (or as the origin says), on one of `origins`, with no user or password. */
export function redirectAllowed(url: string, origins: readonly string[]): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  return u.username === '' && u.password === '' && (u.protocol === 'https:' || u.protocol === 'http:') && origins.includes(u.origin);
}

/**
 * The lock on the update session's requests (main/updates.ts installs it as the session's
 * `onBeforeRequest`): a GET of GitHub's latest release, which the check asks for; and, only
 * while a download the user started runs, that download's own address and the redirects it may
 * follow. Everything else is refused.
 */
export class UpdateNetworkLock {
  readonly #routes = new Set<DownloadRoute>();

  allows(url: string, method: string): boolean {
    if (method !== 'GET') return false;
    if (url === RELEASES_API) return true;
    for (const r of this.#routes) if (url === r.start || redirectAllowed(url, r.origins)) return true;
    return false;
  }

  /** Let one download through until the function returned is called. */
  open(route: DownloadRoute): () => void {
    const r = { start: route.start, origins: [...route.origins] };
    this.#routes.add(r);
    return () => void this.#routes.delete(r);
  }
}

// ---------------------------------------------------------------- the signature

/** A code signature's team, as `codesign -dv` shows it: signed by a team, not by one (unsigned or ad hoc), or not readable. */
export type TeamFact = { kind: 'team'; team: string } | { kind: 'unsigned' } | { kind: 'error' };

/** Gatekeeper's verdict (`spctl -a -t open --context context:primary-signature -v`). */
export interface Assessment {
  accepted: boolean;
  /** Its `source=` line is "Notarized Developer ID". */
  notarized: boolean;
}

/**
 * `codesign -dv --verbose=2`'s exit code and what it wrote (stderr): the Team Identifier, if a
 * team signed it. The value is for comparing only: never written anywhere.
 */
export function readTeam(code: number | null, stderr: string): TeamFact {
  if (code !== 0) return /code object is not signed at all/.test(stderr) ? { kind: 'unsigned' } : { kind: 'error' };
  const m = /^TeamIdentifier=(.*)$/m.exec(stderr);
  if (!m) return { kind: 'unsigned' };
  const team = m[1]!.trim();
  if (team === '' || team === 'not set') return { kind: 'unsigned' };
  return /^[A-Z0-9]{10}$/.test(team) ? { kind: 'team', team } : { kind: 'error' };
}

/** spctl's exit code and stderr: accepted, and as notarised. */
export function readAssessment(code: number | null, stderr: string): Assessment {
  const accepted = code === 0 && /: accepted$/m.test(stderr);
  return { accepted, notarized: accepted && /^source=Notarized Developer ID$/m.test(stderr) };
}

/** Which check refused a download. */
export type CheckFailure = 'size' | 'digest' | 'notarization' | 'team' | 'signature';

export type SignatureVerdict = { ok: true; skipped: boolean } | { ok: false; failed: Extract<CheckFailure, 'notarization' | 'team' | 'signature'> };

/**
 * The image's signature judged: skipped only when the running app itself is not signed by a team
 * (a development build); otherwise Gatekeeper must accept the image as notarised and the image's
 * team must be the running app's. Facts are asked for lazily, in that order, so that an unsigned
 * running app runs nothing on the image.
 */
export async function judgeSignature(facts: { running(): Promise<TeamFact>; assess(): Promise<Assessment>; image(): Promise<TeamFact> }): Promise<SignatureVerdict> {
  const running = await facts.running();
  if (running.kind === 'unsigned') return { ok: true, skipped: true };
  if (running.kind === 'error') return { ok: false, failed: 'signature' };
  const a = await facts.assess();
  if (!a.accepted || !a.notarized) return { ok: false, failed: 'notarization' };
  const image = await facts.image();
  if (image.kind === 'error') return { ok: false, failed: 'signature' };
  if (image.kind !== 'team' || image.team !== running.team) return { ok: false, failed: 'team' };
  return { ok: true, skipped: false };
}

/** The app bundle a Mac executable is in (`…/TeXforge.app/Contents/MacOS/TeXforge`), or null. */
export function bundleOf(execPath: string): string | null {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  return m ? m[1]! : null;
}

// ---------------------------------------------------------------- what is said

/** Why a download did not end in an opened image (each is said in `failureWords`). */
export type DownloadFailure =
  | NoImageWhy
  | CheckFailure
  | 'network'
  | 'status'
  | 'redirect'
  | 'stalled'
  | 'disk';

/** What a notice says when a download fails: the reason, in the user's words. */
export function failureWords(why: DownloadFailure, name: string): string {
  switch (why) {
    case 'no-asset':
      return `The release has no disk image for this Mac (${name}).`;
    case 'no-digest':
      return 'GitHub gives no checksum for the disk image, so TeXforge cannot check a download of it.';
    case 'bad-size':
      return 'GitHub gives no proper size for the disk image.';
    case 'size':
      return 'The download is not the size GitHub gives for the disk image.';
    case 'digest':
      return 'The download’s checksum is not the one GitHub gives for the disk image.';
    case 'notarization':
      return 'macOS does not accept the disk image as signed by an identified developer and notarised by Apple.';
    case 'team':
      return 'The disk image is not signed by the developer who signed this copy of TeXforge.';
    case 'signature':
      return 'TeXforge could not read the disk image’s signature, or its own.';
    case 'network':
      return 'The connection to GitHub failed.';
    case 'status':
      return 'GitHub did not send the file.';
    case 'redirect':
      return 'GitHub sent the download to an address TeXforge does not expect.';
    case 'stalled':
      return 'The download stopped: nothing came for a minute.';
    case 'disk':
      return 'The file could not be written in your Downloads folder.';
  }
}

/** Whether a failure came after anything was saved (so the notice says the file was deleted). */
export function deletedAfter(why: DownloadFailure): boolean {
  return !['no-asset', 'no-digest', 'bad-size'].includes(why);
}

/**
 * The `com.apple.quarantine` value a browser gives a file it downloads: flags 0083 (downloaded,
 * to be checked by Gatekeeper), the time in hexadecimal seconds, the program, and an identifier.
 * With it, macOS checks the new TeXforge when it is first opened (Apple's notarisation ticket and
 * its malware scan) and asks once, as for a download in a browser; without it, macOS takes the
 * image for a file made on this Mac and checks nothing.
 */
export function quarantineValue(now: Date, id: string, agent = 'TeXforge'): string {
  const secs = Math.floor(now.getTime() / 1000).toString(16).toUpperCase().padStart(8, '0');
  return `0083;${secs};${agent};${id.toUpperCase()}`;
}
