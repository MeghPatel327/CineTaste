export function swipeDirection(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  width: number,
) {
  const dx = endX - startX;
  if (
    startX < 28 ||
    startX > width - 28 ||
    Math.abs(dx) < 56 ||
    Math.abs(dx) < 1.6 * Math.abs(endY - startY)
  )
    return null;
  return dx < 0 ? "left" : "right";
}

export function menuPosition(
  anchor: DOMRect,
  panel: DOMRect,
  width: number,
  height: number,
) {
  const above =
    anchor.bottom + panel.height + 16 > height &&
    anchor.top > height - anchor.bottom;
  return {
    top: Math.max(
      8,
      Math.min(
        height - panel.height - 8,
        above ? anchor.top - panel.height - 6 : anchor.bottom + 6,
      ),
    ),
    left: Math.max(
      8,
      Math.min(width - panel.width - 8, anchor.right - panel.width),
    ),
    origin: above ? "right bottom" : "right top",
  };
}

export function nearLatest(height: number, offset: number, visible: number) {
  return height - offset - visible < 56;
}
