"use client";

import { useCountUp } from "@/hooks/useCountUp";

export function Metric({
  value,
  decimals = 0,
  suffix = "",
}: {
  value: number | string;
  decimals?: number;
  suffix?: string;
}) {
  const display = useCountUp(value, 440, decimals);
  const exact = Number(value);
  if (!Number.isFinite(exact))
    return (
      <>
        {value}
        {suffix}
      </>
    );
  return (
    <span className="inline-grid tabular-nums">
      <span className="col-start-1 row-start-1 opacity-0">
        {exact.toFixed(decimals)}
        {suffix}
      </span>
      <span aria-hidden className="col-start-1 row-start-1">
        {display}
        {suffix}
      </span>
    </span>
  );
}
