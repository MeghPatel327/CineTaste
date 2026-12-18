"use client";

import { useState } from "react";
import { Film } from "lucide-react";

export function markPoster(element: HTMLElement) {
  document
    .querySelector("[data-poster-origin]")
    ?.removeAttribute("data-poster-origin");
  element.focus({ preventScroll: true });
  element
    .closest("[data-title]")
    ?.querySelector("img")
    ?.setAttribute("data-poster-origin", "");
}

export function Poster({
  url,
  title,
  eager = false,
}: {
  url?: string | null;
  title: string;
  eager?: boolean;
}) {
  const [failed, setFailed] = useState("");
  const [ready, setReady] = useState("");
  if (!url || failed === url)
    return (
      <div className="absolute inset-0 bg-secondary flex flex-col items-center justify-center text-muted-foreground text-xs gap-2">
        <Film aria-hidden />
        No poster
      </div>
    );
  const variants = /^https:\/\/image\.tmdb\.org\/t\/p\/w[0-9]+\//.test(url)
    ? [185, 342, 500]
        .map((w) => url.replace(/\/w[0-9]+\//, "/w" + w + "/") + " " + w + "w")
        .join(", ")
    : undefined;
  return (
    <>
      {ready !== url && <div className="absolute inset-0 ct-shimmer" />}
      <picture>
        {variants && (
          <source
            srcSet={variants}
            sizes={eager ? "256px" : "(max-width:480px) 45vw, 210px"}
          />
        )}
        <img
          src={url}
          alt={title}
          width={342}
          height={513}
          loading={eager ? "eager" : "lazy"}
          decoding="async"
          className="ct-poster-img absolute inset-0 w-full h-full object-cover"
          onLoad={() => setReady(url)}
          onError={() => setFailed(url)}
        />
      </picture>
    </>
  );
}
