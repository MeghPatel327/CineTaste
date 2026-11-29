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
 * Safely parses assistant responses from Gemini:
 * 1. Strips any leaked model internal tags (like <thought>...</thought> or <think>...</think>).
 * 2. Extracts interactive follow-up suggestion tags (<FollowUp label="..." query="..." /> or <suggestion> / <chip>).
 * 3. Returns the clean prose text for Markdown rendering, and an array of clickable chips.
 */
export function parseAssistantMessage(content: string): ParsedAssistantMessage {
  if (!content) {
    return { text: "", followUps: [] };
  }

  const followUps: FollowUpChip[] = [];

  // 1. Remove leaked reasoning / thinking blocks if present
  let text = content.replace(/<(?:thought|think)>[\s\S]*?<\/(?:thought|think)>/gi, "");

  // 2. Extract <FollowUp ... />, <FollowUp ...>...</FollowUp>, <suggestion ...>, <chip ...>
  // Matches tags with or without self-closing slash, and with or without separate closing tag.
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

  // 3. Clean up any trailing whitespace and normalize excessive newlines
  text = text.replace(/\n{3,}/g, "\n\n").trim();

  return { text, followUps };
}
