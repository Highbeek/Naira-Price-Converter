/** Messages exchanged between popup, content script and service worker. */
export type Message =
  | { type: 'npc:ensureRates' }
  | { type: 'npc:refreshRates' }
  | { type: 'npc:status' };

/** Content script's reply to `npc:status`. */
export interface PageStatus {
  host: string;
  enabled: boolean;
  converted: number;
}

/** Normalise a hostname for the per-site switch ("www.amazon.com" → "amazon.com"). */
export function siteKey(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '');
}
