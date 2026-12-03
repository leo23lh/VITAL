// Playback: the map's people and ties popping in over time (Views → ▶ Play).
//
// Three modes, each turned into a schedule of when every dot and line appears:
//   history — by the year each tie began (start_year), lines fading once a tie ended;
//   grow    — one person's own ties, appearing in the year each began;
//   money   — history, money ties only, with the documented giving that has piled up.
// The map keeps its final layout the whole time (everyone is in the simulation, just not
// drawn yet), so nothing jumps around while it plays. Pure functions; tests in playback.test.ts.

import { familyOf, linkEndId, roleOfOther, type GraphLink, type GraphNode, type PairLink } from './graph';

export type PlayMode = 'history' | 'grow' | 'money';

/** When a line is drawn: from `from` on; after `to` (the year its last tie ended) it fades. */
export interface PairSpan {
  from: number;
  to: number | null;
}

export interface Caption {
  at: number;
  text: string;
}

export interface Schedule {
  mode: PlayMode;
  /** Clock range, in years. */
  start: number;
  end: number;
  unit: 'year';
  /** When each dot appears (missing = never in this playback). */
  nodeAt: Map<string, number>;
  pairAt: Map<string, PairSpan>;
  /** The latest caption at or before the clock is shown under the player. */
  captions: Caption[];
  /** Ties with no start year, placed at the later of their two people's first dated year. */
  undated: number;
  /** Grow: the person it grows from. */
  origin?: string;
  /** Money: documented giving in the files, cumulative by cycle. */
  giving?: { year: number; usd: number }[];
}

/** Seconds per year at 1×. */
export const PACE: Record<PlayMode, number> = { history: 0.6, grow: 0.8, money: 0.6 };
/** Clock units a dot takes to pop in, and a line to draw itself. */
export const POP = 0.5;
export const DRAW = 0.6;
/** Clock units (years) a newcomer glows for. */
export const GLOW: Record<PlayMode, number> = { history: 1.5, grow: 1.5, money: 1.5 };

const isMoney = (l: GraphLink) => familyOf(l) === 'money';

/** A stable spread in [0, 1) from an id, so ties starting the same year don't all land at once. */
function spread(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

const ends = (p: PairLink) => [linkEndId(p.source), linkEndId(p.target)] as const;

/**
 * History (and money): each line appears in the year its earliest tie began, spread across
 * that year; each dot just before its first line. A line whose ties have all ended fades after
 * the last end year. Ties with no start year appear when the later of their two people first
 * does (or at the end, if neither has a dated tie), and are counted in `undated`.
 */
export function historySchedule(
  nodes: GraphNode[],
  pairs: PairLink[],
  opts: { moneyOnly?: boolean; now?: number } = {},
): Schedule {
  const now = opts.now ?? new Date().getFullYear();
  const used = opts.moneyOnly ? pairs.filter((p) => p.links.some(isMoney)) : pairs;
  const raw = new Map<string, { start: number | null; to: number | null }>();
  for (const p of used) {
    const ls = opts.moneyOnly ? p.links.filter(isMoney) : p.links;
    // A family tie's start is often a birth or wedding year, not when the person entered public
    // life, so it doesn't time anyone's arrival: the pair is placed like an undated tie.
    const starts = ls.filter((l) => l.group !== 'family').map((l) => l.startYear).filter((y): y is number => y != null);
    const allEnded = ls.every((l) => typeof l.endYear === 'number');
    raw.set(p.id, {
      start: starts.length ? Math.min(...starts) : null,
      to: allEnded ? Math.max(...ls.map((l) => l.endYear as number)) : null,
    });
  }
  const firstYear = new Map<string, number>();
  for (const p of used) {
    const s = raw.get(p.id)!.start;
    if (s == null) continue;
    for (const id of ends(p)) firstYear.set(id, Math.min(firstYear.get(id) ?? Infinity, s));
  }
  const last = Math.max(now, ...[...raw.values()].map((r) => r.start ?? 0));
  const pairAt = new Map<string, PairSpan>();
  let undated = 0;
  for (const p of used) {
    const r = raw.get(p.id)!;
    let year = r.start;
    if (year == null) {
      undated++;
      const [a, b] = ends(p);
      year = Math.max(firstYear.get(a) ?? last, firstYear.get(b) ?? last);
    }
    // The line starts just after its first dot, both inside the tie's year.
    pairAt.set(p.id, { from: year + 0.03 + 0.85 * spread(p.id), to: r.to });
  }
  const nodeAt = new Map<string, number>();
  for (const p of used) {
    const at = pairAt.get(p.id)!.from - 0.03;
    for (const id of ends(p)) nodeAt.set(id, Math.min(nodeAt.get(id) ?? Infinity, at));
  }
  // In history, people with no line in this view still appear, at the end.
  if (!opts.moneyOnly) for (const n of nodes) if (!nodeAt.has(n.id)) nodeAt.set(n.id, last + 0.5);
  const first = Math.min(...nodeAt.values());
  const start = Number.isFinite(first) ? Math.max(1960, Math.floor(first)) : now;
  const mode: PlayMode = opts.moneyOnly ? 'money' : 'history';
  return {
    mode,
    start,
    end: last + 1,
    unit: 'year',
    nodeAt,
    pairAt,
    captions: yearCaptions(nodes, nodeAt, pairAt, start, last),
    undated,
    ...(opts.moneyOnly ? { giving: givingByCycle(nodes.filter((n) => nodeAt.has(n.id))) } : {}),
  };
}

/** One caption per year with newcomers: how many, the best-connected three, and the new ties. */
function yearCaptions(
  nodes: GraphNode[],
  nodeAt: Map<string, number>,
  pairAt: Map<string, PairSpan>,
  start: number,
  last: number,
): Caption[] {
  const byYear = new Map<number, GraphNode[]>();
  for (const n of nodes) {
    const at = nodeAt.get(n.id);
    if (at == null) continue;
    const y = Math.floor(at);
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y)!.push(n);
  }
  const tiesByYear = new Map<number, number>();
  for (const s of pairAt.values()) tiesByYear.set(Math.floor(s.from), (tiesByYear.get(Math.floor(s.from)) ?? 0) + 1);
  const out: Caption[] = [];
  for (let y = start; y <= last; y++) {
    const newcomers = (byYear.get(y) ?? []).filter((n) => !n.isOrg);
    const ties = tiesByYear.get(y) ?? 0;
    if (!newcomers.length && !ties) continue;
    const top = [...newcomers].sort((a, b) => Number(b.researched) - Number(a.researched) || b.degree - a.degree).slice(0, 3);
    const who = top.length ? `${newcomers.length} new: ${top.map((n) => n.name).join(', ')}${newcomers.length > 3 ? '…' : ''}` : '';
    out.push({ at: y, text: [who, `${ties} new tie${ties === 1 ? '' : 's'}`].filter(Boolean).join(' · ') });
  }
  return out;
}

