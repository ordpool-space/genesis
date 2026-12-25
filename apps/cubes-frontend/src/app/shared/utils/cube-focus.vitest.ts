/**
 * @test-kind unit
 * Real:   focusClickedCube on a real DOM (jsdom), real click events and focus
 * Faked:  the frames' places on the screen, which jsdom does not lay out
 * Proves: a click inside a cube's place gives that cube the keyboard, and a click beside it or on
 *         an element that does not hold the cube gives it to none
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { focusClickedCube } from './cube-focus';

describe('focusClickedCube', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="page"><iframe id="left"></iframe><iframe id="right"></iframe></div><div id="dialog"></div>';
    for (const [id, x] of [['left', 0], ['right', 100]] as const) {
      document.getElementById(id)!.getBoundingClientRect = () => new DOMRect(x, 50, 100, 100);
    }
    document.addEventListener('click', focusClickedCube);
  });

  afterEach(() => {
    document.removeEventListener('click', focusClickedCube);
    document.body.innerHTML = '';
  });

  const click = (on: string, clientX: number, clientY: number) => {
    document.getElementById(on)!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX, clientY }));
    return document.activeElement?.id || document.activeElement?.tagName;
  };

  it('gives the keyboard to the cube under the click', () => {
    expect(click('page', 99, 60)).toBe('left');
    expect(click('page', 100, 60)).toBe('right');
  });

  it('leaves the cubes alone when the click is beside them', () => {
    expect(click('page', 50, 49)).toBe('BODY');
    expect(click('page', 50, 150)).toBe('BODY');
    expect(click('page', 200, 60)).toBe('BODY');
  });

  it('leaves the cube alone when the click is on a dialog over it', () => {
    expect(click('dialog', 50, 60)).toBe('BODY');
  });
});
