/**
 * HONEYCOMB MAP. One interaction — tapping a node — and it does exactly what
 * the platform's operations map does: highlights the node's BRANCH in both
 * directions (what it depends on and what it affects) and dims the rest of the
 * map. There are no permanent arrows — thirty lines on screen read as a web.
 *
 * The visual language comes from the same place: a zone backdrop with a label
 * and a counter, a cell made of a ring and a body, the zone icon stroked
 * inside, and the state level as a separate glyph in the corner.
 *
 * Three state channels (WCAG 1.4.1): fill colour, stroke width and a GLYPH.
 * Colour is never the only carrier of meaning here — the map also reads in a
 * black-and-white frame.
 *
 * Node names are not on the map at all: see `MAP_PADDING_FACTOR` in
 * honeycomb.ts — on a phone, text inside a cell comes out at ~7 px. The full
 * list lives in the legend below the map, the selected node's name is the
 * heading of the node panel right below the map, and the name under the cursor
 * is in the `<title>` tooltip.
 *
 * 🔴 THE SELECTED NODE'S NAME IS NOT DRAWN ON THE MAP. A line under the cell
 * overlapped neighbouring cells and the zone label: measured in Chromium at
 * 360/375/390 px, 15 of 18 nodes hit a neighbour or a label. There is no free
 * room next to any cell for a line a third of the map wide, and the panel
 * heading (`NodeSheet`) with the same name sits right below the map in the
 * same column at any width — a second copy of the name added nothing and only
 * covered the map.
 */
import { useEffect, useMemo, useState } from 'react';
import { COPY } from '../config/copy.js';
import { MOTION } from '../config/motion.js';
import { nodeById, TREE_CORE, TREE_NODES } from '../config/template-tree.js';
import { zoneIcon } from '../config/zone-icons.js';
import { branchOf, edgeKey, nameToShow } from '../logic/branch.js';
import { cascadeDelay, indexInLevel, levelSizes, painStyle, type Diagnosis } from '../logic/diagnose.js';
import { edgePath, hexPoints, HEX_R, layoutTree } from '../logic/honeycomb.js';

export type MapMode = 'sick' | 'healthy';

/**
 * Glyph for a node that changes in the "as it could be" frame. A separate mark
 * rather than a colour: the map must read in a black-and-white frame (WCAG
 * 1.4.1), and "became calm" must differ from "was already calm" without
 * relying on colour.
 */
export const MEND_MARK = '✓';

export interface HoneycombTreeProps {
  diagnosis: Diagnosis;
  mode: MapMode;
  selected: string | null;
  onSelect: (nodeId: string) => void;
  /** changes when the cascade restarts — otherwise the CSS animation does not replay */
  runKey: number;
}

/** Zone icon inside a cell: the 24×24 grid is mapped to map units. */
function ZoneGlyph({ zone, x, y }: { zone: Parameters<typeof zoneIcon>[0]; x: number; y: number }): JSX.Element {
  const scale = (HEX_R * 1.05) / 24;
  return (
    <g className="hx-ic" transform={`translate(${x} ${y}) scale(${scale}) translate(-12 -12)`} aria-hidden="true">
      {zoneIcon(zone).map((d) => (
        <path key={d} d={d} />
      ))}
    </g>
  );
}

