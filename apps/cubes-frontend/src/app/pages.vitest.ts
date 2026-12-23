/**
 * @test-kind unit
 * Real:   src/_redirects, src/404.html, angular.json and the routes of the app
 * Faked:  Cloudflare Pages, which answers with the first line that matches
 * Proves: every page of the app opens at its own address, everything unknown is a 404
 */
import { readFileSync } from 'node:fs';

import { ORDINAL_ROUTES } from './ordinal.routes';

const RULES = readFileSync('src/_redirects', 'utf8').split('\n')
  .filter((line) => line.trim() !== '' && !line.startsWith('#'))
  .map((line) => line.trim().split(/\s+/));
const PAGES = RULES.filter(([, , status]) => status === '200');

/** The line that answers an address: `:name` stands for one part of it, `*` for the rest. */
function answer(address: string): string {
  const rule = RULES.find(([from]) =>
    new RegExp(`^${from.replace(/:[a-zA-Z]\w*/g, '[^/]+').replace('*', '.*')}$`).test(address));
  return rule ? `${rule[2]} ${rule[1]}` : '404';
}

describe('the pages of the app at Cloudflare Pages', () => {
  it('lists exactly the routes, each with and without a slash at the end', () => {
    // "/" is index.html itself, and "**" catches the unknown inside the running app.
    const paths = ORDINAL_ROUTES.map((route) => route.path).filter((path) => path !== '' && path !== '**');

    expect(PAGES).toEqual(paths.flatMap((path) => [[`/${path}`, '/', '200'], [`/${path}/`, '/', '200']]));
  });

  it.each([
    '/faq', '/faq/', '/presskit', '/presskit/', '/mint/bitcoin-punks', '/mint/bitcoin-punks/',
    '/collection/bitcoin-punks', '/collection/bitcoin-punks/',
    '/inscription/fed0eb2d943b1b6ce83c1d7bfb4639d3d44c7fdb161b1037c2fadaf630e55a55i0',
    '/inscription/fed0eb2d943b1b6ce83c1d7bfb4639d3d44c7fdb161b1037c2fadaf630e55a55i0/',
  ])('opens %s with the app', (address) => {
    expect(answer(address)).toBe('200 /');
  });

  it.each(['/9999.abcdef0123456789.js', '/chunk-ZZZZZZZZ.js', '/nope', '/faq/more', '/mint', '/inscription/a/b', '/assets/nope.png'])(
    'answers %s with a 404', (address) => {
      expect(answer(address)).toBe('404');
    });

  it('sends the bytes of a local preview to our own ord', () => {
    expect(answer('/content/abci0')).toBe('301 https://api.ordpool.space/content/:splat');
  });

  it('publishes 404.html, without which every unknown address answers with the app', () => {
    const { projects } = JSON.parse(readFileSync('angular.json', 'utf8'));
    const [project] = Object.values<any>(projects);
    expect(project.architect.build.options.assets).toContain('src/404.html');
  });

  it('keeps 404.html free of anything that can be missing itself', () => {
    const page = new DOMParser().parseFromString(readFileSync('src/404.html', 'utf8'), 'text/html');
    expect(page.querySelectorAll('script, link[rel="stylesheet"]')).toHaveLength(0);
    expect([...page.querySelectorAll('[href], [src]')].map((e) => e.getAttribute('href') ?? e.getAttribute('src')))
      .toEqual(['/assets/logo.svg', '/assets/logo.svg', '/']);
  });
});
