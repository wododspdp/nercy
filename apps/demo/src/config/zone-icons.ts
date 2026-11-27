/**
 * ZONE ICONS — stroked, on a 24×24 grid, as on the platform's operations map.
 * Edited by the site owner: replacing a path here replaces the icon on the map.
 *
 * Why a stroke and not an emoji or a fill: an emoji is drawn by the system
 * font in its own colours and stops obeying the node state (the same lesson as
 * with the pain glyphs in `diagnose.ts`), and a solid fill in a 36 px cell
 * eats the already faint outline.
 *
 * The icon names the ZONE, not the state. The state is carried by colour,
 * stroke width and a separate level glyph — the map stays readable in a
 * black-and-white frame.
 */
import type { ZoneId } from './template-tree.js';

/** Icon path(s) in 24×24 coordinates; drawn as a stroke, without fill. */
export const ZONE_ICONS: Record<ZoneId, string[]> = {
  // funnel: the flow of requests narrows
  attract: ['M3.5 5h17l-6.6 7.6V19l-3.8 2v-9.4z'],
  // steps going up with an arrow: the deal moving forward
  sales: ['M4 17.5l4.5-4.5 3.5 3.5 6.5-6.5', 'M14.5 10h4.5v4.5'],
  // box: what is assembled and handed over
  deliver: ['M12 3.2l8 4v9.6l-8 4-8-4V7.2z', 'M4 7.2l8 4 8-4', 'M12 11.2V20.8'],
  // bars: money over time
  money: ['M6 20V11', 'M12 20V4.5', 'M18 20v-6.5', 'M3.5 20h17'],
  // a person and a rule side by side
  people: ['M9.5 11.2a3.1 3.1 0 100-6.2 3.1 3.1 0 000 6.2z', 'M3.5 20c0-3.4 2.7-5.6 6-5.6s6 2.2 6 5.6', 'M17.5 6h3M17.5 9.5h3M17.5 13h3'],
  // database cylinder: where everything is kept
  data: ['M12 3.5c4.2 0 7.5 1.2 7.5 2.7v11.6c0 1.5-3.3 2.7-7.5 2.7s-7.5-1.2-7.5-2.7V6.2C4.5 4.7 7.8 3.5 12 3.5z', 'M19.5 6.2c0 1.5-3.3 2.7-7.5 2.7S4.5 7.7 4.5 6.2'],
};

/** Zone icon; an unknown zone is drawn as a dot instead of throwing. */
export function zoneIcon(zone: ZoneId): string[] {
  return ZONE_ICONS[zone] ?? ['M12 12h.01'];
}
