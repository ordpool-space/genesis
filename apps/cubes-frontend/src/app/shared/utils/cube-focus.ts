/**
 * Gives the keyboard to the cube the reader clicked, so its "p" key stops and
 * resumes the animation (the FAQ names it). A cube's frame takes no click itself
 * (styles.scss), the element around it gets the click.
 *
 * Only a frame inside the clicked element counts: a dialog over a cube is
 * another element, and a click there leaves the cube alone.
 */
export function focusClickedCube({ target, clientX, clientY }: MouseEvent): void {
  if (!(target instanceof Element)) return;
  for (const frame of target.querySelectorAll('iframe')) {
    const { left, right, top, bottom } = frame.getBoundingClientRect();
    if (clientX >= left && clientX < right && clientY >= top && clientY < bottom) {
      // The cube is on the screen already, so the page stays where it is.
      frame.focus({ preventScroll: true });
      return;
    }
  }
}
