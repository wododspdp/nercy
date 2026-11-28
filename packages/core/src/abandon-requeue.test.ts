/**
 * The `qseq` check in the `abandon` handler was defensive and unprotected by tests — removing it broke no test.
 * The narrow case it exists for: RE-ENTRY into the queue of THE SAME node (a rework loop). There `qref` already
 * holds the item's new entry, and the stale abandonment timer would take the item away before its real deadline.
 *
 * Deterministic schedule (time from the first arrival t0; A — one server, service 1; rework R — 0.1;
 * patience 2; arrivals every 0.5; after the first pass through A the item is tagged and goes via R to A once more,
 * a tagged item goes to the exit):
 *   0    — #1 in service at A [0, 1]
 *   0.5  — #2 joins the queue of A, abandonment timer at 2.5
 *   1    — #2 in service at A [1, 2], waited 0.5 — the timer is void; #1 goes to rework R [1; 1.1], then to the queue of A
 *   2    — #1 in service at A [2, 3]; #2 goes to rework R [2; 2.1]
 *   2.1  — #2 is in the queue of A AGAIN, remaining patience 1.5 → new timer at 3.6
 *   2.5  — the OLD timer of #2 fires: the item is alive and in the queue of A, but it is a different enqueue — skipped
 *   3    — #2 in service at A [3, 4], before its deadline 3.6 — it got served
 * Without the `qseq` check #2 abandons at 2.5: 1 abandoned, 1 departed.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from './sim.js';

describe('Б-7: старый таймер ухода при ПОВТОРНОЙ очереди того же узла', () => {
  it('петля доработки: заявка не уходит по таймеру прошлой постановки', () => {
    const r = simulate({
      nodes: [
        {
          id: 'SRC', kind: 'source',
          interarrival: { kind: 'deterministic', mean: 0.5 },
          patience: { kind: 'deterministic', mean: 2 },
          route: 'A',
          limit: 2,
        },
        {
          id: 'A', kind: 'station', servers: 1, service: { kind: 'deterministic', mean: 1 },
          out: [
            { to: 'R', prob: 1, tag: 'rw', probByTag: { rw: 0 } },
            { to: 'SINK', prob: 0, probByTag: { rw: 1 } },
          ],
        },
        // rework outside A: a direct A→A loop would hand the freed server to the same item and there would be no queue
        { id: 'R', kind: 'station', servers: 10, service: { kind: 'deterministic', mean: 0.1 }, out: [{ to: 'A', prob: 1 }] },
        { id: 'SINK', kind: 'sink' },
      ],
    }, { seed: 1, warmup: 0, horizon: 20 });

    expect(r.arrivals).toBe(2);
    expect(r.abandoned ?? 0).toBe(0); // ← 1 without the `qseq` check
    expect(r.departures).toBe(2);
    // the scene is meaningful: there was waiting at A (the second enqueue of #2 — 0.9), otherwise the timer has nobody to take away
    expect(r.stations.find((s) => s.id === 'A')!.Wq).toBeGreaterThan(0);
  });
});
