/**
 * @test-kind unit
 * Real:   scripts/carry-previous-build.mjs, run as the deploy runs it, on real folders
 * Faked:  the builds are small files with the names a build gives them
 * Proves: a deploy keeps the scripts of the build before it, and no older ones
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve('scripts/carry-previous-build.mjs');
const A = ['chunk-SAME0000.js', 'main-AAAAAAAA.js', 'styles-AAAAAAAA.css'];
const B = ['chunk-SAME0000.js', 'main-BBBBBBBB.js', 'styles-BBBBBBBB.css'];
const C = ['chunk-SAME0000.js', 'main-CCCCCCCC.js', 'styles-CCCCCCCC.css'];

describe('the scripts of the previous build in a deploy', () => {
  const folders: string[] = [];

  afterEach(() => folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true })));

  function build(name: string, files: string[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'cubes-build-'));
    folders.push(dir);
    for (const file of [...files, 'index.html']) writeFileSync(join(dir, file), `${name} ${file}`);
    return dir;
  }

  function deploy(next: string, live: string, drop?: string) {
    const env = { ...process.env };
    delete env['DROP_PREVIOUS_BUILD'];
    if (drop !== undefined) env['DROP_PREVIOUS_BUILD'] = drop;
    return spawnSync(process.execPath, [SCRIPT, next, live], { env, encoding: 'utf8' });
  }

  const has = (dir: string, files: string[]) => files.map((file) => existsSync(join(dir, file)));

  it('keeps the build before it, with its content, and its own files as they are', () => {
    const a = build('a', A);
    const b = build('b', B);

    expect(deploy(b, a).status).toBe(0);

    expect(readFileSync(join(b, 'main-AAAAAAAA.js'), 'utf8')).toBe('a main-AAAAAAAA.js');
    expect(readFileSync(join(b, 'styles-AAAAAAAA.css'), 'utf8')).toBe('a styles-AAAAAAAA.css');
    expect(readFileSync(join(b, 'chunk-SAME0000.js'), 'utf8')).toBe('b chunk-SAME0000.js');
    expect(readFileSync(join(b, 'index.html'), 'utf8')).toBe('b index.html');
    expect(readFileSync(join(b, 'build-files.txt'), 'utf8')).toBe(B.join('\n') + '\n');
  });

  it('keeps one generation: the third build has the second, not the first', () => {
    const a = build('a', A);
    const b = build('b', B);
    const c = build('c', C);
    deploy(b, a);

    expect(deploy(c, b).status).toBe(0);

    expect(has(c, B)).toEqual([true, true, true]);
    expect(has(c, ['main-AAAAAAAA.js', 'styles-AAAAAAAA.css'])).toEqual([false, false]);
  });

  it('carries nothing with DROP_PREVIOUS_BUILD, and the build after it starts from there', () => {
    const a = build('a', A);
    const b = build('b', B);
    const c = build('c', C);

    expect(deploy(b, a, 'true').stdout).toBe('DROP_PREVIOUS_BUILD is set: nothing is carried over\n');
    expect(has(b, ['main-AAAAAAAA.js', 'styles-AAAAAAAA.css'])).toEqual([false, false]);

    deploy(c, b, '');
    expect(has(c, ['main-BBBBBBBB.js', 'main-AAAAAAAA.js'])).toEqual([true, false]);
  });

  it.each([
    ['a switch it does not know', () => deploy(build('b', B), build('a', A), 'yes'), 'it takes true or false'],
    ['a live folder that is no build', () => deploy(build('b', B), build('a', [])), 'has no main file'],
    ['a script without a hash in its name', () => deploy(build('b', [...B, 'extra.js']), build('a', A)), 'without a hash in the name: extra.js'],
    ['a new build that has the list already', () => deploy(build('b', [...B, 'build-files.txt']), build('a', A)), 'it is not a fresh build'],
    ['a list that names a file the live build lacks', () => {
      const a = build('a', A);
      writeFileSync(join(a, 'build-files.txt'), '../secret.js\n');
      return deploy(build('b', B), a);
    }, 'lacks files its own build-files.txt names: ../secret.js'],
  ])('stops the deploy at %s', (_name, run, message) => {
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });
});