export function HoneycombTree({ diagnosis, mode, selected, onSelect, runKey }: HoneycombTreeProps): JSX.Element {
  const layout = useMemo(() => layoutTree(), []);
  const delays = useMemo(() => {
    const idx = indexInLevel(diagnosis.nodes);
    const sizes = levelSizes(diagnosis.nodes);
    const map = new Map<string, number>();
    for (const n of diagnosis.nodes) {
      map.set(n.nodeId, cascadeDelay(n, idx.get(n.nodeId) ?? 0, MOTION, sizes.get(n.level) ?? 1));
    }
    return map;
  }, [diagnosis]);

  /** hover only affects the label; selecting a branch is done by click */
  const [hovered, setHovered] = useState<string | null>(null);

  /**
   * 🔴 RESET HOVER WHEN THE MAP IS REBUILT. The cell group is recreated by the
   * `runKey`/`mode` key; the focused element is removed without a `focusout`,
   * so `hovered` used to survive: the node name and zone label stayed on a cell
   * nobody was touching until the next hover.
   */
  useEffect(() => {
    setHovered(null);
  }, [mode, runKey]);

  const sick = mode === 'sick';
  const coords = useMemo(() => new Map(layout.nodes.map((n) => [n.id, n])), [layout]);

  /**
   * Branch of the selected node: what to dim and which links to show.
   *
   * 🔴 NO FOCUS in "as it could be". With a node selected, the frame of the
   * connected system was shown with eleven of eighteen nodes dimmed to a
   * quarter — the very thing this mode exists to show came out taken apart.
   * And there was almost nowhere to clear the selection: the chip legend is
   * replaced by text in this mode.
   */
  const branch = useMemo(() => (selected && sick ? branchOf(selected) : null), [selected, sick]);

  // the rule lives in logic and is locked by a test — it cannot be checked in markup;
  // the node name is not drawn on the map, it is used to pick the active zone
  const named = nameToShow(selected, hovered, branch !== null);
  const namedNode = named ? nodeById(named) : undefined;

  const zoneHits = useMemo(() => {
    const hit = new Map<string, number>();
    for (const n of diagnosis.nodes) hit.set(n.zone, (hit.get(n.zone) ?? 0) + 1);
    return hit;
  }, [diagnosis]);

  /**
   * 🔴 "AS IT COULD BE" SHOWS THE DIFFERENCE, NOT EMPTINESS. An earlier version
   * erased all differences: eighteen identical cells with the "calm" glyph and
   * zones without counters. On the live page this read as "it removes
   * everything" — a frame with nothing to look at says nothing.
   *
   * Now this mode highlights EXACTLY the nodes that change (the "became calm"
   * glyph and a calm ring), while those that are already fine recede. The set
   * is the same as in "as is" — otherwise the two frames would describe
   * different maps.
   */
  const mending = !sick && diagnosis.nodes.length > 0;

  const zoneSize = useMemo(() => {
    const size = new Map<string, number>();
    for (const n of TREE_NODES) size.set(n.zone, (size.get(n.zone) ?? 0) + 1);
    return size;
  }, []);

  return (
    <div className="map">
      <svg
        viewBox={layout.viewBox}
        className={[branch ? 'focused' : '', mending ? 'mending' : ''].filter(Boolean).join(' ')}
        /*
         * 🔴 NOT `role="img"`. That role makes children presentational: eighteen
         * cells stayed in the tab order, but their names, state and `aria-pressed`
         * never reached assistive technology — the user went through 18 stops, each
         * announced as a single picture. `group` keeps both the map label and access
         * to its content.
         */
        role="group"
        aria-label={
          sick
            ? `Карта процессов: задето участков ${diagnosis.affected} из ${diagnosis.total}`
            : mending
              ? `Карта процессов в связном состоянии: перестают терять ${diagnosis.affected} участков из ${diagnosis.total}`
              : 'Карта процессов в связном состоянии'
        }
        style={{ ['--sw' as string]: `${MOTION.compareSwitch}ms`, ['--ignite' as string]: `${MOTION.nodeIgnite}ms` }}
      >
        {/*
          Zone backdrops: a group reads as an area rather than a random trio of
          cells. Only the zone the person is currently working with gets a label
          on the map. Measured: six permanent labels around the circle overlap
          cells of neighbouring clusters at any font size large enough to be
          readable; the full zone list lives below the map as plain text.
        */}
        <g className="zones" aria-hidden="true">
          {layout.zones.map((z) => {
            /* the zone counter lives in both modes: in "as is" it says "affected",
               in "as it could be" — "this many change here". Zeroing it in the
               second frame would mean showing a different map. */
            const hits = sick || mending ? zoneHits.get(z.id) ?? 0 : 0;
            const active = namedNode?.zone === z.id;
            return (
              <g key={z.id} className={`zone${hits > 0 ? ' touched' : ''}${active ? ' active' : ''}`}>
                <polygon points={hexPoints(z.x, z.y, z.r)} />
                {active && (
                  <text className="zone-cap" x={z.labelX} y={z.labelY} textAnchor={z.labelAnchor}>
                    {z.title}
                    {hits > 0 ? ` · ${hits}/${zoneSize.get(z.id) ?? 0}` : ''}
                  </text>
                )}
              </g>
            );
          })}
        </g>

        {/* first-order links: the line itself means "drags along" */}
        <g key={`edges-${runKey}-${mode}`}>
          {layout.edges.map((e) => {
            const hot = sick && diagnosis.byId.has(e.from) && diagnosis.byId.has(e.to);
            const inBranch = branch?.edges.has(edgeKey(e.from, e.to)) ?? false;
            return (
              <path
                key={`${e.from}~${e.to}`}
                className={`edge${hot ? ' hot' : ''}${inBranch ? ' on' : ''}`}
                d={edgePath(e)}
                fill="none"
              />
            );
          })}
        </g>

        {/* core: the label at the centre of the map */}
        <g className="core" aria-hidden="true">
          <polygon points={hexPoints(layout.core.x, layout.core.y, HEX_R * 0.82)} />
          <text x={layout.core.x} y={layout.core.y + 4} textAnchor="middle">
            {sick ? '△' : '○'}
          </text>
        </g>

        <g key={`nodes-${runKey}-${mode}`}>
          {TREE_NODES.map((node) => {
            const at = coords.get(node.id);
            if (!at) return null;
            const hit = diagnosis.byId.get(node.id);
            const pain = sick && hit ? hit.pain : 0;
            const style = painStyle(pain);
            /* a node that actually CHANGES in this frame (was affected — becomes
               calm). Only these carry the meaning of the second frame. */
            const mend = mending && Boolean(hit);
            const classes = [
              'hx',
              sick && hit ? `pain-${pain}` : '',
              sick ? '' : 'healthy',
              mend ? 'mend' : '',
              selected === node.id ? 'sel' : '',
              branch?.lit.has(node.id) ? 'on' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <g
                key={node.id}
                className={classes}
                role="button"
                tabIndex={0}
                aria-pressed={selected === node.id}
                aria-label={`${node.title}: ${sick && hit ? style.label : mend ? COPY.result.nodeMendLabel : 'спокойно'}`}
                /* tapping the selected node again clears the selection: otherwise there
                   is no way out of the map — focus mode stuck until a restart */
                onClick={() => onSelect(selected === node.id ? '' : node.id)}
                onMouseEnter={() => setHovered(node.id)}
                onMouseLeave={() => setHovered((cur) => (cur === node.id ? null : cur))}
                onFocus={() => setHovered(node.id)}
                onBlur={() => setHovered((cur) => (cur === node.id ? null : cur))}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    onSelect(selected === node.id ? '' : node.id);
                  }
                }}
              >
                {/*
                  🔴 THE CASCADE LIVES ON THE INNER GROUP, BRANCH DIMMING ON THE CELL
                  ITSELF. `animation: … both` holds its opacity value for the element's
                  lifetime and overrides any ordinary rule: while the ignition sat on
                  `.hx`, focus mode simply did not dim affected nodes, and moving the
                  dimming into the animation would restart the wave on every click.
                  Two channels — two targets.
                */}
                <g
                  className={`hx-in${sick && hit ? ' cascade lit' : ''}`}
                  style={hit && sick ? { ['--delay' as string]: `${delays.get(node.id) ?? 0}ms` } : undefined}
                >
                  {/* the ring carries the state colour, the body is the surface under the icon */}
                  <polygon className="hx-ring" points={hexPoints(at.x, at.y, HEX_R * 0.98)} />
                  <polygon className="hx-body" points={hexPoints(at.x, at.y, HEX_R * 0.84)} />
                  <ZoneGlyph zone={node.zone} x={at.x} y={at.y} />
                {/*
                  The state level is a separate glyph in the cell's corner, not the
                  colour of the zone icon: the zone icon must stay recognisable and
                  the level must read without colour. The colour goes through a
                  token: a token of a removed light palette once stood here, the
                  invalid variable collapsed fill to black, and the glyphs vanished
                  on the black background. Locked in `tokens.test.ts`. The comment
                  sits outside the tag: inside the attribute list it breaks the
                  build, and tests do not see that.
                */}
                {/* the level glyph sits INSIDE the cell body: measured at an offset of
                    0.44·R, the ring edge clipped it and only a corner of the diamond remained */}
                <text
                  className="mark"
                  x={at.x + HEX_R * 0.34}
                  y={at.y - HEX_R * 0.3}
                  textAnchor="middle"
                  style={{ fill: sick && hit ? style.color : mend ? 'var(--mend)' : 'var(--calm)' }}
                >
                  {sick && hit ? style.mark : mend ? MEND_MARK : '·'}
                </text>
                </g>
                {/*
                  🔴 KEYBOARD FOCUS IS THE CELL'S OWN OUTLINE, NOT A RECTANGLE.
                  Measured on an iPhone (in-app browser, 375 px) and in Chromium with
                  touch emulation: after a tap the cell received focus and the browser
                  drew its default `outline: auto 5px` — a black rounded frame around
                  the group's bounding box, on top of neighbouring cells. The frame is
                  removed in CSS for any focus, and the visible keyboard indicator is
                  this outline, lit only on `:focus-visible` (tap and mouse do not
                  trigger it). It sits outside `.hx-in`: the cascade keeps opacity 0
                  there until its turn.
                */}
                <polygon className="hx-focus" points={hexPoints(at.x, at.y, HEX_R * 1.04)} aria-hidden="true" />
                <title>{node.title}</title>
              </g>
            );
          })}
        </g>
      </svg>
      {/*
        🔴 ON A PHONE, ZONE LABELS LIVE BELOW THE MAP, NOT ON IT. Measured at
        390 px: for a label to reach the product minimum (13 px), its font size
        in map units has to be so large that the line lands on cells of a
        neighbouring cluster. The size cannot be reduced (that same minimum), so
        on a narrow screen the zone list moves to plain text where there is
        room, and on a wide screen it stays on the map. The switch is in CSS;
        the markup is the same.
      */}
      <ul className="zone-legend">
        {layout.zones.map((z) => {
          /* the same measure as on the map itself: on a narrow screen this list is
             the only zone labelling, and zeroing it in the second frame would blank
             the frame exactly where a phone user is looking */
          const hits = sick || mending ? zoneHits.get(z.id) ?? 0 : 0;
          return (
            <li key={z.id} className={hits > 0 ? 'touched' : ''}>
              {z.title}
              {hits > 0 ? ` · ${hits}/${zoneSize.get(z.id) ?? 0}` : ''}
            </li>
          );
        })}
      </ul>
      <p className="map-cap">
        {sick
          ? `${TREE_CORE.title}: задето ${diagnosis.affected} из ${diagnosis.total} участков`
          : mending
            ? `${TREE_CORE.title}: собраны те же ${diagnosis.affected} участков из ${diagnosis.total}`
            : `${TREE_CORE.title}: ${TREE_CORE.healthy}`}
      </p>
    </div>
  );
}

