/**
 * @test-kind unit (source scan)
 * Real:   `server-calls.mapping.ts` and the app's source, read from disk
 * Faked:  nothing
 * Proves: every request the app sends itself has an entry and every entry a request, a file
 *         that starts using a network primitive is found, every answer rests on one proof,
 *         and every named test exists
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { SERVER_CALLS, ServerAnswer } from './server-calls.mapping';

const ROOT = path.resolve(__dirname, '..', '..');

/** What reaches the network from a page. `HttpClient` counts where it is injected. */
const PRIMITIVES = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'HttpClient', 'httpResource']);
const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'request']);
/** Provides HttpClient to the app and sends nothing. */
const NO_REQUEST = new Set(['src/app/app.config.ts']);

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return sourceFiles(rel);
    return /\.ts$/.test(rel) && !/\.(vitest|spec|test|d)\.ts$/.test(rel) ? [rel] : [];
  });
}

interface FileUse { sends: boolean; paths: string[] }

/** The network use of one source text: whether it names a primitive, and the path of each request. */
function networkUse(name: string, text: string): FileUse {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const variables = new Map<string, ts.Expression>();
  const use: FileUse = { sends: false, paths: [] };

  /** `/tx/*` of the URL an expression builds, its base left out; the source text when it cannot be read. */
  const pathOf = (node: ts.Expression): string => {
    if (ts.isIdentifier(node) && variables.has(node.text)) return pathOf(variables.get(node.text) as ts.Expression);
    // `BASE ? `${BASE}/file` : ''`: the request is the branch that has a URL.
    if (ts.isConditionalExpression(node)) return pathOf(node.whenTrue);
    if (ts.isTemplateExpression(node)) {
      const [base, ...rest] = node.templateSpans;
      const after = base.literal.text + rest.map((s) => `*${s.literal.text}`).join('');
      if (node.head.text === '') return after.startsWith('/') ? after : `/${after}`;
    }
    return `unreadable: ${node.getText()}`;
  };

  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) variables.set(node.name.text, node.initializer);
    ts.forEachChild(node, collect);
  };
  collect(source);

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) return;
    if (ts.isIdentifier(node) && PRIMITIVES.has(node.text)) use.sends = true;
    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const called = node.expression;
      const viaHttp = ts.isPropertyAccessExpression(called) && HTTP_METHODS.has(called.name.text) && /\bhttp$/i.test(called.expression.getText());
      const viaFetch = (ts.isIdentifier(called) && called.text === 'fetch') || (ts.isPropertyAccessExpression(called) && called.name.text === 'fetch');
      if (viaHttp || viaFetch) use.paths.push(pathOf(node.arguments[0]));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return use;
}

const files = sourceFiles('src').map((f): [string, FileUse] => [f, networkUse(f, fs.readFileSync(path.join(ROOT, f), 'utf8'))]);

const proofsOf = (a: ServerAnswer) => [a.test, a.recorded, a.failure].filter((p) => p !== undefined);

describe('server-calls.mapping.ts', () => {
  it('names every request the app sends itself, and none it does not', () => {
    const inCode = files.flatMap(([name, use]) => use.paths.map((p) => `${name} ${p}`));
    expect(SERVER_CALLS.map((c) => `${c.file} ${c.path}`).sort()).toEqual(inCode.sort());
  });

  it('knows every file that uses a network primitive, also one whose request it cannot read', () => {
    const known = new Set([...SERVER_CALLS.map((c) => c.file), ...NO_REQUEST]);
    expect(files.filter(([name, use]) => use.sends && !known.has(name)).map(([name]) => name)).toEqual([]);
  });

  it.each([
    ['a plain fetch', 'await fetch(`${base}/block/${h}`);', ['/block/*']],
    ['fetch of the window', 'await window.fetch(`${base}/block/${h}`);', ['/block/*']],
    ['a URL in a variable', 'const url = `${base}block/${h}/txs`; fetch(url);', ['/block/*/txs']],
    ['HttpClient', 'http = inject(HttpClient); f() { return this.http.get<X>(`${this.base}/prices`); }', ['/prices']],
    ['a URL it cannot read', 'fetch(urlOf(id));', ['unreadable: urlOf(id)']],
    ['a socket', 'new WebSocket(address);', []],
  ])('finds %s', (_, text, paths) => {
    expect(networkUse('new.ts', text.startsWith('http') ? `class A { ${text} }` : text)).toEqual({ sends: true, paths });
  });

  it('every answer rests on exactly one proof, and every named test exists', () => {
    const answers = SERVER_CALLS.flatMap((c) => c.answers.map((a) => ({ call: `${c.by}: ${a.when}`, proofs: proofsOf(a) })));
    expect(answers.filter((a) => a.proofs.length !== 1).map((a) => a.call)).toEqual([]);
    // The title as the test function takes it, so a mention in a comment is not a test.
    const exists = (p: { file: string; title: string }) => fs.existsSync(path.join(ROOT, p.file))
      && ['test', 'it'].some((fn) => fs.readFileSync(path.join(ROOT, p.file), 'utf8').includes(`${fn}('${p.title}'`));
    expect(answers.flatMap((a) => a.proofs).filter((p) => !exists(p))).toEqual([]);
  });

  it('every request has three answers, or two and the reason it cannot be malformed', () => {
    expect(SERVER_CALLS.filter((c) => c.answers.length < (c.neverMalformed ? 2 : 3)).map((c) => c.by)).toEqual([]);
  });
});
