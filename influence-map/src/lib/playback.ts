// Playback: the map's people and ties popping in over time (Views → ▶ Play).
//
// Three modes, each turned into a schedule of when every dot and line appears:
//   history — by the year each tie began (start_year), lines fading once a tie ended;
//   grow    — outward from one person, one step of the network at a time;
//   money   — history, money ties only, with the documented giving that has piled up.
// The map keeps its final layout the whole time (everyone is in the simulation, just not
// drawn yet), so nothing jumps around while it plays. Pure functions; tests in playback.test.ts.

import { familyOf, linkEndId, type GraphLink, type GraphNode, type PairLink } from './graph';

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
  /** Clock range. Years for history and money; steps out from the origin for grow. */
  start: number;
  end: number;
  unit: 'year' | 'step';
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

/** Seconds of clock per unit at 1× (years for history and money, steps for grow). */
export const PACE: Record<PlayMode, number> = { history: 0.6, grow: 1.6, money: 0.6 };
/** Clock units a dot takes to pop in, and a line to draw itself. */
export const POP = 0.5;
export const DRAW = 0.6;
/** Clock units a newcomer glows for (Grow brings in many at once, so a shorter glow). */
export const GLOW: Record<PlayMode, number> = { history: 1.5, grow: 0.7, money: 1.5 };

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
    pairAt.set(p.id, { from: year + 0.85 * spread(p.id), to: r.to });
  }
  const nodeAt = new Map<string, number>();
  for (const p of used) {
    const at = Math.max(0, pairAt.get(p.id)!.from - 0.02);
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
 * Grow: the origin first, then everyone one step out (best-connected first), then two steps,
 * and so on. A line appears once both its people are on. People not linked to the origin at
 * all come last.
 */
export function growSchedule(nodes: GraphNode[], pairs: PairLink[], origin: string): Schedule {
  const adj = new Map<string, string[]>();
  for (const p of pairs) {
    const [a, b] = ends(p);
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push(b);
    adj.get(b)!.push(a);
  }
  const ring = new Map<string, number>([[origin, 0]]);
  let frontier = [origin];
  while (frontier.length) {
    const next: string[] = [];
    for (const id of frontier)
      for (const o of adj.get(id) ?? [])
        if (!ring.has(o)) {
          ring.set(o, ring.get(id)! + 1);
          next.push(o);
        }
    frontier = next;
  }
  const maxRing = Math.max(0, ...ring.values());
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const unlinked = maxRing + 1;
  for (const n of nodes) if (!ring.has(n.id)) ring.set(n.id, unlinked);
  const members = new Map<number, GraphNode[]>();
  for (const [id, k] of ring) {
    const n = byId.get(id);
    if (!n) continue;
    if (!members.has(k)) members.set(k, []);
    members.get(k)!.push(n);
  }
  const nodeAt = new Map<string, number>();
  for (const [k, ms] of members) {
    ms.sort((a, b) => Number(b.researched) - Number(a.researched) || b.degree - a.degree);
    ms.forEach((n, i) => nodeAt.set(n.id, k + (k === 0 ? 0 : 0.85 * (i / ms.length))));
  }
  const pairAt = new Map<string, PairSpan>();
  for (const p of pairs) {
    const [a, b] = ends(p);
    const at = Math.max(nodeAt.get(a) ?? Infinity, nodeAt.get(b) ?? Infinity);
    if (Number.isFinite(at)) pairAt.set(p.id, { from: at + 0.05, to: null });
  }
  const name = byId.get(origin)?.name ?? origin;
  const captions: Caption[] = [{ at: 0, text: `Growing from ${name}` }];
  for (let k = 1; k <= unlinked; k++) {
    const count = members.get(k)?.length ?? 0;
    if (!count) continue;
    captions.push({
      at: k,
      text:
        k === unlinked
          ? `${count} not linked to ${name} in this view`
          : k === 1
            ? `${count} tied directly to ${name}`
            : `${count} more, ${k} steps out`,
    });
  }
  return { mode: 'grow', start: 0, end: unlinked + 1, unit: 'step', nodeAt, pairAt, captions, undated: 0, origin };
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

/** The clock as the player shows it: "1998" or "Step 2". */
export function clockLabel(s: Schedule, t: number): string {
  if (s.unit === 'step') {
    const k = Math.min(Math.floor(t), s.end - 1);
    return k <= 0 ? 'Start' : `Step ${k}`;
  }
  return String(Math.min(Math.floor(t), s.end - 1));
}

/** "$1.2B" style. */
export function formatUsd(usd: number): string {
  if (usd >= 1e9) return `$${(usd / 1e9).toFixed(usd >= 1e10 ? 0 : 1)}B`;
  if (usd >= 1e6) return `$${(usd / 1e6).toFixed(usd >= 1e8 ? 0 : 1)}M`;
  if (usd >= 1e3) return `$${Math.round(usd / 1e3)}K`;
  return `$${Math.round(usd)}`;
}