/**
 * Grow: one person's own ties as a timeline. They stand in the middle from the start; each of
 * their connections pops in during the year that tie began (family included: for one person,
 * a marriage or a birth is part of their story), and a tie that ended fades. Lines between two
 * of their connections appear once both are on and that tie has begun. Their undated ties come
 * last. Anyone not tied to them directly never appears (the map shows their world).
 */
export function growSchedule(
  nodes: GraphNode[],
  pairs: PairLink[],
  origin: string,
  opts: { now?: number; isOrg?: (id: string) => boolean } = {},
): Schedule {
  const now = opts.now ?? new Date().getFullYear();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isOrg = opts.isOrg ?? ((id: string) => !!byId.get(id)?.isOrg);
  const own = pairs.filter((p) => ends(p).includes(origin));
  const startOf = (p: PairLink) => {
    const ys = p.links.map((l) => l.startYear).filter((y): y is number => y != null);
    return ys.length ? Math.min(...ys) : null;
  };
  const endOf = (p: PairLink) => (p.links.every((l) => typeof l.endYear === 'number') ? Math.max(...p.links.map((l) => l.endYear as number)) : null);
  const dated = own.map(startOf).filter((y): y is number => y != null);
  const first = dated.length ? Math.min(...dated) : now;
  const last = Math.max(now, ...dated);
  const start = first - 1;
  const nodeAt = new Map<string, number>([[origin, start]]);
  const pairAt = new Map<string, PairSpan>();
  let undated = 0;
  // Year by year: who joined, and as what (for the caption).
  const joined = new Map<number, { name: string; role: string; degree: number }[]>();
  const loose: { name: string; role: string; degree: number }[] = [];
  for (const p of own) {
    const other = ends(p).find((id) => id !== origin)!;
    const year = startOf(p);
    // Undated ties come in during the last half-year, captioned as undated, not as that year's.
    const at = year == null ? last + 0.5 + 0.45 * spread(p.id) : year + 0.85 * spread(p.id);
    if (year == null) undated++;
    pairAt.set(p.id, { from: at + 0.03, to: endOf(p) });
    nodeAt.set(other, Math.min(nodeAt.get(other) ?? Infinity, at));
    const n = byId.get(other);
    // Label the tie by the kind that began first (Musk co-founded OpenAI before he fought it).
    const firstLink = [...p.links].sort((x, y) => (x.startYear ?? Infinity) - (y.startYear ?? Infinity))[0];
    const entry = { name: n?.name ?? other, role: roleOfOther(firstLink, origin, isOrg), degree: n?.degree ?? 0 };
    if (year == null) loose.push(entry);
    else {
      if (!joined.has(year)) joined.set(year, []);
      joined.get(year)!.push(entry);
    }
  }
  // Ties among their connections, once both are on and the tie itself has begun.
  for (const p of pairs) {
    if (pairAt.has(p.id)) continue;
    const [a, b] = ends(p);
    const at = Math.max(nodeAt.get(a) ?? Infinity, nodeAt.get(b) ?? Infinity);
    if (!Number.isFinite(at)) continue;
    pairAt.set(p.id, { from: Math.max(at + 0.1, startOf(p) ?? 0), to: endOf(p) });
  }
  const name = byId.get(origin)?.name ?? origin;
  const captions: Caption[] = [{ at: start, text: `${name}'s ties, year by year` }];
  for (const year of [...joined.keys()].sort((x, y) => x - y)) {
    const list = joined.get(year)!.sort((x, y) => y.degree - x.degree);
    const shown = list.slice(0, 4).map((j) => `${j.name} (${j.role})`).join(', ');
    captions.push({ at: year, text: `${list.length} new: ${shown}${list.length > 4 ? '…' : ''}` });
  }
  if (loose.length) {
    const shown = loose.sort((x, y) => y.degree - x.degree).slice(0, 4).map((j) => `${j.name} (${j.role})`).join(', ');
    captions.push({ at: last + 0.5, text: `${loose.length} with no start year: ${shown}${loose.length > 4 ? '…' : ''}` });
  }
  return { mode: 'grow', start, end: last + 1, unit: 'year', nodeAt, pairAt, captions, undated, origin };
}

