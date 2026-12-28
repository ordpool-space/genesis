/**
 * @test-kind unit
 * Real:   every template of the app, in .html files and in the code, read by Angular's own parser
 * Faked:  nothing
 * Proves: foreign content runs only in frames that cannot reach the page
 *
 * A cube is HTML somebody else wrote. In a frame with exactly `allow-scripts` it
 * gets an origin of its own, so it cannot read what this site keeps in the
 * browser. `allow-same-origin` would hand it all of that, and a frame without
 * `sandbox` runs a `srcdoc` document as the page itself.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseTemplate, TmplAstElement, TmplAstRecursiveVisitor, tmplAstVisitAll } from '@angular/compiler';
import * as ts from 'typescript';

/** Every element that opens another document inside the page. */
const FRAMES = ['iframe', 'frame', 'object', 'embed'];

/** One line per frame: its element and how its sandbox is set. A bound sandbox is told as bound, whatever its value. */
function framesIn(template: string, name: string): string[] {
  const { nodes, errors } = parseTemplate(template, name);
  if (errors?.length) throw new Error(`${name}: ${errors[0].msg}`);
  const found: string[] = [];
  class Frames extends TmplAstRecursiveVisitor {
    override visitElement(element: TmplAstElement): void {
      if (FRAMES.includes(element.name.toLowerCase())) {
        const bound = element.inputs.some((input) => input.name.toLowerCase() === 'sandbox');
        const fixed = element.attributes.find((attribute) => attribute.name.toLowerCase() === 'sandbox');
        found.push(`${element.name} ${bound ? 'bound sandbox' : fixed ? `sandbox="${fixed.value}"` : 'no sandbox'}`);
      }
      super.visitElement(element);
    }
  }
  tmplAstVisitAll(new Frames(), nodes);
  return found;
}

/** What code can do to a frame: the ones in its strings, the ones it creates, and every mention of `sandbox` outside a comment. */
function framesInCode(code: string, name: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = ts.isTemplateExpression(node) ? node.getText().slice(1, -1) : node.text;
      if (/<(iframe|frame|object|embed)\b/i.test(text)) found.push(...framesIn(text, name));
      else if (/sandbox/i.test(text)) found.push('sandbox in a string');
    }
    if (ts.isIdentifier(node) && node.text.toLowerCase() === 'sandbox') found.push('sandbox in the code');
    // `createElement` and `createElementNS`, of the document or of Angular's renderer.
    if (ts.isCallExpression(node) && /createElement(NS)?$/.test(node.expression.getText())) {
      for (const name of node.arguments) {
        if (ts.isStringLiteralLike(name) && FRAMES.includes(name.text.toLowerCase())) found.push(`${name.text} made by the code`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true));
  return found;
}

const FILES = readdirSync('src', { recursive: true, encoding: 'utf8' }).map((file) => join('src', file));
const TEMPLATES = FILES.filter((file) => file.endsWith('.html'));
const CODE = FILES.filter((file) => file.endsWith('.ts') && !/\.(vitest|spec|test|d)\.ts$/.test(file));

describe('the frames foreign content runs in', () => {
  it('every frame of the app has exactly sandbox="allow-scripts"', () => {
    const frames = [
      ...TEMPLATES.flatMap((file) => framesIn(readFileSync(file, 'utf8'), file).map((frame) => `${file}: ${frame}`)),
      ...CODE.flatMap((file) => framesInCode(readFileSync(file, 'utf8'), file).map((frame) => `${file}: ${frame}`)),
    ];

    expect(frames.filter((frame) => !frame.endsWith(': iframe sandbox="allow-scripts"'))).toEqual([]);
    // The details page is one of them, so an empty list of offenders means they were read.
    expect(frames).toContain('src/app/details/details.component.html: iframe sandbox="allow-scripts"');
  });

  it.each([
    ['one more permission', '<iframe sandbox="allow-scripts allow-same-origin"></iframe>', 'iframe sandbox="allow-scripts allow-same-origin"'],
    ['no sandbox, inside a block', '@if (a > 0) { <p><iframe [srcdoc]="b"></iframe></p> }', 'iframe no sandbox'],
    ['a sandbox the code decides', '<ng-template><iframe [attr.sandbox]="c"></iframe></ng-template>', 'iframe bound sandbox'],
    ['another element that opens a document', '<object data="/content/x"></object>', 'object no sandbox'],
  ])('sees %s', (_, template, frame) => {
    expect(framesIn(template, 'x.html')).toEqual([frame]);
    expect(framesInCode(`const page = { template: \`${template}\` };`, 'x.ts')).toEqual([frame]);
  });

  it.each([
    ['a frame made by the code', `document.createElement('iframe');`, 'iframe made by the code'],
    ['a sandbox set as a property', 'frame.sandbox = value;', 'sandbox in the code'],
    ['a sandbox set as an attribute', `frame.removeAttribute('sandbox');`, 'sandbox in a string'],
  ])('sees %s', (_, code, frame) => {
    expect(framesInCode(code, 'x.ts')).toEqual([frame]);
  });
});
