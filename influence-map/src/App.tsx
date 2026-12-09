import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import GraphView, { BACKGROUND, type GraphHandle } from './components/GraphView';
import MapHud from './components/MapHud';
import OrgChart from './components/OrgChart';
import PullView from './components/PullView';
import BackingView from './components/BackingView';
import FactionsView from './components/FactionsView';
import AboutView from './components/AboutView';
import { IS_ARTIFACT } from './lib/platform';
import Menus from './components/Menus';
import SidePanel from './components/SidePanel';
import Toolbar from './components/Toolbar';
import SpotlightBar from './components/SpotlightBar';
import TabBar from './components/TabBar';
import ViewChips from './components/ViewChips';
import PlaybackBar, { PlayButton } from './components/PlaybackBar';
import { bestConnected, countsAt, scheduleFor, type PlayMode, type Schedule } from './lib/playback';
import { usePlaybackClock } from './lib/usePlayback';
import { canExport, exportGraphPng } from './lib/exportPng';
import { buildGraph, mergePairs, pairKey, yearSpan, workplaceIndex, type GraphNode, type YearRange } from './lib/graph';
import { findFactions, type Faction } from './lib/factions';
import { riftWatch, type RiftWarning } from './lib/rifts';
import { EDGE_FAMILIES, type EdgeFamily } from './lib/schema';
import { useLayout, useMenus, useToggleSet } from './lib/useAppChrome';
import { buildOrgChart } from './lib/orgchart';
import { bondIndex } from './lib/pull';
import { baseline } from './lib/trends';
import { backingBoard, type BackingBoard } from './lib/backing';
import { usePeople } from './lib/usePeople';
import {
  DEFAULT_FORCES,
  activeFilterCount,
  campSizes,
  comparisonFor,
  compassSpots,
  familyCounts,
  filterLinks,
  fitKey,
  groupCounts,
  spotlightFor,
  viewKey,
  visibleGraph,
  type Forces,
  type Selection,
  type TimeMode,
  type View,
} from './lib/view';

/** Views a link can open with ?view=<name> (public site; the landing page's tiles use them). */
const VIEW_LINKS: Record<string, View> = {
  pull: { kind: 'pull' },
  backing: { kind: 'backing' },
  factions: { kind: 'factions' },
  rifts: { kind: 'factions', tab: 'rifts' },
  money: { kind: 'money' },
  feuds: { kind: 'feuds' },
  org: { kind: 'org' },
  about: { kind: 'about' },
};

