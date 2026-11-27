/**
 * Binary min-heap of events. The key is (time, seq).
 * The tie-break on seq removes non-determinism at equal timestamps:
 * events with the same time are processed in the order they were scheduled.
 */

export interface SimEvent {
  time: number;
  seq: number;
  /** `res_shift` — a PERSON's shift change (`nodeId` holds the resource id, not a node id) */
  /** `transit_done` — a unit finished travelling through a delay node (there is no queue there) */
  /** `batch_timeout` / `batch_depart` — batch release by timeout / by trip schedule */
  kind: 'arrival' | 'service_end' | 'retry_arrive' | 'abandon' | 'staffing' | 'res_shift'
    | 'transit_done' | 'batch_timeout' | 'batch_depart'
    /** arrival by appointment: the actual arrival A = T + L (`entityId` holds the index of the pending appointment) */
    | 'appt_arrive'
    /** a rule's reaction delay expired (`nodeId` — rule id, `qseq` — alarm number) */
    | 'rule_engage'
    /** schedule step of a shared asset (`nodeId` — asset id) */
    | 'asset_shift'
    /** failure / end of repair / maintenance-window boundary of an asset (`nodeId` — asset id) */
    | 'asset_fail' | 'asset_repair' | 'asset_maint'
    /** an asset held across a path segment was released — hand it out to those waiting (`nodeId` — asset id) */
    | 'asset_free';
  nodeId: string;
  /** index of the shift-schedule step that takes effect */
  stepIndex?: number;
  /** for service_end — id of the served entity */
  entityId?: number;
  /**
   * Enqueue sequence number. An abandonment event cannot be cancelled (the
   * heap has no removal), so it checks whether the item IS STILL WAITING in
   * exactly the enqueue it was scheduled for. Otherwise an "echo" would fire:
   * the item got served, moved on, joined another queue — and the stale event
   * would pull it out of there.
   */
  qseq?: number;
  /** index of the server freed at service_end */
  server?: number;
  /** for retry_arrive — the station that owns the edge with the retry policy */
  fromId?: string;
}

export class EventHeap {
  private data: SimEvent[] = [];

  get size(): number {
    return this.data.length;
  }

  private less(a: SimEvent, b: SimEvent): boolean {
    if (a.time !== b.time) return a.time < b.time;
    return a.seq < b.seq;
  }

  push(ev: SimEvent): void {
    const d = this.data;
    d.push(ev);
    let i = d.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.less(d[i]!, d[parent]!)) {
        [d[i], d[parent]] = [d[parent]!, d[i]!];
        i = parent;
      } else break;
    }
  }

  pop(): SimEvent | undefined {
    const d = this.data;
    const n = d.length;
    if (n === 0) return undefined;
    const top = d[0]!;
    const last = d.pop()!;
    if (n > 1) {
      d[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = 2 * i + 2;
        let smallest = i;
        if (l < d.length && this.less(d[l]!, d[smallest]!)) smallest = l;
        if (r < d.length && this.less(d[r]!, d[smallest]!)) smallest = r;
        if (smallest === i) break;
        [d[i], d[smallest]] = [d[smallest]!, d[i]!];
        i = smallest;
      }
    }
    return top;
  }
}
