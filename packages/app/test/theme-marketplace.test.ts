// The VS Code Marketplace: the request rules (HTTPS, the gallery and its asset hosts, the methods
// TeXforge uses), the client against the headless test seam, and the Electron transport against a
// stand-in for `net` and `session`. Nothing here touches the network or starts Electron.

import type { EventEmitter } from 'node:events';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMarketplace } from '../src/main/themes/marketplace.ts';
import {
  MARKETPLACE_QUERY_URL,
  extensionIdValid,
  marketplaceAllowed,
  marketplaceRedirectAllowed,
} from '../src/main/themes/marketplace-rules.ts';

interface FakeRequest extends EventEmitter {
  options: Record<string, unknown> & { method: string; url: string };
  headers: Record<string, string>;
  body: string | null;
  aborted: boolean;
}
type Lock = (details: { url: string; method: string }, callback: (answer: { cancel: boolean }) => void) => void;

const electron = vi.hoisted(() => ({
  partitions: [] as Array<{ name: string; options: unknown }>,
  requests: [] as unknown[],
  agents: [] as string[],
  spelling: [] as unknown[],
  filter: null as { urls: string[] } | null,
  lock: null as unknown,
  answer: null as ((request: never) => void) | null,
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    session: {
      fromPartition: (name: string, options: unknown) => {
        electron.partitions.push({ name, options });
        return {
          setPermissionRequestHandler: () => undefined,
          setPermissionCheckHandler: () => undefined,
          setSpellCheckerEnabled: (on: boolean) => electron.spelling.push(['on', on]),
          setSpellCheckerDictionaryDownloadURL: (url: string) => electron.spelling.push(['dictionaries', url]),
          setSpellCheckerLanguages: (languages: string[]) => electron.spelling.push(['languages', languages]),
          setUserAgent: (agent: string, languages: string) => electron.agents.push(`${agent} | ${languages}`),
          webRequest: {
            onBeforeRequest: (filter: { urls: string[] }, lock: unknown) => {
              electron.filter = filter;
              electron.lock = lock;
            },
          },
        };
      },
    },
    net: {
      request: (options: Record<string, unknown>) => {
        const request = Object.assign(new EventEmitter(), {
          options,
          headers: {} as Record<string, string>,
          body: null as string | null,
          aborted: false,
          setHeader(name: string, value: string) {
            this.headers[name] = value;
          },
          write(body: string) {
            this.body = body;
          },
          end() {
            queueMicrotask(() => electron.answer?.(this as never));
          },
          abort() {
            this.aborted = true;
          },
        });
        electron.requests.push(request);
        return request;
      },
    },
  };
});

type SeamAnswer = { status: number; body?: string | Buffer; headers?: Record<string, string> } | 'offline' | 'timeout';
type Seam = (url: string, headers: Readonly<Record<string, string>>, body?: string | null) => SeamAnswer | Promise<SeamAnswer>;
const hooks = globalThis as typeof globalThis & { texforgeMarketplaceSeam?: Seam };

afterEach(() => {
  delete hooks.texforgeMarketplaceSeam;
  electron.partitions.length = 0;
  electron.requests.length = 0;
  electron.agents.length = 0;
  electron.spelling.length = 0;
  electron.filter = null;
  electron.lock = null;
  electron.answer = null;
  vi.useRealTimers();
});

const ASSET = 'https://dracula-theme.gallerycdn.vsassets.io/extensions/dracula-theme/theme-dracula/2.25.1/package.vsix';

function galleryExtension(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    publisher: { publisherName: 'dracula-theme', displayName: 'Dracula Theme' },
    extensionName: 'theme-dracula',
    displayName: 'Dracula Theme Official',
    shortDescription: 'A dark theme.',
    statistics: [{ statisticName: 'install', value: 1234 }],
    versions: [{ version: '2.25.1', files: [] }],
    ...overrides,
  };
}

function gallery(extensions: Record<string, unknown>[]): string {
  return JSON.stringify({ results: [{ extensions }] });
}

const withPackage = (source = ASSET, number = '2.25.1'): string => gallery([galleryExtension({
  versions: [{ version: number, files: [{ assetType: 'Microsoft.VisualStudio.Services.VSIXPackage', source }] }],
})]);

type Query = { filters: Array<{ criteria: Array<{ filterType: number; value: string }>; sortBy: number }>; flags: number };

const headless = (): ReturnType<typeof createMarketplace> => createMarketplace({ version: '1.2.3', headless: true });

