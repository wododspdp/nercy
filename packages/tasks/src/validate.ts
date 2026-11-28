import { TaskDSL, type Task } from './dsl.js';

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface ValidationResult {
  ok: boolean;
  task?: Task;
  issues: ValidationIssue[];
}

/**
 * Parses and validates TaskDSL. Guarantees:
 *  - unknown keys/tags → reject (zod .strict + enum);
 *  - v1 tasks without mode/runBudget/syllabusTags parse (defaults);
 *  - narrative ≤ 6 lines;
 *  - every out.to and source.route refers to an existing station or a sink;
 *  - min ≤ max in decisions (in the schema).
 */
export function validateTask(input: unknown): ValidationResult {
  const parsed = TaskDSL.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    };
  }
  const task = parsed.data;
  const issues: ValidationIssue[] = [];

  // INVARIANT "the LLM/author does not compute": frontier and solutionExists belong to the solver.
  // The author/generator may NOT send them (otherwise made-up numbers could be slipped in).
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  if (Array.isArray(raw['frontier']) && (raw['frontier'] as unknown[]).length > 0) {
    issues.push({ path: 'frontier', message: 'frontier считает solver — автор/LLM не задаёт' });
  }
  if ('solutionExists' in raw) {
    issues.push({ path: 'solutionExists', message: 'solutionExists определяет solver — автор не задаёт' });
  }

  // narrative ≤ 6 lines (robust to CRLF/a trailing newline)
  if (task.narrative.replace(/\r/g, '').replace(/\n+$/, '').split('\n').length > 6) {
    issues.push({ path: 'narrative', message: 'narrative > 6 строк' });
  }

  /*
   * THE TASK TEXT MUST NOT PROMISE A DIFFERENT THRESHOLD THAN THE GATE JUDGES BY.
   *
   * MEASURED on CURATED: of 11 tasks naming a threshold in the text, THREE
   * DIVERGED — t1-buffer-ward ("p95 ≤ 12" with slo 11), t2-buffer-sizing
   * ("≤ 18" with slo 12), t2-two-streams ("≤ 9" with slo 10). The player sees
   * both numbers in ONE panel (LeftPanel renders the narrative with "SLO: p95 ≤ …"
   * next to it); where the text is softer than the fact they build an
   * insufficient system, and where it is stricter they overpay for a margin the
   * gate does not require.
   *
   * The check lives in the VALIDATOR, not in the curated bank test, on purpose:
   * the same defect is possible in generated tasks, and a gate in one place
   * means every other input passes through it.
   */
  const promised = /p95\s*[≤<]=?\s*(\d+(?:[.,]\d+)?)/.exec(task.narrative);
  if (promised && task.slo?.p95LeadTime !== undefined) {
    const said = Number(promised[1]!.replace(',', '.'));
    if (Number.isFinite(said) && said !== task.slo.p95LeadTime) {
      issues.push({
        path: 'narrative',
        message: `текст обещает p95 ≤ ${said}, а гейт судит по slo.p95LeadTime = ${task.slo.p95LeadTime}`,
      });
    }
  }

  // referential integrity: every out.to and source.route → a station or an (implicit) sink
  const stationIds = new Set(task.stations.map((s) => s.id));
  /**
   * Delay nodes are full nodes just like stations. If they are not counted as
   * "known", the target of an edge into a transit silently becomes a SINK:
   * `buildNetwork` creates a sink with that id, requests leave the system on
   * entry, and cycle time comes out short and plausible.
   */
  const transits = task.transits ?? [];
  const transitIds = new Set(transits.map((t) => t.id));
  const forks = task.forks ?? [];
  const joins = task.joins ?? [];
  const knownIds = new Set([
    ...stationIds, ...transitIds, ...forks.map((f) => f.id), ...joins.map((j) => j.id),
  ]);
  const referenced = new Set<string>([task.source.route]);
  for (const st of task.stations) for (const e of st.out) referenced.add(e.to);
  for (const tr of transits) for (const e of tr.out) referenced.add(e.to);
  for (const f of forks) for (const b of f.branches) referenced.add(b);
  for (const j of joins) for (const e of j.out) referenced.add(e.to);

  // the source must point at a station
  if (!stationIds.has(task.source.route)) {
    issues.push({ path: 'source.route', message: `route "${task.source.route}" — не станция` });
  }
  // at least one output must lead to a sink (a non-station), otherwise the flow has nowhere to go
  const hasSink = [...referenced].some((id) => !knownIds.has(id));
  if (!hasSink) {
    issues.push({ path: 'stations', message: 'нет выхода в сток (все out.to — станции)' });
  }
  // the sum of prob at every station ≈ 1
  for (const st of task.stations) {
    const sum = st.out.reduce((a, e) => a + e.prob, 0);
    if (Math.abs(sum - 1) > 1e-6) {
      issues.push({ path: `stations.${st.id}.out`, message: `Σprob=${sum.toFixed(3)} ≠ 1` });
    }
  }
  // ── the same requirements for transits ──
  for (const tr of transits) {
    const sum = tr.out.reduce((a, e) => a + e.prob, 0);
    if (Math.abs(sum - 1) > 1e-6) {
      issues.push({ path: `transits.${tr.id}.out`, message: `Σprob=${sum.toFixed(3)} ≠ 1` });
    }
  }
  if (transitIds.size !== transits.length) {
    issues.push({ path: 'transits', message: 'дубликаты id дорог' });
  }
  /*
   * One id for a station and a transit is not an "override" but TWO DIFFERENT
   * nodes with one name in one network: the engine would get both, and the
   * references would diverge silently (which one an edge targets would depend on
   * array order).
   */
  for (const id of transitIds) {
    if (stationIds.has(id)) {
      issues.push({ path: `transits.${id}`, message: `id "${id}" занят станцией` });
    }
  }
  // duplicate station ids
  if (stationIds.size !== task.stations.length) {
    issues.push({ path: 'stations', message: 'дубликаты id станций' });
  }
  /**
   * DEAD-LETTER QUEUE. What is checked is exactly what distinguishes it from an
   * ordinary sink: the loss must be VISIBLE and separate.
   *
   * A `dlq` that matches the name of a station or transit is not "let's put the
   * losses there" but two different nodes with one name: the engine would get
   * both a working node and a dead-letter queue, and loss metrics would mix with
   * work metrics.
   */
  /**
   * FORK AND JOIN. Errors here are silent in a special way: a branch that does
   * not lead to the join barrier does not "fail" — the parent just WAITS FOR IT
   * FOREVER, and in the metrics it looks like "the system cannot cope", not like
   * a task-definition error. So everything is checked before the run.
   */
  for (const f of forks) {
    for (const b of f.branches) {
      if (!knownIds.has(b)) {
        issues.push({ path: `forks.${f.id}`, message: `ветвь "${b}" — не узел сети` });
      }
    }
    if (new Set(f.branches).size !== f.branches.length) {
      issues.push({ path: `forks.${f.id}`, message: 'ветвь указана дважды: копии заявки пошли бы в один узел' });
    }
  }
  for (const j of joins) {
    const sum = j.out.reduce((a, e) => a + e.prob, 0);
    if (Math.abs(sum - 1) > 1e-6) {
      issues.push({ path: `joins.${j.id}.out`, message: `Σprob=${sum.toFixed(3)} ≠ 1` });
    }
    /*
     * `require` larger than the number of branches = a barrier that will NEVER
     * assemble: requests would pile up in it silently and cycle time would go to
     * infinity without a word about the cause.
     */
    if (j.require !== undefined) {
      const maxBranches = Math.max(0, ...forks.map((f) => f.branches.length));
      if (j.require > maxBranches) {
        issues.push({
          path: `joins.${j.id}.require`,
          message: `нужно ${j.require} ветвей, а расщепитель даёт максимум ${maxBranches} — сборка не состоится никогда`,
        });
      }
    }
  }
  const dlqNames = new Set<string>();
  for (const [where, out, nodeId] of [
    ...task.stations.map((s) => [`stations.${s.id}.out`, s.out, s.id] as const),
    ...transits.map((t) => [`transits.${t.id}.out`, t.out, t.id] as const),
  ]) {
    for (const e of out) {
      const r = (e as { retry?: { maxAttempts: number; dlq: string } }).retry;
      if (r === undefined) continue;
      /*
       * Found by MUTATION and confirmed by measurement: the engine executes retries
       * on STATION edges, while a transit exit does not process them — the request
       * just travels on. Measured: dlqCount = 0 under a policy that should have sent
       * ~9 % of the flow back. A silently accepted field = "reliability is
       * configured" that does not exist; hence a rejection, not pretended support.
       */
      if (where.startsWith('transits.')) {
        issues.push({
          path: where,
          message: 'повторы на выходе дороги не поддержаны движком: политика была бы настройкой без эффекта',
        });
        continue;
      }
      dlqNames.add(r.dlq);
      if (knownIds.has(r.dlq)) {
        issues.push({ path: where, message: `dlq "${r.dlq}" — уже узел сети; мёртвая очередь обязана быть отдельной` });
      }
      /**
       * A RETRY INTO ANOTHER NODE DOES NOT MEAN WHAT THE AUTHOR READS INTO IT
       * (confirmed by measurement).
       *
       * In the engine, delivery to another node is a SUCCESS (`sim.ts`,
       * `clearAttempts`), and an attempt counts as failed only when the target did
       * NOT ACCEPT it, i.e. when its input buffer is full. If the target's buffer is
       * infinite it always accepts — and the policy NEVER fires.
       *
       * Measured (λ=0.9, maxAttempts=2, one and the same policy):
       *   target buffer ∞ → dlqCount = 0,    throughput 0.895
       *   target buffer 0 → dlqCount = 6421, throughput 0.557
       *   target buffer 2 → dlqCount = 2797, throughput 0.748
       *
       * The danger is specifically educational: "complaint → REWORK → processing
       * again, scrap after N rounds" is the most common wording, and it silently
       * yields zeros, confirming the misconception "retries are free". For transits
       * this case is already rejected with an explicit message; here it used to be
       * accepted.
       *
       * A retry meaning "the processing attempt failed" is modelled by a SELF-LOOP.
       */
      if (e.to !== nodeId) {
        const target = task.stations.find((s) => s.id === e.to);
        if (target?.buffer === undefined) {
          issues.push({
            path: where,
            message: `повторы на ребре в «${e.to}» не сработают: повтор в другой узел означает «цель не приняла», `
              + 'а цель принимает всегда (буфер не ограничен). Для «попытка не удалась» нужна САМО-ПЕТЛЯ',
          });
        }
      }
    }
  }
  /*
   * A DLQ that coincides with a sink is the same trouble from the other side:
   * requests that exhausted their attempts would land in the common exit and
   * count as successfully served.
   */
  for (const id of dlqNames) {
    if (referenced.has(id) && !knownIds.has(id)) {
      issues.push({ path: 'stations', message: `dlq "${id}" используется и как обычный выход — потери смешались бы с успехом` });
    }
  }

  // predict mode: predictStationId (if set) must refer to a station
  if (task.predictStationId !== undefined && !stationIds.has(task.predictStationId)) {
    issues.push({ path: 'predictStationId', message: `"${task.predictStationId}" — не станция` });
  }
  // predict/estimate: the config is FIXED (the player predicts/estimates, does not build) —
  // servers.min==max and the buffer is not a decision. Otherwise setServers/setBuffer would "tune" the system.
  if (task.mode === 'predict' || task.mode === 'estimate') {
    for (const st of task.stations) {
      if (st.servers.min !== st.servers.max) {
        issues.push({ path: `stations.${st.id}.servers`, message: 'predict: servers.min==max (конфиг фиксирован)' });
      }
      if (st.buffer && st.buffer.min !== st.buffer.max) {
        issues.push({ path: `stations.${st.id}.buffer`, message: 'predict: buffer.min==max (конфиг фиксирован)' });
      }
    }
  }

  // reachability of a sink from EVERY station (reverse BFS from the sinks): otherwise the flow
  // would loop and leak out only through the maxVisits safety valve.
  const canReachSink = new Set<string>();
  let changed = true;
  /*
   * The path to a sink may go THROUGH a transit. If that is ignored, a station
   * feeding a transit would be declared "does not reach a sink" — the same false
   * error on every correct network that was already caught in the builder.
   */
  const outOf = new Map<string, Array<{ to: string }>>([
    ...task.stations.map((s) => [s.id, s.out] as const),
    ...transits.map((t) => [t.id, t.out] as const),
    // the path to a sink also goes through a join; a fork "exits" into its branches
    ...joins.map((j) => [j.id, j.out] as const),
    ...forks.map((f) => [f.id, f.branches.map((b) => ({ to: b }))] as const),
  ]);
  while (changed) {
    changed = false;
    for (const [id, out] of outOf) {
      if (canReachSink.has(id)) continue;
      for (const e of out) {
        if (!knownIds.has(e.to) || canReachSink.has(e.to)) {
          canReachSink.add(id);
          changed = true;
          break;
        }
      }
    }
  }
  for (const st of task.stations) {
    if (!canReachSink.has(st.id)) {
      issues.push({ path: `stations.${st.id}`, message: 'станция не достигает стока (замкнутый цикл)' });
    }
  }
  for (const tr of transits) {
    if (!canReachSink.has(tr.id)) {
      issues.push({ path: `transits.${tr.id}`, message: 'дорога не достигает стока (замкнутый цикл)' });
    }
  }
  /**
   * EVERY branch must reach the join barrier.
   *
   * A branch that bypasses the join gives no error in a run: the assembled parent
   * simply NEVER gets it. In the metrics this is indistinguishable from
   * overload — cycle time grows, requests pile up — and a person would fix
   * capacity where the topology is broken.
   */
  if (joins.length > 0) {
    for (const f of forks) {
      for (const b of f.branches) {
        const seen = new Set<string>();
        const queue = [b];
        let reachesJoin = false;
        while (queue.length > 0) {
          const cur = queue.shift()!;
          if (seen.has(cur)) continue;
          seen.add(cur);
          if (joins.some((j) => j.id === cur)) { reachesJoin = true; break; }
          for (const e of outOf.get(cur) ?? []) queue.push(e.to);
        }
        if (!reachesJoin) {
          issues.push({
            path: `forks.${f.id}`,
            message: `ветвь "${b}" уходит мимо барьера — собранная заявка не дождётся её никогда`,
          });
        }
      }
    }
  }

  return { ok: issues.length === 0, task: issues.length === 0 ? task : undefined, issues };
}
