"use client";

import { useLayoutEffect, useRef } from "react";

interface Props {
  label: string;
  items: [string, string][];
  value: string;
  onChange: (value: string) => void;
}

export function Segments({ label, items, value, onChange }: Props) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = bar.current;
    const active = el?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!el || !active) return;
    const measure = () => {
      const left = active.offsetLeft;
      el.dataset.direction =
        left < parseFloat(el.style.getPropertyValue("--start"))
          ? "back"
          : "forward";
      el.style.setProperty("--start", left + "px");
      el.style.setProperty(
        "--end",
        el.clientWidth - left - active.offsetWidth + "px",
      );
      if (
        left < el.scrollLeft ||
        left + active.offsetWidth > el.scrollLeft + el.clientWidth
      )
        el.scrollLeft = left - (el.clientWidth - active.offsetWidth) / 2;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of el.children) observer.observe(child);
    return () => observer.disconnect();
  }, [value]);
  return (
    <div className="ct-segments" role="group" aria-label={label} ref={bar}>
      {items.map(([id, text]) => (
        <button
          key={id}
          aria-pressed={id === value}
          onClick={() => onChange(id)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