/** Node list below the map: names in a large font size and proper tap targets. */
export function NodeLegend({
  diagnosis,
  selected,
  onSelect,
  mode = 'sick',
}: {
  diagnosis: Diagnosis;
  selected: string | null;
  onSelect: (nodeId: string) => void;
  /**
   * 🔴 THE LIST LIVES IN BOTH MODES. It used to be replaced by a single phrase
   * in "as it could be", and the only way into a node's details was tapping a
   * 35×40 px cell — the second frame stayed unreadable and had no way out. Here
   * it is the same node list, but the level is named "will become calm":
   * printing "loses the most" in the frame of a connected system would be a lie.
   */
  mode?: MapMode;
}): JSX.Element {
  const mend = mode === 'healthy';
  /**
   * 🔴 GLYPH KEY. The SVG has no text labels, and the chips carry the symbols
   * ◆ ▲ ▫ · which were explained nowhere. The reader saw a web of nameless
   * hexagons. The labels always existed in code (`PAIN_STYLES.label`) but were
   * never shown on screen.
   *
   * Only the levels actually present on the map are shown: a four-item legend
   * when two are in use is noise.
   */
  const степени = [3, 2, 1, 0].filter((p) => diagnosis.nodes.some((d) => d.pain === p)) as Array<0 | 1 | 2 | 3>;

  if (mend) {
    return (
      <div className="chips">
        <div className="chips-key">
          <span className="key-item">
            <span className="glyph" aria-hidden="true" style={{ color: 'var(--mend)' }}>
              {MEND_MARK}
            </span>
            {COPY.result.nodeMendLabel}
          </span>
        </div>
        {diagnosis.nodes.map((d) => {
          const node = nodeById(d.nodeId);
          if (!node) return null;
          return (
            <button
              key={d.nodeId}
              type="button"
              className={`chip mend${selected === d.nodeId ? ' on' : ''}`}
              aria-pressed={selected === d.nodeId}
              aria-label={`${node.title} — ${COPY.result.nodeMendLabel}`}
              onClick={() => onSelect(selected === d.nodeId ? '' : d.nodeId)}
            >
              <span className="glyph" aria-hidden="true" style={{ color: 'var(--mend)' }}>
                {MEND_MARK}
              </span>
              {node.title}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div className="chips">
      <div className="chips-key">
        {степени.map((p) => {
          const st = painStyle(p);
          return (
            <span key={p} className="key-item">
              <span className="glyph" aria-hidden="true" style={{ color: st.color }}>
                {st.mark}
              </span>
              {st.label}
            </span>
          );
        })}
      </div>
      {diagnosis.nodes.map((d) => {
        const node = nodeById(d.nodeId);
        if (!node) return null;
        const style = painStyle(d.pain);
        return (
          <button
            key={d.nodeId}
            type="button"
            className={`chip${selected === d.nodeId ? ' on' : ''}`}
            aria-pressed={selected === d.nodeId}
            aria-label={`${node.title} — ${style.label}`}
            onClick={() => onSelect(selected === d.nodeId ? '' : d.nodeId)}
          >
            <span className="glyph" aria-hidden="true" style={{ color: style.color }}>
              {style.mark}
            </span>
            {node.title}
          </button>
        );
      })}
    </div>
  );
}
