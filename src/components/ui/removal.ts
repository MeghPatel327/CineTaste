import { flushSync } from "react-dom";

// Only called after the server confirms removal. Snapshot visible siblings only.
export function removeWithMotion(update: () => void) {
  if (
    !document.startViewTransition ||
    matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    update();
    return;
  }
  const cards = Array.from(
    document.querySelectorAll<HTMLElement>("[data-entry]"),
  ).filter((card) => {
    const rect = card.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < innerHeight;
  });
  for (const card of cards)
    card.style.viewTransitionName = "entry-" + card.dataset.entry;
  const transition = document.startViewTransition(() => flushSync(update));
  transition.finished.finally(() => {
    for (const card of cards) card.style.removeProperty("view-transition-name");
  });
}
