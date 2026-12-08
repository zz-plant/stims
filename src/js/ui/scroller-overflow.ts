/**
 * Marks a horizontal scroller with which side actually has content off-screen.
 *
 * Strips that scroll sideways here hide their scrollbar, so without a cue a
 * visitor cannot tell anything is past the edge. This sets `data-overflow` to
 * `none` | `start` | `end` | `both`, which the stylesheet turns into an edge
 * fade on only the side that has something to reveal (`.ctl-scroller` in
 * chrome.css, `.stims-editor__tabs` in editor-panel.css).
 *
 * Writes the attribute directly rather than through framework state: it runs
 * on every scroll frame. Returns a function that stops watching.
 */
export function watchScrollerOverflow(node: HTMLElement): () => void {
  const update = () => {
    // 1px slack: fractional layout widths otherwise leave a permanent
    // "end" state on a scroller that is not actually overflowing.
    const maxScroll = node.scrollWidth - node.clientWidth;
    if (maxScroll <= 1) {
      node.dataset.overflow = 'none';
      return;
    }
    const atStart = node.scrollLeft <= 1;
    const atEnd = node.scrollLeft >= maxScroll - 1;
    node.dataset.overflow = atStart ? 'end' : atEnd ? 'start' : 'both';
  };

  update();
  node.addEventListener('scroll', update, { passive: true });

  // Content can change width without the element resizing (chips arriving
  // with the catalog), so observe the element itself for both cases.
  const observer =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
  observer?.observe(node);

  return () => {
    node.removeEventListener('scroll', update);
    observer?.disconnect();
  };
}
