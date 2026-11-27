/**
 * Бинарная min-куча событий. Ключ — (time, seq).
 * Tie-break по seq устраняет недетерминизм при равных timestamp (риск R3):
 * события с одинаковым временем обрабатываются в порядке постановки.
 */

export interface SimEvent {
  time: number;
  seq: number;
  /** `res_shift` — Ф50-Б3: смена ЧЕЛОВЕКА (в `nodeId` лежит id ресурса, не узла) */
  /** `transit_done` — Ф53: доехала единица в узле-задержке (очереди там нет) */
  /** `batch_timeout` / `batch_depart` — фаза 8: выпуск партии по таймауту / по расписанию рейса */
  kind: 'arrival' | 'service_end' | 'retry_arrive' | 'abandon' | 'staffing' | 'res_shift'
    | 'transit_done' | 'batch_timeout' | 'batch_depart'
    /** приход по записи: фактический приход A = T + L (в `entityId` — номер ожидающей записи) */
    | 'appt_arrive'
    /** В4: истекла задержка реакции правила (в `nodeId` — id правила, в `qseq` — номер тревоги) */
    | 'rule_engage'
    /** П2.5: ступень расписания совместного ресурса (в `nodeId` — id ресурса) */
    | 'asset_shift'
    /** П2.6: поломка / конец ремонта / граница окна обслуживания ресурса (в `nodeId` — id ресурса) */
    | 'asset_fail' | 'asset_repair' | 'asset_maint'
    /** U2-П9 (Б-860): удерживаемый на отрезке пути ресурс отдан — раздать ждущим (в `nodeId` — id ресурса) */
    | 'asset_free';
  nodeId: string;
  /** Ф50-Б2: индекс ступени расписания смен, которая вступает в силу */
  stepIndex?: number;
  /** для service_end — id обслуженной сущности */
  entityId?: number;
  /**
   * Ф50-Б1: номер постановки в очередь. Событие ухода по нетерпению нельзя
   * отменить (куча без удаления), поэтому оно проверяет, ЖДЁТ ЛИ ЕЩЁ заявка
   * ровно ту постановку, для которой было заведено. Иначе сработало бы «эхо»:
   * заявка дождалась, ушла дальше, встала в другую очередь — и старое событие
   * выдернуло бы её оттуда.
   */
  qseq?: number;
  /** индекс сервера, освобождающегося на service_end */
  server?: number;
  /** для retry_arrive — станция-владелец ребра с политикой повторов */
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