describe('Marketplace request rules', () => {
  it('allows the gallery query and HTTPS asset hosts', () => {
    expect(marketplaceAllowed(MARKETPLACE_QUERY_URL, 'POST')).toBe(true);
    expect(marketplaceAllowed('https://marketplace.visualstudio.com/items?itemName=dracula-theme.theme-dracula')).toBe(true);
    expect(marketplaceAllowed(ASSET)).toBe(true);
    expect(marketplaceAllowed('https://gallerycdn.vsassets.io/extensions/dracula-theme/theme-dracula/2.25.1/package.vsix')).toBe(true);
    // a publisher's name in capitals, as some addresses of the gallery have it
    expect(marketplaceAllowed('https://GulajavaMinistudio.gallerycdn.vsassets.io/package.vsix')).toBe(true);
  });

  it('refuses other schemes, hosts, credentials and ports', () => {
    for (const url of [
      'http://marketplace.visualstudio.com/_apis/public/gallery/extensionquery',
      'https://example.com/package.vsix',
      'https://marketplace.visualstudio.com.example.com/package.vsix',
      'https://evil-gallerycdn.vsassets.io/package.vsix',
      'https://publisher.gallery.vsassets.io/package.vsix',
      'https://user:password@marketplace.visualstudio.com/_apis/public/gallery/extensionquery',
      'https://marketplace.visualstudio.com:8443/_apis/public/gallery/extensionquery',
      'file:///etc/passwd',
      'not a URL',
    ]) {
      expect(marketplaceAllowed(url), url).toBe(false);
    }
  });

  it('allows POST only for the gallery query', () => {
    expect(marketplaceAllowed(MARKETPLACE_QUERY_URL, 'POST')).toBe(true);
    expect(marketplaceAllowed(MARKETPLACE_QUERY_URL, 'GET')).toBe(true);
    expect(marketplaceAllowed('https://dracula-theme.gallerycdn.vsassets.io/package.vsix', 'POST')).toBe(false);
    expect(marketplaceAllowed(MARKETPLACE_QUERY_URL, 'DELETE')).toBe(false);
  });

  it('checks every redirect as a GET', () => {
    expect(marketplaceRedirectAllowed('https://dracula-theme.gallerycdn.vsassets.io/package.vsix')).toBe(true);
    expect(marketplaceRedirectAllowed('https://example.com/package.vsix')).toBe(false);
    expect(marketplaceRedirectAllowed('http://dracula-theme.gallerycdn.vsassets.io/package.vsix')).toBe(false);
  });

  it('accepts only publisher.extension ids', () => {
    expect(extensionIdValid('dracula-theme.theme-dracula')).toBe(true);
    expect(extensionIdValid('publisher_name.extension-name')).toBe(true);
    for (const id of ['', 'dracula', 'a.b.c', '../a.b', 'a..b', 'a.b/extra', 'a.b\n']) {
      expect(extensionIdValid(id), id).toBe(false);
    }
  });
});

