"use client";

import { useEffect, useRef, useState } from "react";

export function useCountUp(
  target: number | string | null | undefined,
  duration = 800,
  decimals = 0
): string {
  const numericTarget = target === null || target === undefined
    ? undefined
    : typeof target === "string" ? parseFloat(target) : target;

  const [value, setValue] = useState(0);
  const current = useRef(0);
  useEffect(() => {
    if (numericTarget === undefined || !Number.isFinite(numericTarget)) return;
    const from = current.current;
    const start = performance.now();
    const reduce = matchMedia("(prefers-reduced-motion: reduce)");
    let frame: number;
    const tick = (now: number) => {
      const t = reduce.matches || duration <= 0 ? 1 : Math.max(0,Math.min(1,(now-start)/duration));
      current.current = t === 1 ? numericTarget : from+(numericTarget-from)*(1-(1-t)**3);
      setValue(current.current);
      if(t < 1) frame=requestAnimationFrame(tick);
    };
    frame=requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [numericTarget, duration]);

  const display = decimals > 0
    ? value.toFixed(decimals)
    : Math.round(value).toString();

  return display;
}
