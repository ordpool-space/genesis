/**
 * @test-kind unit
 * Real:   ArchiveDataService (URLs, CSV parsing, gzip unpacking, caching)
 * Faked:  global fetch -> the archive's own answers, captured 2026-12-24 from
 *         ordpool-space.github.io/magic-eden-ordinals-archive: four lines of index.csv,
 *         the whole inscriptions/waves.csv.gz, the 404 for a file it does not have
 * Proves: the index gives symbol, name and volume with quoted names read as written, a
 *         collection's file is unpacked, and a failed read throws and is asked again
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { environment } from '../../../environments/environment';
import { ArchiveDataService } from './archive-data.service';

const INDEX_CSV = [
  'symbol,name,totalVolume',
  'nodemonkes,NodeMonkes,520959757463',
  'worldpeace,"World Peace - ""Whirly Peas""",333006017',
  'everythingisfine,"everything is fine, by Rax",73962000',
  'waves,Wawes,0',
  '',
].join('\n');

/** inscriptions/waves.csv.gz, 114 bytes. */
const WAVES_CSV_GZ = 'H4sIAAAAAAACEwXBWw6CQAwF0H/WgrFj59EJcRdugOncBhIFgjXR3XvO2kfdN8fmj9+BgYTIQg0RxYpkCFSslZYYatyFoXTLgAVuScLcU9fGNUuNmmK0lUbH16+Lv56TLvP5ht8/bhcZ/q3ydW5qAAAA';

const bytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
const notFound = () => new Response('<title>Page not found &middot; GitHub Pages</title>', { status: 404, headers: { 'content-type': 'text/html; charset=utf-8' } });

describe('ArchiveDataService', () => {
  const fetchMock = vi.fn<(url: string) => Promise<Response>>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reads the collections from the index, a quoted name included', async () => {
    fetchMock.mockResolvedValueOnce(new Response(INDEX_CSV));
    expect(await new ArchiveDataService().getCollections()).toEqual([
      { symbol: 'nodemonkes', name: 'NodeMonkes', totalVolume: 520959757463 },
      { symbol: 'worldpeace', name: 'World Peace - "Whirly Peas"', totalVolume: 333006017 },
      { symbol: 'everythingisfine', name: 'everything is fine, by Rax', totalVolume: 73962000 },
      { symbol: 'waves', name: 'Wawes', totalVolume: 0 },
    ]);
    expect(fetchMock.mock.calls).toEqual([[`${environment.archiveBase}/index.csv`]]);
  });

  it('throws when the index cannot be read, and asks again on the next call', async () => {
    fetchMock.mockResolvedValueOnce(notFound()).mockResolvedValueOnce(new Response(INDEX_CSV));
    const archive = new ArchiveDataService();
    await expect(archive.getCollections()).rejects.toThrow('Archive index fetch failed: HTTP 404');
    expect((await archive.getCollections()).length).toBe(4);
  });

  it('unpacks the inscriptions of a collection', async () => {
    fetchMock.mockResolvedValueOnce(new Response(bytes(WAVES_CSV_GZ), { headers: { 'content-type': 'application/gzip' } }));
    expect(await new ArchiveDataService().getInscriptions('waves')).toEqual([
      { id: '0800f1914e7f786e8ec8fb7b53ecf3d83ec026eef13b581ad5dcb396894c544fi0', contentType: 'text/html;charset=utf-8' },
    ]);
    expect(fetchMock.mock.calls).toEqual([[`${environment.archiveBase}/inscriptions/waves.csv.gz`]]);
  });

  it('throws for a collection the archive does not have', async () => {
    fetchMock.mockResolvedValueOnce(notFound());
    await expect(new ArchiveDataService().getInscriptions('no-such/collection')).rejects.toThrow('Inscriptions fetch for no-such/collection failed: HTTP 404');
    expect(fetchMock.mock.calls).toEqual([[`${environment.archiveBase}/inscriptions/no-such%2Fcollection.csv.gz`]]);
  });
});
