import { CURRENCY_SYMBOL } from '../lib/currencies';
import { convertToNaira, formatForeign, formatNaira, formatRate } from '../lib/converter';
import type { PriceMatch } from '../lib/parser';
import type { RateTable } from '../lib/rates';
import { timeAgo } from '../lib/time';
import { BADGE_TAG } from './scanner';

export interface TooltipContext {
  active: RateTable;
  /** The table for the other mode, shown for comparison. */
  other: RateTable | null;
  updatedAt: number | null;
}

const TIP_TAG = 'naira-price-tip';

/**
 * One shared tooltip for all badges, created on first hover. Built with
 * textContent only (never innerHTML) so page text can't inject markup.
 */
export function installTooltip(
  doc: Document,
  getMatches: (badge: Element) => PriceMatch[] | undefined,
  getContext: () => TooltipContext | null,
): () => void {
  let tip: HTMLElement | null = null;
  let current: Element | null = null;

  const show = (badge: Element) => {
    const matches = getMatches(badge);
    const ctx = getContext();
    if (!matches?.length || !ctx) return;
    tip ??= doc.createElement(TIP_TAG);
    if (!tip.isConnected) doc.documentElement.appendChild(tip);
    tip.replaceChildren(...render(doc, matches, ctx));
    position(tip, badge);
    current = badge;
  };

  const hide = () => {
    tip?.remove();
    current = null;
  };

  const onOver = (e: Event) => {
    const badge = (e.target as Element | null)?.closest?.(BADGE_TAG);
    if (badge && badge !== current) show(badge);
  };
  const onOut = (e: MouseEvent | FocusEvent) => {
    const to = e.relatedTarget as Element | null;
    if (current && !(to && current.contains(to))) hide();
  };

  doc.addEventListener('mouseover', onOver, true);
  doc.addEventListener('mouseout', onOut, true);
  doc.addEventListener('focusin', onOver, true);
  doc.addEventListener('focusout', onOut, true);
  doc.addEventListener('scroll', hide, { capture: true, passive: true });

  return () => {
    hide();
    doc.removeEventListener('mouseover', onOver, true);
    doc.removeEventListener('mouseout', onOut, true);
    doc.removeEventListener('focusin', onOver, true);
    doc.removeEventListener('focusout', onOut, true);
    doc.removeEventListener('scroll', hide, true);
  };
}

function render(doc: Document, matches: PriceMatch[], ctx: TooltipContext): Node[] {
  const el = (cls: string, text: string) => {
    const d = doc.createElement('div');
    d.className = `npc-${cls}`;
    d.textContent = text;
    return d;
  };
  const nodes: Node[] = [];
  for (const m of matches) {
    const per = m.period ?? '';
    const ngn = convertToNaira(m.amount, m.currency, ctx.active.ngnPer);
    if (ngn === null) continue;
    nodes.push(el('main', `${formatForeign(m.amount, m.currency)}${per} ≈ ${formatNaira(ngn)}${per}`));
    nodes.push(
      el(
        'row',
        `${CURRENCY_SYMBOL[m.currency]}1 = ${formatRate(ctx.active.ngnPer[m.currency])} · ${ctx.active.label}`,
      ),
    );
    if (ctx.other) {
      const alt = convertToNaira(m.amount, m.currency, ctx.other.ngnPer);
      if (alt !== null) nodes.push(el('row', `${ctx.other.label}: ${formatNaira(alt)}${per}`));
    }
  }
  nodes.push(el('note', ctx.active.detail));
  if (ctx.updatedAt) nodes.push(el('note', `Rate updated ${timeAgo(ctx.updatedAt)}`));
  return nodes;
}

function position(tip: HTMLElement, badge: Element): void {
  const r = badge.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = document.documentElement.clientHeight;
  tip.style.left = '0px';
  tip.style.top = '0px';
  const t = tip.getBoundingClientRect();
  let left = Math.min(Math.max(8, r.left), vw - t.width - 8);
  let top = r.bottom + 6;
  if (top + t.height > vh - 8) top = Math.max(8, r.top - t.height - 6);
  if (!Number.isFinite(left)) left = 8;
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
}