describe('headless Marketplace client', () => {
  it('searches for colour themes and maps the gallery fields', async () => {
    const calls: Array<{ url: string; headers: Readonly<Record<string, string>>; body?: string | null }> = [];
    hooks.texforgeMarketplaceSeam = async (url, headers, body) => {
      calls.push({ url, headers, body });
      return {
        status: 200,
        body: gallery([
          galleryExtension(),
          galleryExtension({
            publisher: { publisherName: 'icons', displayName: 'Icons' },
            extensionName: 'file-icons',
            displayName: 'Material Icon Theme',
            tags: ['icon-theme'],
          }),
        ]),
      };
    };
    const found = await headless().search('  dracula  ');
    expect(found).toEqual([{
      extensionId: 'dracula-theme.theme-dracula',
      name: 'Dracula Theme Official',
      publisher: 'Dracula Theme',
      description: 'A dark theme.',
      installs: 1234,
      version: '2.25.1',
    }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(MARKETPLACE_QUERY_URL);
    expect(calls[0]!.headers['User-Agent']).toBe('TeXforge/1.2.3');
    expect(calls[0]!.headers['Cookie']).toBeUndefined();
    expect(calls[0]!.headers['Referer']).toBeUndefined();
    const payload = JSON.parse(calls[0]!.body!) as Query;
    expect(payload.filters[0]!.criteria).toContainEqual({ filterType: 10, value: 'dracula' });
    expect(payload.filters[0]!.criteria).toContainEqual({ filterType: 1, value: 'color-theme' });
    expect(payload.filters[0]!.sortBy).toBe(0); // by relevance
    expect(electron.requests).toHaveLength(0);
    expect(electron.partitions).toHaveLength(0);
  });

  it('keeps the order of the gallery for a query and drops what cannot be installed', async () => {
    hooks.texforgeMarketplaceSeam = async () => ({
      status: 200,
      body: gallery([
        galleryExtension({ extensionName: 'few', statistics: [{ statisticName: 'install', value: 1 }] }),
        // colour themes that come with icons stay
        galleryExtension({ extensionName: 'both', tags: ['color-theme', 'icon-theme'], statistics: [] }),
        galleryExtension({ extensionName: 'not an id' }),
        galleryExtension({ publisher: undefined }),
      ]),
    });
    const found = await headless().search('dracula');
    expect(found.map((t) => [t.extensionId, t.installs])).toEqual([['dracula-theme.few', 1], ['dracula-theme.both', 0]]);
  });

  it('puts the most installed themes first for an empty query and returns at most 20', async () => {
    const extensions = Array.from({ length: 25 }, (_, i) => galleryExtension({
      extensionName: `theme-${i}`,
      statistics: [{ statisticName: 'install', value: i }],
    }));
    hooks.texforgeMarketplaceSeam = async () => ({ status: 200, body: gallery(extensions) });
    const marketplace = headless();
    const found = await marketplace.search('');
    expect(found).toHaveLength(20);
    expect(found[0]!.installs).toBe(24);
    expect(found[19]!.installs).toBe(5);
    let body = '';
    hooks.texforgeMarketplaceSeam = async (_url, _headers, requestBody) => {
      body = requestBody!;
      return { status: 200, body: gallery([]) };
    };
    await marketplace.search('');
    const payload = JSON.parse(body) as Query;
    expect(payload.filters[0]!.criteria.some((c) => c.filterType === 10)).toBe(false);
    expect(payload.filters[0]!.sortBy).toBe(4); // by installs
  });

  it('resolves the latest VSIX asset and returns its bytes', async () => {
    const bytes = Buffer.from([80, 75, 3, 4]);
    const methods: string[] = [];
    hooks.texforgeMarketplaceSeam = async (url, _headers, body) => {
      methods.push(body === null || body === undefined ? 'GET' : 'POST');
      if (url === MARKETPLACE_QUERY_URL) return { status: 200, body: withPackage() };
      expect(url).toBe(ASSET);
      return { status: 200, body: bytes };
    };
    await expect(headless().download('dracula-theme.theme-dracula')).resolves.toEqual({ version: '2.25.1', vsix: bytes });
    expect(methods).toEqual(['POST', 'GET']);
  });

  it('refuses a redirect to another host without making another request', async () => {
    let calls = 0;
    hooks.texforgeMarketplaceSeam = async () => {
      calls++;
      return { status: 302, headers: { location: 'https://example.com/package.vsix' }, body: '' };
    };
    await expect(headless().search('dracula')).rejects.toThrow(/does not contact \(example\.com\)/);
    expect(calls).toBe(1);
  });

  it('stays offline when headless has no test answer', async () => {
    await expect(headless().search('dracula')).rejects.toThrow(/could not reach/i);
    expect(electron.requests).toHaveLength(0);
  });

  it('says in a sentence what went wrong', async () => {
    const cases: Array<[SeamAnswer, RegExp]> = [
      ['timeout', /did not answer within 20 seconds/],
      [{ status: 500, body: '' }, /answered with an error \(500\)/],
      [{ status: 429, body: '' }, /is busy/],
      [{ status: 200, body: '<html>' }, /did not understand/],
      [{ status: 200, body: '{"results":[]}' }, /did not understand/],
      [{ status: 200, body: Buffer.alloc(4 * 1024 * 1024 + 1) }, /more than the 4 MB/],
    ];
    for (const [answer, message] of cases) {
      hooks.texforgeMarketplaceSeam = () => answer;
      await expect(headless().search('dracula')).rejects.toThrow(message);
    }
  });

  it('asks nothing for an ID that is not one, and says when there is nothing to download', async () => {
    let calls = 0;
    const answer = (body: string): void => {
      hooks.texforgeMarketplaceSeam = () => {
        calls++;
        return { status: 200, body };
      };
    };
    answer(gallery([]));
    await expect(headless().download('../etc')).rejects.toThrow(/not an extension ID/);
    expect(calls).toBe(0);
    await expect(headless().download('a.b')).rejects.toThrow(/has no extension called a\.b/);
    const ab = { publisher: { publisherName: 'a' }, extensionName: 'b' };
    answer(gallery([galleryExtension(ab)]));
    await expect(headless().download('a.b')).rejects.toThrow(/offers no package/);
    answer(gallery([galleryExtension({ ...ab, versions: [{ version: '1.0.0', files: [{ assetType: 'Microsoft.VisualStudio.Services.VSIXPackage', source: 'https://example.com/package.vsix' }] }] })]));
    calls = 0;
    await expect(headless().download('a.b')).rejects.toThrow(/does not contact \(example\.com\)/);
    expect(calls).toBe(1);
  });

  it('installs nothing when the answer is another extension than the one asked for', async () => {
    let calls = 0;
    hooks.texforgeMarketplaceSeam = () => {
      calls++;
      return { status: 200, body: withPackage() };
    };
    await expect(headless().download('a.b')).rejects.toThrow('The VS Code Marketplace answered with another extension (dracula-theme.theme-dracula) than a.b, so TeXforge installed nothing.');
    expect(calls).toBe(1);
    // case is not a difference
    await expect(headless().download('Dracula-Theme.THEME-dracula')).resolves.toMatchObject({ version: '2.25.1' });
  });

  it('limits every text it takes from the gallery’s answer', async () => {
    const long = 'x'.repeat(100_000);
    hooks.texforgeMarketplaceSeam = () => ({
      status: 200,
      body: gallery([galleryExtension({ publisher: { publisherName: 'dracula-theme', displayName: long }, displayName: long, shortDescription: long, versions: [{ version: long, files: [] }] })]),
    });
    const [found] = await headless().search('dracula');
    expect([found!.name.length, found!.publisher.length, found!.description.length, found!.version.length]).toEqual([100, 100, 300, 64]);
    hooks.texforgeMarketplaceSeam = (url) => (url === MARKETPLACE_QUERY_URL ? { status: 200, body: withPackage(ASSET, long) } : { status: 200, body: 'PK' });
    await expect(headless().download('dracula-theme.theme-dracula')).resolves.toMatchObject({ version: 'x'.repeat(64) });
  });

  it('takes the package for every platform over one for a single platform', async () => {
    const version = (number: string, source: string, targetPlatform?: string): Record<string, unknown> => ({
      version: number,
      ...(targetPlatform ? { targetPlatform } : {}),
      files: [{ assetType: 'Microsoft.VisualStudio.Services.VSIXPackage', source }],
    });
    const asked: string[] = [];
    hooks.texforgeMarketplaceSeam = (url) => {
      asked.push(url);
      if (url !== MARKETPLACE_QUERY_URL) return { status: 200, body: 'PK' };
      return { status: 200, body: gallery([galleryExtension({ versions: [version('3.0.0', `${ASSET}?linux`, 'linux-x64'), version('2.25.1', ASSET)] })]) };
    };
    await expect(headless().download('dracula-theme.theme-dracula')).resolves.toMatchObject({ version: '2.25.1' });
    expect(asked.at(-1)).toBe(ASSET);
  });
});

describe('Marketplace client over Electron’s net', () => {
  const real = (): ReturnType<typeof createMarketplace> => createMarketplace({ version: '1.2.3', headless: false });
  const answer = (fn: (request: FakeRequest, index: number) => void): void => {
    electron.answer = (request: FakeRequest) => fn(request, electron.requests.indexOf(request));
  };
  const respond = (request: FakeRequest, body: string | Buffer, headers: Record<string, string> = {}, status = 200): void => {
    void import('node:events').then(({ EventEmitter }) => {
      const response = Object.assign(new EventEmitter(), { statusCode: status, headers });
      request.emit('response', response);
      response.emit('data', Buffer.from(body));
      response.emit('end');
    });
  };
  const requests = (): FakeRequest[] => electron.requests as FakeRequest[];

  it('asks through a locked session of its own, without cookies or referrer', async () => {
    answer((request) => respond(request, gallery([galleryExtension()])));
    const marketplace = real();
    expect(await marketplace.search('dracula')).toHaveLength(1);
    await marketplace.search('');
    expect(electron.partitions).toEqual([{ name: 'texforge-marketplace', options: { cache: false } }]);
    expect(electron.agents).toEqual(['TeXforge/1.2.3 | en']);
    const [request] = requests();
    expect(request!.options).toMatchObject({
      method: 'POST',
      url: MARKETPLACE_QUERY_URL,
      redirect: 'manual',
      credentials: 'omit',
      useSessionCookies: false,
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    });
    expect(request!.headers['User-Agent']).toBe('TeXforge/1.2.3');
    expect((JSON.parse(request!.body!) as Query).filters[0]!.criteria).toContainEqual({ filterType: 10, value: 'dracula' });
    const cancelled = (url: string, method: string): boolean => {
      // Electron asks the lock about the addresses its filter covers, and lets the others pass
      const covered = electron.filter!.urls.some((pattern) => pattern === '<all_urls>' || new RegExp(`^${pattern.split('*').map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, '\\$&')).join('.*')}$`).test(url));
      let cancel = false;
      if (covered) (electron.lock as Lock)({ url, method }, (a) => (cancel = a.cancel));
      return cancel;
    };
    expect(cancelled(MARKETPLACE_QUERY_URL, 'POST')).toBe(false);
    expect(cancelled(ASSET, 'GET')).toBe(false);
    expect(cancelled(ASSET, 'POST')).toBe(true);
    expect(cancelled('https://example.com/', 'GET')).toBe(true);
  });

  it('follows an allowed redirect itself, with a GET, and refuses one elsewhere', async () => {
    const moved = 'https://other.gallerycdn.vsassets.io/package.vsix';
    answer((request, index) => {
      if (index === 0) respond(request, withPackage());
      else if (index === 1) request.emit('redirect', 302, 'GET', moved, {});
      else respond(request, 'PK');
    });
    await expect(real().download('dracula-theme.theme-dracula')).resolves.toEqual({ version: '2.25.1', vsix: Buffer.from('PK') });
    expect(requests().map((r) => [r.options.method, r.options.url])).toEqual([['POST', MARKETPLACE_QUERY_URL], ['GET', ASSET], ['GET', moved]]);
    expect(requests()[1]!.aborted).toBe(true);
    expect(requests()[2]!.body).toBeNull();

    electron.requests.length = 0;
    answer((request) => request.emit('redirect', 307, 'POST', 'https://example.com/', {}));
    await expect(real().search('dracula')).rejects.toThrow(/does not contact \(example\.com\)/);
    expect(requests()).toHaveLength(1);
  });

  it('gives up after four redirects', async () => {
    answer((request) => request.emit('redirect', 302, 'GET', 'https://marketplace.visualstudio.com/again', {}));
    await expect(real().search('dracula')).rejects.toThrow(/too many times/);
    expect(requests()).toHaveLength(5);
  });

  it('cuts off an answer that is too long, announced or not', async () => {
    answer((request) => respond(request, '', { 'content-length': String(4 * 1024 * 1024 + 1) }));
    await expect(real().search('dracula')).rejects.toThrow(/more than the 4 MB/);
    answer((request) => respond(request, Buffer.alloc(4 * 1024 * 1024 + 1)));
    await expect(real().search('dracula')).rejects.toThrow(/more than the 4 MB/);
    expect(requests().every((r) => r.aborted)).toBe(true);
  });

  it('keeps its session’s spell checker off, with no languages, and sets no dictionary address', async () => {
    answer((request) => respond(request, gallery([])));
    // as on Linux, where Chromium downloads dictionaries (macOS checks spelling itself)
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    try {
      await real().search('');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
    // an address would not be the session's alone: Electron keeps one for all sessions, the editor's too
    expect(electron.spelling).toEqual([['on', false], ['languages', []]]);
  });

  it('cuts off a package over 40 MB while it arrives', async () => {
    const piece = Buffer.alloc(8 * 1024 * 1024);
    let arrived = 0;
    answer((request, index) => {
      if (index === 0) return respond(request, withPackage());
      void import('node:events').then(({ EventEmitter }) => {
        const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
        request.emit('response', response);
        while (!request.aborted && arrived < 10) {
          arrived++;
          response.emit('data', piece);
        }
        response.emit('end');
      });
    });
    // (a word for the answer: a failure would otherwise print the package)
    await expect(real().download('dracula-theme.theme-dracula').then(() => 'downloaded')).rejects.toThrow(/more than the 40 MB/);
    expect(arrived).toBe(6);
  });

  it('reports no connection, and gives up after 20 seconds', async () => {
    answer((request) => request.emit('error', new Error('net::ERR_INTERNET_DISCONNECTED')));
    await expect(real().search('dracula')).rejects.toThrow(/could not reach/);
    vi.useFakeTimers();
    electron.answer = null; // nothing ever comes back
    const waiting = expect(real().search('dracula')).rejects.toThrow(/did not answer within 20 seconds/);
    await vi.advanceTimersByTimeAsync(20_000);
    await waiting;
    expect(requests().at(-1)!.aborted).toBe(true);
  });
});