export default function App() {
  const { people, orgs, errors, loaded, fetchError, lastUpdated, live, updates = [], history = [] } = usePeople();
  // The latest monthly snapshot from before this month, for rising and falling arrows.
  const trendBase = useMemo(() => baseline(history), [history]);
  const layout = useLayout();
  const { menu, openMenu, unseen, unseenAtOpen } = useMenus(updates);
  const closeMenu = () => openMenu(null);

  const [selection, setSelection] = useState<Selection>(null);
  // Phone: a tap on empty map folds the details sheet down instead of closing it.
  const [foldKey, setFoldKey] = useState(0);
  const [query, setQuery] = useState('');
  const [view, setView] = useState<View>({ kind: 'all' });

  // Filters menu.
  const [hidden, toggleFamily, setHidden] = useToggleSet<EdgeFamily>();
  const [showSuggested, setShowSuggested] = useState(false);
  const [colorAll, setColorAll] = useState(true);
  const [showPhotos, setShowPhotos] = useState(true);
  const [showOrgs, setShowOrgs] = useState(true);
  // Main view: arrange left–right by political lean (off = clusters spread out freely).
  const [leanMode, setLeanMode] = useState(false);
  const [forces, setForces] = useState<Forces>(DEFAULT_FORCES);
  // Date range filter: only links active at some point in it. null = all years.
  const [years, setYears] = useState<YearRange | null>(null);
  const [timeMode, setTimeMode] = useState<TimeMode>('now');
  const filters = { hidden, years, timeMode, showOrgs, showSuggested, leanMode, colorAll };

  // Spotlight views: outsiders the reader chose to bring onto the map; cleared when the view changes.
  const [extras, toggleExtra, setExtras] = useToggleSet<string>();
  const vKey = viewKey(view);
  useEffect(() => setExtras(new Set()), [vKey, setExtras]);

  const fgRef = useRef<GraphHandle>(undefined);
  const graphWrapRef = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, GraphNode>());
  const [exportable, setExportable] = useState(false);
  useEffect(() => void canExport().then(setExportable), []);

  // Rebuild when files change, keeping existing nodes where they were.
  const graph = useMemo(() => {
    const g = buildGraph(people, orgs);
    for (const n of g.nodes) {
      const prev = positions.current.get(n.id);
      if (prev) Object.assign(n, { x: prev.x, y: prev.y, vx: prev.vx, vy: prev.vy });
    }
    positions.current = new Map(g.nodes.map((n) => [n.id, n]));
    return g;
  }, [people, orgs]);

  const span = useMemo(() => yearSpan(graph.links), [graph]);
  const workplaces = useMemo(() => workplaceIndex(graph.nodes), [graph]);
  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph]);
  const nameOf = useCallback((id: string) => byId.get(id)?.name ?? id, [byId]);
  const counts = useMemo(() => familyCounts(graph.links), [graph]);
  const camps = useMemo(() => campSizes(graph.nodes, byId), [graph, byId]);
  const groups = useMemo(() => groupCounts(graph.nodes), [graph]);
  // Bond for every linked pair (all-time ties), for Pull.
  const bonds = useMemo(() => bondIndex(graph.nodes, graph.links, workplaces), [graph, workplaces]);
  const pullTools = useMemo(
    () => ({ nodes: graph.nodes, bonds, trendBase, onPullOf: (id: string) => setView({ kind: 'pull', of: id }) }),
    [graph, bonds, trendBase],
  );
  // 2028 backing: scored on first use (the view or a person's 2028 tab), then kept until the files change.
  const boardCache = useRef<{ links: unknown; board: BackingBoard } | null>(null);
  const backingTools = useMemo(
    () => ({
      getBoard: () => {
        if (boardCache.current?.links !== graph.links) boardCache.current = { links: graph.links, board: backingBoard(graph.nodes, graph.links) };
        return boardCache.current.board;
      },
      onBackingOf: (id: string) => {
        setSelection(null);
        setView({ kind: 'backing', of: id });
      },
    }),
    [graph],
  );
  // Factions and the rift watch: computed on first use, then kept until the files change.
  const factionCache = useRef<{ links: unknown; factions: Faction[]; rifts: RiftWarning[]; byPair: Map<string, RiftWarning> } | null>(null);
  const getFactions = useCallback(() => {
    if (factionCache.current?.links !== graph.links) {
      const pairs = mergePairs(graph.links);
      const factions = findFactions(graph.nodes, pairs);
      const rifts = riftWatch(graph.nodes, pairs, factions);
      factionCache.current = { links: graph.links, factions, rifts, byPair: new Map(rifts.map((w) => [pairKey(w.a, w.b), w])) };
    }
    return factionCache.current;
  }, [graph]);
  const riftOf = useCallback((a: string, b: string) => getFactions().byPair.get(pairKey(a, b)), [getFactions]);
  const orgChart = useMemo(
    () => (view.kind === 'org' ? buildOrgChart(graph.nodes, graph.links, workplaces) : null),
    [view.kind, graph, workplaces],
  );

  const filteredLinks = useMemo(
    () => filterLinks(graph.links, byId, { hidden, years, timeMode, showOrgs }),
    [graph, byId, hidden, years, timeMode, showOrgs],
  );
  const selectedNodeId = selection?.kind === 'node' ? selection.id : null;
  const comparison = useMemo(() => comparisonFor(view, filteredLinks, byId), [view, filteredLinks, byId]);
  const spotlight = useMemo(
    () => spotlightFor(view, graph.nodes, byId, filteredLinks, { showOrgs, showSuggested }),
    [view, graph, byId, filteredLinks, showOrgs, showSuggested],
  );
  // Kept stable between renders: the map restarts its layout when this changes.
  const spotlightLens = useMemo(() => (spotlight ? { lens: spotlight.lens } : null), [spotlight]);
  const visible = useMemo(
    () =>
      visibleGraph({
        graph,
        byId,
        links: filteredLinks,
        view,
        comparison,
        spotlight,
        extras,
        selectedNodeId,
        workplaces,
        filters: { showOrgs, showSuggested, leanMode, years },
      }),
    [graph, byId, filteredLinks, view, comparison, spotlight, extras, selectedNodeId, workplaces, showOrgs, showSuggested, leanMode, years],
  );

  // Playback (▶ Play): a request is turned into a schedule once the view it needs is on screen.
  const [playReq, setPlayReq] = useState<{ mode: PlayMode; origin: string | null } | null>(null);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  // What playback switched (Follow the money for Money; All time for History), to put back after.
  const restore = useRef<{ view?: View; timeMode?: TimeMode } | null>(null);
  const clock = usePlaybackClock(schedule);
  const startPlayback = useCallback(
    (mode: PlayMode, origin: string | null = null) => {
      const r = restore.current ?? {};
      // Money plays in Follow the money; Grow in the person's world (them in the middle, their
      // ties around them); History in whatever view was open before playback.
      if (mode === 'grow') origin ??= selectedNodeId ?? bestConnected(visible.nodes);
      const want: View | null =
        mode === 'money' ? { kind: 'money' } : mode === 'grow' && origin ? { kind: 'world', id: origin, depth: 1 } : null;
      if (want) {
        r.view ??= view;
        setView(want);
      } else if (r.view) {
        setView(r.view);
        delete r.view;
      }
      // Ended ties are part of the story, so Now switches to All time while it plays.
      if (!years && timeMode === 'now') {
        r.timeMode ??= timeMode;
        setTimeMode('all');
      }
      restore.current = r;
      // On a phone the details sheet would cover the map and the player, so it closes.
      if (mode !== 'grow' || layout === 'sheet') setSelection(null);
      setPlayReq({ mode, origin });
    },
    [view, years, timeMode, layout, selectedNodeId, visible.nodes],
  );
  const stopPlayback = useCallback(() => {
    setSchedule(null);
    const r = restore.current;
    restore.current = null;
    if (r?.view) setView(r.view);
    if (r?.timeMode) setTimeMode(r.timeMode);
  }, []);
  useEffect(() => {
    if (!playReq) return;
    setSchedule(scheduleFor(playReq.mode, visible.nodes, visible.pairs, playReq.origin));
    setPlayReq(null);
    // Frame the finished map: everyone is placed already, just not drawn yet.
    window.setTimeout(() => fgRef.current?.zoomToFit(600, 40), 60);
  }, [playReq, visible]);
  const onMap = !['pull', 'backing', 'factions', 'about', 'org'].includes(view.kind);
  useEffect(() => {
    if (!onMap && schedule) stopPlayback();
  }, [onMap, schedule, stopPlayback]);
  // History on the lean layout: people slide to their lean in the year on the clock.
  const playYear = schedule?.unit === 'year' ? Math.floor(clock.shown) : null;
  const compass = useMemo(
    () => (visible.compass && playYear != null ? compassSpots(visible.nodes, visible.pairs, playYear) : visible.compass),
    [visible, playYear],
  );
  const playback = useMemo(() => (schedule ? { schedule, time: clock.time } : null), [schedule, clock.time]);

  const focusNode = useCallback(
    (id: string) => {
      setSelection({ kind: 'node', id });
      const n = byId.get(id);
      const fg = fgRef.current;
      if (!fg || !n || n.x == null || n.y == null) return;
      const k = Math.max(fg.zoom(), 1.6);
      const el = graphWrapRef.current;
      const w = el?.clientWidth ?? 0;
      const h = el?.clientHeight ?? 0;
      // Aim for the part of the map the details panel doesn't cover.
      const dx = layout === 'card' ? Math.min(400, w * 0.48) / 2 / k : 0;
      const dy = layout === 'sheet' ? (h * 0.2) / k : 0;
      fg.centerAt(n.x + dx, n.y + dy, 600);
      fg.zoom(k, 600);
    },
    [byId, layout],
  );

  const openWorld = useCallback((id: string) => {
    setView({ kind: 'world', id, depth: 1 });
    setSelection({ kind: 'node', id });
  }, []);

  const openCompare = useCallback((a: string, b: string) => {
    setView({ kind: 'compare', a, b });
    setSelection(null);
  }, []);

  // Shareable links (not on the claude.ai page): ?p=<slug> opens a person, ?pair=<a>|<b> a pair,
  // and the address bar follows whatever is open.
  const linked = useRef(false);
  useEffect(() => {
    if (IS_ARTIFACT || !loaded || linked.current || !byId.size) return;
    linked.current = true;
    const q = new URLSearchParams(window.location.search);
    const p = q.get('p');
    const [a, b] = (q.get('pair') ?? '').split('|');
    // ?view=pull (and the others below) opens a view: the landing page's tiles link here.
    const linkedView = VIEW_LINKS[q.get('view') ?? ''];
    if (linkedView) {
      setView(linkedView);
      const url = new URL(window.location.href);
      url.searchParams.delete('view');
      window.history.replaceState(null, '', url);
    }
    if (p && byId.has(p)) {
      focusNode(p);
      // The layout has no positions yet on first load; center once the dots have spread out.
      window.setTimeout(() => focusNode(p), 1500);
    } else if (a && b && byId.has(a) && byId.has(b)) setSelection({ kind: 'link', id: pairKey(a, b) });
  }, [loaded, byId, focusNode]);
  useEffect(() => {
    if (IS_ARTIFACT || !linked.current) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('p');
    url.searchParams.delete('pair');
    if (selection?.kind === 'node') url.searchParams.set('p', selection.id);
    else if (selection?.kind === 'link') url.searchParams.set('pair', selection.id);
    if (url.href !== window.location.href) window.history.replaceState(null, '', url);
  }, [selection]);

  const empty = loaded && people.length === 0;
  const filtersActive = activeFilterCount(filters);
  const stats = {
    researched: graph.nodes.filter((n) => n.researched && !n.isOrg).length,
    orgs: graph.nodes.filter((n) => n.isOrg).length,
    suggested: graph.nodes.filter((n) => !n.researched).length,
    links: graph.links.length,
  };

  return (
    <div className={`app app-${layout}`}>
      <Toolbar
        nodes={graph.nodes}
        query={query}
        onQuery={setQuery}
        onPick={(id) => {
          focusNode(id);
          setQuery('');
        }}
        view={view}
        nameOf={nameOf}
        menu={menu}
        onMenu={openMenu}
        unseen={unseen}
        filtersActive={filtersActive}
        live={live}
        lastUpdated={lastUpdated}
      />

      {(fetchError || errors.length > 0 || graph.skipped.length > 0) && (
        <div className="banner" role="status">
          {fetchError && <div>Could not load data: {fetchError}</div>}
          {errors.map((e) => (
            <div key={e.file}>
              {e.file.startsWith('orgs/') ? `data/${e.file}` : `data/people/${e.file}`}: {e.message}
            </div>
          ))}
          {graph.skipped.map((s, i) => (
            <div key={i}>
              data/people/{s.file}: unknown relationship_type "{s.relationship_type}" for {s.name} (skipped)
            </div>
          ))}
        </div>
      )}

      <main className={`main layout-${layout}`}>
        <div className="graph" ref={graphWrapRef}>
          {!loaded ? (
            <div className="empty">
              <p>Loading the network…</p>
            </div>
          ) : empty ? (
            <div className="empty">
              <h2>No people yet</h2>
              <p>
                In Claude Code, run <code>/add-person &lt;name&gt; [context]</code>. New people appear here
                automatically.
              </p>
            </div>
          ) : view.kind === 'pull' ? (
            <PullView
              trendBase={trendBase}
              nodes={graph.nodes}
              bonds={bonds}
              of={view.of}
              onOf={(of) => setView({ kind: 'pull', of })}
              selectedId={selectedNodeId}
              onSelect={(id) => setSelection({ kind: 'node', id })}
            />
          ) : view.kind === 'backing' ? (
            <BackingView
              nodes={graph.nodes}
              board={backingTools.getBoard()}
              of={view.of}
              onOf={(of) => setView({ kind: 'backing', of })}
              selectedId={selectedNodeId}
              onSelect={(id) => setSelection({ kind: 'node', id })}
            />
          ) : view.kind === 'factions' ? (
            <FactionsView
              nodes={graph.nodes}
              factions={getFactions().factions}
              rifts={getFactions().rifts}
              tab={view.tab ?? 'factions'}
              onTab={(tab) => setView({ kind: 'factions', tab })}
              onShow={(f) => {
                setSelection(null);
                setView({ kind: 'faction', id: f.id, label: f.label, members: f.members.map((m) => m.id) });
              }}
              onSelect={(id) => setSelection({ kind: 'node', id })}
              onPair={(a, b) => setSelection({ kind: 'link', id: pairKey(a, b) })}
            />
          ) : view.kind === 'about' ? (
            <AboutView people={stats.researched} orgs={stats.orgs} links={stats.links} updated={updates[0]?.date} />
          ) : orgChart ? (
            <OrgChart chart={orgChart} selectedId={selectedNodeId} onSelect={(id) => setSelection({ kind: 'node', id })} />
          ) : (
            <GraphView
              nodes={visible.nodes}
              pairs={visible.pairs}
              selection={selection}
              query={query}
              colorAll={colorAll}
              showPhotos={showPhotos}
              radial={visible.radial}
              compass={compass}
              clusters={visible.clusters}
              spotlight={spotlightLens}
              forces={forces}
              fitKey={fitKey(view, filters, loaded)}
              fgRef={fgRef}
              onSelect={setSelection}
              onBackgroundTap={layout === 'sheet' ? () => setFoldKey((k) => k + 1) : undefined}
              playback={playback}
            />
          )}

          {loaded && !empty && !orgChart && !['pull', 'backing', 'factions', 'about'].includes(view.kind) && (
            <MapHud
              people={
                schedule
                  ? visible.nodes.filter((n) => !n.isOrg && (schedule.nodeAt.get(n.id) ?? Infinity) <= clock.shown).length
                  : visible.nodes.filter((n) => !n.isOrg).length
              }
              ties={schedule ? countsAt(schedule, clock.shown).pairs : visible.pairs.length}
              updated={updates[0]?.date}
            />
          )}

          {loaded && !empty && (
            <ViewChips
              view={view}
              years={years}
              timeMode={timeMode}
              onTimeMode={setTimeMode}
              nameOf={nameOf}
              onView={(v) => {
                if (v.kind !== 'world') setSelection(null);
                setView(v);
              }}
              onYears={setYears}
            />
          )}

          {loaded && !empty && !orgChart && onMap &&
            (schedule ? (
              <PlaybackBar
                schedule={schedule}
                t={clock.shown}
                playing={clock.playing}
                speed={clock.speed}
                originName={schedule.origin ? nameOf(schedule.origin) : null}
                onMode={(m) => startPlayback(m, m === 'grow' ? (selectedNodeId ?? schedule.origin ?? null) : null)}
                onPlay={clock.toggle}
                onSeek={clock.seek}
                onSpeed={clock.setSpeed}
                onClose={stopPlayback}
              />
            ) : (
              <PlayButton onClick={() => startPlayback('history')} />
            ))}

          {loaded && !empty && spotlight && (
            <SpotlightBar members={spotlight.core.size} outsiders={spotlight.outsiders} added={extras} onToggle={toggleExtra} />
          )}

          {menu && (
            <Menus
              menu={menu}
              onClose={closeMenu}
              view={view}
              onView={(v) => {
                setView(v);
                setSelection(null);
                closeMenu();
              }}
              groupCounts={groups}
              camps={camps}
              selectedNode={selectedNodeId ? (byId.get(selectedNodeId) ?? null) : null}
              onWorld={openWorld}
              counts={counts}
              hidden={hidden}
              onToggleFamily={toggleFamily}
              onAllFamilies={(v) => setHidden(v ? new Set() : new Set(EDGE_FAMILIES.map((f) => f.id)))}
              showSuggested={showSuggested}
              onShowSuggested={setShowSuggested}
              colorAll={colorAll}
              onColorAll={setColorAll}
              showPhotos={showPhotos}
              onShowPhotos={setShowPhotos}
              showOrgs={showOrgs}
              onShowOrgs={setShowOrgs}
              leanMode={leanMode}
              onLeanMode={setLeanMode}
              forces={forces}
              onForces={setForces}
              years={years}
              span={span}
              onYears={setYears}
              stats={stats}
              live={live}
              lastUpdated={lastUpdated}
              onFit={() => {
                fgRef.current?.zoomToFit(500, 50);
                closeMenu();
              }}
              updates={updates}
              unseen={unseenAtOpen}
              nameOf={nameOf}
              hasNode={(id) => byId.has(id)}
              onPickPerson={(id) => {
                closeMenu();
                focusNode(id);
              }}
              onExport={
                exportable
                  ? () =>
                      graphWrapRef.current &&
                      void exportGraphPng(graphWrapRef.current, { background: BACKGROUND, hidden, counts })
                  : undefined
              }
            />
          )}
        </div>

        <SidePanel
          layout={layout}
          selection={selection}
          nodes={graph.nodes}
          links={graph.links}
          onSelect={(s) => (s?.kind === 'node' ? focusNode(s.id) : setSelection(s))}
          onWorld={openWorld}
          onGrow={(id) => startPlayback('grow', id)}
          comparison={comparison}
          onCompare={openCompare}
          workplaces={workplaces}
          pullTools={pullTools}
          backingTools={backingTools}
          riftOf={riftOf}
          foldKey={foldKey}
          onClose={() => (selection ? setSelection(null) : setView({ kind: 'all' }))}
        />
      </main>

      {layout === 'sheet' && (
        <TabBar
          menu={menu}
          onMenu={openMenu}
          onMap={() => {
            closeMenu();
            setSelection(null);
          }}
          viewActive={view.kind !== 'all'}
          filtersActive={filtersActive}
          unseen={unseen}
        />
      )}
    </div>
  );
}
