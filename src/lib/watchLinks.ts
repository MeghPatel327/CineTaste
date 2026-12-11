/**
 * Build external search URL from template.
 * Uses {q} as primary query placeholder, preserving backwards compatibility with {query}.
 */
export function formatStreamingSearchUrl(template: string, title: string): string {
  const encoded = encodeURIComponent(title);
  return template.replace(/\{q\}|\{query\}/g, encoded);
}

export function safeWatchUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    return;
  }
}

export interface WatchSite {
  id: number;
  name: string;
  search_url: string;
  enabled: boolean;
}

export function getWatchLinks(sites: WatchSite[], title: string, personalLink: unknown) {
  const links = sites.flatMap((site) => {
    if (!site.enabled || typeof site.search_url !== "string") return [];
    const href = safeWatchUrl(formatStreamingSearchUrl(site.search_url, title));
    return href ? [{ id: String(site.id), name: site.name, href }] : [];
  });
  const href = safeWatchUrl(personalLink);
  if (href) links.unshift({ id: "personal", name: "Personal Watch Link", href });
  return links;
}
