export interface FollowUpChip {
  label: string;
  query: string;
}

export interface ParsedAssistantMessage {
  text: string;
  followUps: FollowUpChip[];
}

/**
 * Decode common HTML entities that might appear inside attribute values.
 */
function decodeEntities(str: string): string {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/**
 * Narrowly scoped sanitizer for external AI provider sign-in / promotional boilerplate
 * (e.g. Gemini Web2API guest-session footer tips).
 * Preserves legitimate movie titles, reviews, and user discussions mentioning Google.
 */
export function stripProviderBoilerplate(text: string): string {
  if (!text) return text;
  return text
    .replace(
      /\(?\s*(?:Tip:\s*)?Signing in to (?:a |your )?(?:Google Account|Google|Gemini)[^.\n]*?(?:chat history|return to conversations|save your|later)[^.\n]*\.?\s*\)?/gi,
      ""
    )
    .replace(
      /^[ \t]*(?:Tip:\s*)?(?:Sign|Signing) in to (?:a |your )?(?:Google Account|Gemini Account)[^\n]*$/gim,
      ""
    )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Safely parses assistant responses from Gemini:
 * 1. Strips any leaked model internal tags (like <thought>...</thought> or <think>...</think>).
 * 2. Strips fake internal image tags like <Image ... src="image_agent_tag_..."/> or unresolved tags.
 * 3. Extracts interactive follow-up suggestion tags (<FollowUp label="..." query="..." /> or <suggestion> / <chip>).
 * 4. Returns the clean prose text for Markdown rendering, and an array of clickable chips.
 */
export function parseAssistantMessage(content: string): ParsedAssistantMessage {
  if (!content) {
    return { text: "", followUps: [] };
  }

  const followUps: FollowUpChip[] = [];

  // 1. Remove leaked reasoning / thinking blocks if present
  let text = content.replace(/<(?:thought|think)>[\s\S]*?<\/(?:thought|think)>/gi, "");

  // 2. Remove fake internal image agent tags like <Image ... src="image_agent_tag_..."/>
  text = text.replace(/<(?:Image|img)\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:Image|img)>|>)/gi, (match) => {
    // If it points to a real external http/https URL, preserve as markdown image
    const srcMatch = match.match(/src\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const src = (srcMatch?.[1] ?? srcMatch?.[2] ?? "").trim();
    if (src.startsWith("http://") || src.startsWith("https://")) {
      const altMatch = match.match(/alt\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const alt = (altMatch?.[1] ?? altMatch?.[2] ?? "").trim();
      return `![${alt}](${src})`;
    }
    // If it's a fake agent placeholder like image_agent_tag_... or non-http, remove it completely
    return "";
  });

  // 3. Extract <FollowUp ... />, <FollowUp ...>...</FollowUp>, <suggestion ...>, <chip ...>
  const tagRegex = /<(FollowUp|suggestion|chip)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>|>)/gi;

  text = text.replace(tagRegex, (_, tagName, attrs, inner) => {
    const rawAttrs = attrs || "";

    // Extract label="..." or label='...'
    const labelMatch = rawAttrs.match(/label\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    // Extract query="..." or query='...'
    const queryMatch = rawAttrs.match(/query\s*=\s*(?:"([^"]*)"|'([^']*)')/i);

    const rawLabel = labelMatch ? (labelMatch[1] ?? labelMatch[2] ?? "") : "";
    const rawQuery = queryMatch ? (queryMatch[1] ?? queryMatch[2] ?? "") : "";
    const innerText = (inner || "").trim();

    const label = decodeEntities(rawLabel || innerText).trim();
    const query = decodeEntities(rawQuery || innerText || label).trim();

    if (label || query) {
      followUps.push({
        label: label || query,
        query: query || label,
      });
    }

    return "";
  });

  // 4. Strip unsolicited Google/Gemini sign-in boilerplate
  text = stripProviderBoilerplate(text);

  // 5. Clean up any trailing whitespace and normalize excessive newlines
  text = text.replace(/\n{3,}/g, "\n\n").trim();

  return { text, followUps };
}

export interface FormattedToken {
  type: "bold" | "italic" | "bold-italic" | "code" | "link" | "text";
  content: string;
  url?: string;
}

/**
 * Robust inline Markdown tokenizer.
 * Properly parses **bold**, *italic*, `code`, and [link](url) without leaking raw delimiters.
 */
export function tokenizeInlineMarkdown(text: string): FormattedToken[] {
  if (!text) return [];

  // Match: ***...***, **...**, `...`, [...](...), *...*
  const tokenRegex = /(\*\*\*[^*\n]+?\*\*\*|\*\*[^*\n]+?\*\*|\x60[^\x60\n]+\x60|\[[^\n\]]+?\]\([^\n)]+?\)|(?<!\*)\*[^*\n]+?\*(?!\*))/g;

  const parts = text.split(tokenRegex);
  const tokens: FormattedToken[] = [];

  for (const part of parts) {
    if (!part) continue;

    // Bold + Italic: ***text***
    if (part.startsWith("***") && part.endsWith("***") && part.length > 6) {
      tokens.push({
        type: "bold-italic",
        content: part.slice(3, -3),
      });
      continue;
    }

    // Bold: **text**
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      tokens.push({
        type: "bold",
        content: part.slice(2, -2),
      });
      continue;
    }

    // Code: `text`
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      tokens.push({
        type: "code",
        content: part.slice(1, -1),
      });
      continue;
    }

    // Link: [text](url)
    const linkMatch = part.match(/^\[([^\n\]]+)\]\(([^\n)]+)\)$/);
    if (linkMatch) {
      tokens.push({
        type: "link",
        content: linkMatch[1],
        url: linkMatch[2],
      });
      continue;
    }

    // Italic: *text*
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2 && !part.startsWith("**")) {
      tokens.push({
        type: "italic",
        content: part.slice(1, -1),
      });
      continue;
    }

    // Clean any orphaned / dangling unclosed ** from raw plain text so it never prints literal **
    const cleanText = part.replace(/\*\*/g, "");
    if (cleanText) {
      tokens.push({
        type: "text",
        content: cleanText,
      });
    }
  }

  return tokens;
}