/**
 * Documented giving in the files, cumulative by cycle: each cycle's reported total, or the
 * sum of its recipients (reported amounts, else FEC filings) when no total is given.
 */
export function givingByCycle(nodes: GraphNode[]): { year: number; usd: number }[] {
  const byCycle = new Map<number, number>();
  for (const n of nodes)
    for (const c of n.person?.giving?.cycles ?? []) {
      const usd = c.total_usd ?? (c.recipients ?? []).reduce((s, r) => s + (r.amount_usd ?? r.fec_usd ?? 0), 0);
      if (usd) byCycle.set(c.cycle, (byCycle.get(c.cycle) ?? 0) + usd);
    }
  let sum = 0;
  return [...byCycle.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([year, usd]) => ({ year, usd: (sum += usd) }));
}

/** Giving documented through the clock's year (0 before the first cycle). */
export function givingAt(s: Schedule, t: number): number {
  let usd = 0;
  for (const g of s.giving ?? []) if (g.year <= t) usd = g.usd;
  return usd;
}

export function scheduleFor(mode: PlayMode, nodes: GraphNode[], pairs: PairLink[], origin: string | null): Schedule {
  if (mode === 'grow') return growSchedule(nodes, pairs, origin ?? bestConnected(nodes));
  return historySchedule(nodes, pairs, { moneyOnly: mode === 'money' });
}

/** The best-connected researched person: where Grow starts when nobody is selected. */
export function bestConnected(nodes: GraphNode[]): string {
  const ranked = [...nodes].filter((n) => !n.isOrg).sort((a, b) => Number(b.researched) - Number(a.researched) || b.degree - a.degree);
  return ranked[0]?.id ?? nodes[0]?.id ?? '';
}

/** How many dots and lines are on the map at clock `t` (for the readout over the map). */
export function countsAt(s: Schedule, t: number): { nodes: number; pairs: number } {
  let nodes = 0;
  let pairs = 0;
  for (const at of s.nodeAt.values()) if (at <= t) nodes++;
  for (const p of s.pairAt.values()) if (p.from <= t) pairs++;
  return { nodes, pairs };
}

/** The caption to show at clock `t`. */
export function captionAt(s: Schedule, t: number): string {
  let text = '';
  for (const c of s.captions) if (c.at <= t) text = c.text;
  return text;
}

/** 0 → 1 with a small overshoot: the "pop" when a dot appears. */
export function easeOutBack(p: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const q = Math.min(1, Math.max(0, p));
  return 1 + c3 * Math.pow(q - 1, 3) + c1 * Math.pow(q - 1, 2);
}

/** How far a dot has popped in at clock `t` (0 = not yet, 1 = settled), or null if it never appears. */
export function nodeProgress(s: Schedule, id: string, t: number): number | null {
  const at = s.nodeAt.get(id);
  if (at == null) return null;
  return Math.min(1, Math.max(0, (t - at) / POP));
}

/** How much of a line is drawn at `t` (0–1) and how bright it is (fades to 0.25 after its tie ended), or null. */
export function pairProgress(s: Schedule, id: string, t: number): { drawn: number; alpha: number } | null {
  const span = s.pairAt.get(id);
  if (!span || t < span.from) return null;
  const drawn = Math.min(1, (t - span.from) / DRAW);
  const alpha = span.to != null && t > span.to + 1 ? Math.max(0.25, 1 - (t - span.to - 1)) : 1;
  return { drawn, alpha };
}

/** The clock as the player shows it: the year. */
export function clockLabel(s: Schedule, t: number): string {
  return String(Math.min(Math.floor(t), s.end - 1));
}

/** "$1.2B" style. */
export function formatUsd(usd: number): string {
  if (usd >= 1e9) return `$${(usd / 1e9).toFixed(usd >= 1e10 ? 0 : 1)}B`;
  if (usd >= 1e6) return `$${(usd / 1e6).toFixed(usd >= 1e8 ? 0 : 1)}M`;
  if (usd >= 1e3) return `$${Math.round(usd / 1e3)}K`;
  return `$${Math.round(usd)}`;
}
