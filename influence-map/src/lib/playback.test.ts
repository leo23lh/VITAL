import { describe, expect, it } from 'vitest';
import { buildGraph, mergePairs } from './graph';
import type { Person, PersonFile } from './schema';
import {
  captionAt,
  clockLabel,
  easeOutBack,
  formatUsd,
  givingAt,
  growSchedule,
  historySchedule,
  nodeProgress,
  pairProgress,
} from './playback';

const src = [{ url: 'https://example.com/1', title: 'Source' }];

function person(slug: string, connections: Person['connections'] = [], extra: Partial<Person> = {}): PersonFile {
  return {
    slug,
    file: `${slug}.json`,
    data: {
      name: slug.toUpperCase(),
      aliases: [],
      public_figure: true,
      current_role: 'Role',
      summary: 'Summary',
      sources: src,
      timeline: [],
      affiliations: [],
      connections,
      last_researched: '2026-11-07',
      ...extra,
    },
  };
}

const conn = (slug: string, relationship_type: string, start_year: number | null, end_year: number | null = null) => ({
  name: slug.toUpperCase(),
  slug,
  relationship_type,
  description: `${relationship_type} link`,
  start_year,
  end_year,
  confidence: 0.9,
  sources: src,
});

// a–b allies since 1990; a–c colleagues 2000–2005; c–d undated friends; d gave to e in 2016; f alone.
const g = buildGraph([
  person('a', [conn('b', 'ally', 1990), conn('c', 'colleague', 2000, 2005)]),
  person('b', [conn('a', 'ally', 1990)]),
  person('c', [conn('a', 'colleague', 2000, 2005), conn('d', 'friend', null)]),
  person('d', [conn('c', 'friend', null), conn('e', 'funded_by', 2016, 2016)], {
    giving: { cycles: [{ cycle: 2016, total_usd: 2_000_000, sources: src }, { cycle: 2020, recipients: [{ name: 'X', kind: 'candidate', side: 'R', amount_usd: 500_000, sources: src }], sources: src }] },
  }),
  person('e', [conn('d', 'donor', 2016, 2016)]),
  person('f'),
]);
const pairs = mergePairs(g.links);
const nodes = g.nodes;
const pid = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

describe('historySchedule', () => {
  const s = historySchedule(nodes, pairs, { now: 2026 });

  it('starts at the earliest tie and runs through this year', () => {
    expect(s.start).toBe(1990);
    expect(s.end).toBe(2027);
    expect(s.unit).toBe('year');
  });

  it('places each line within the year its tie began, and each dot just before its first line', () => {
    const ab = s.pairAt.get(pid('a', 'b'))!;
    expect(Math.floor(ab.from)).toBe(1990);
    expect(s.nodeAt.get('a')!).toBeLessThanOrEqual(ab.from);
    expect(Math.floor(s.nodeAt.get('c')!)).toBe(2000);
  });

  it('fades a line whose ties all ended', () => {
    expect(s.pairAt.get(pid('a', 'c'))!.to).toBe(2005);
    expect(s.pairAt.get(pid('a', 'b'))!.to).toBeNull();
    expect(pairProgress(s, pid('a', 'c'), 2003)!.alpha).toBe(1);
    expect(pairProgress(s, pid('a', 'c'), 2010)!.alpha).toBe(0.25);
  });

  it('puts an undated tie at the later of its two people\'s first dated year', () => {
    expect(s.undated).toBe(1);
    expect(Math.floor(s.pairAt.get(pid('c', 'd'))!.from)).toBe(2016);
  });

  it('does not time anyone\'s arrival by a family tie (often a birth year)', () => {
    const fam = buildGraph([
      person('p', [conn('q', 'family', 1971), conn('r', 'colleague', 2010)]),
      person('q', [conn('p', 'family', 1971)]),
      person('r', [conn('p', 'colleague', 2010)]),
    ]);
    const s2 = historySchedule(fam.nodes, mergePairs(fam.links), { now: 2026 });
    expect(Math.floor(s2.nodeAt.get('p')!)).toBe(2010);
    expect(Math.floor(s2.pairAt.get(pid('p', 'q'))!.from)).toBe(2026);
  });

  it('brings in people with no line at the end', () => {
    expect(s.nodeAt.get('f')!).toBeGreaterThan(2026);
  });

  it('captions each year with its newcomers and new ties', () => {
    expect(captionAt(s, 1990.5)).toMatch(/2 new: .*1 new tie/);
    expect(captionAt(s, 1989)).toBe('');
  });
});

describe('money playback', () => {
  const s = historySchedule(nodes, pairs, { moneyOnly: true, now: 2026 });

  it('keeps only money ties and the people on them', () => {
    expect([...s.pairAt.keys()]).toEqual([pid('d', 'e')]);
    expect(s.nodeAt.has('a')).toBe(false);
    expect(s.start).toBe(2016);
  });

  it('adds up documented giving by cycle', () => {
    expect(givingAt(s, 2015)).toBe(0);
    expect(givingAt(s, 2017)).toBe(2_000_000);
    expect(givingAt(s, 2024)).toBe(2_500_000);
    expect(formatUsd(2_500_000)).toBe('$2.5M');
  });
});

describe('growSchedule', () => {
  const s = growSchedule(nodes, pairs, 'c', { now: 2026 });

  it('puts the person in the middle from the start and runs through this year', () => {
    expect(s.unit).toBe('year');
    expect(s.start).toBe(1999);
    expect(s.end).toBe(2027);
    expect(s.nodeAt.get('c')).toBe(1999);
  });

  it('brings in each of their ties in the year it began, labeled from their side', () => {
    expect(Math.floor(s.nodeAt.get('a')!)).toBe(2000);
    expect(captionAt(s, 2000.5)).toMatch(/1 new: A \(colleague\)/);
    expect(s.pairAt.get(pid('a', 'c'))!.to).toBe(2005);
  });

  it('puts their undated ties last and leaves out people not tied to them', () => {
    expect(s.undated).toBe(1);
    expect(s.nodeAt.get('d')!).toBeGreaterThanOrEqual(2026.5);
    expect(captionAt(s, 2026.99)).toMatch(/1 with no start year: D \(friend\)/);
    expect(s.nodeAt.has('e')).toBe(false);
    expect(s.nodeAt.has('f')).toBe(false);
  });

  it('draws a tie between two of their connections once both are on', () => {
    expect(s.pairAt.get(pid('a', 'b'))).toBeUndefined();
    const g2 = growSchedule(nodes, pairs, 'a', { now: 2026 });
    expect(g2.pairAt.get(pid('c', 'd'))).toBeUndefined();
    expect(Math.floor(g2.nodeAt.get('b')!)).toBe(1990);
    expect(clockLabel(g2, 1995.4)).toBe('1995');
  });
});

describe('animation helpers', () => {
  it('pops with a small overshoot and settles at 1', () => {
    expect(easeOutBack(0)).toBeCloseTo(0);
    expect(easeOutBack(1)).toBeCloseTo(1);
    expect(Math.max(...[0.5, 0.6, 0.7, 0.8].map(easeOutBack))).toBeGreaterThan(1);
  });

  it('reports progress, and null for a dot that never appears', () => {
    const s = historySchedule(nodes, pairs, { moneyOnly: true, now: 2026 });
    expect(nodeProgress(s, 'a', 2020)).toBeNull();
    expect(nodeProgress(s, 'd', 2015)).toBe(0);
    expect(nodeProgress(s, 'd', 2030)).toBe(1);
  });
});
