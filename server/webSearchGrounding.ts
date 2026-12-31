/**
 * Helpers for Gemini Google Search Grounding via the Interactions API.
 * Strictly validates citation URLs (http/https only) and caps output size.
 */

export interface WebSearchSource {
  url: string;
  title: string;
}

const DEFAULT_MAX_SOURCES = 6;
const MAX_TITLE_LENGTH = 120;

function normalizeSafeHttpUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function sanitizeTitle(rawTitle: unknown, fallbackHost: string): string {
  const base = typeof rawTitle === 'string' ? rawTitle : '';
  // Strip control characters and collapse whitespace
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return fallbackHost;
  return cleaned.length > MAX_TITLE_LENGTH
    ? `${cleaned.slice(0, MAX_TITLE_LENGTH - 1)}…`
    : cleaned;
}

export function sanitizeWebSearchSources(
  rawSources: ReadonlyArray<{ url?: unknown; title?: unknown }>,
  maxCount: number = DEFAULT_MAX_SOURCES
): WebSearchSource[] {
  const limit = Math.max(0, maxCount);
  if (limit === 0) return [];

  const seen = new Set<string>();
  const out: WebSearchSource[] = [];

  for (const entry of rawSources) {
    if (out.length >= limit) break;
    const parsed = normalizeSafeHttpUrl(entry?.url);
    if (!parsed) continue;
    const href = parsed.toString();
    if (seen.has(href)) continue;
    seen.add(href);
    out.push({
      url: href,
      title: sanitizeTitle(entry?.title, parsed.hostname),
    });
  }

  return out;
}

export function extractSourcesFromInteraction(
  interaction: unknown,
  maxCount: number = DEFAULT_MAX_SOURCES
): WebSearchSource[] {
  if (!interaction || typeof interaction !== 'object') return [];
  const steps = (interaction as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return [];

  const raw: Array<{ url?: unknown; title?: unknown }> = [];
  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const s = step as { type?: unknown; content?: unknown };
    if (s.type !== 'model_output' || !Array.isArray(s.content)) continue;
    for (const block of s.content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as { type?: unknown; annotations?: unknown };
      if (b.type !== 'text' || !Array.isArray(b.annotations)) continue;
      for (const ann of b.annotations) {
        if (!ann || typeof ann !== 'object') continue;
        const a = ann as { type?: unknown; url?: unknown; title?: unknown };
        if (a.type === 'url_citation' && a.url) {
          raw.push({ url: a.url, title: a.title });
        }
      }
    }
  }

  return sanitizeWebSearchSources(raw, maxCount);
}

export type InteractionInputStep =
  | { type: 'user_input'; content: Array<{ type: 'text'; text: string }> }
  | { type: 'model_output'; content: Array<{ type: 'text'; text: string }> };

export function buildInteractionInput(
  history: ReadonlyArray<{ role: 'user' | 'model'; text: string }>,
  wrappedUserMessage: string
): string | InteractionInputStep[] {
  if (history.length === 0) {
    return wrappedUserMessage;
  }
  const steps: InteractionInputStep[] = history.map((turn) => ({
    type: turn.role === 'model' ? 'model_output' : 'user_input',
    content: [{ type: 'text', text: turn.text }],
  }));
  steps.push({
    type: 'user_input',
    content: [{ type: 'text', text: wrappedUserMessage }],
  });
  return steps;
}

export function isSafeCitationHref(url: string): boolean {
  return normalizeSafeHttpUrl(url) !== null;
}
