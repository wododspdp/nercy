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
 * Парсит и валидирует TaskDSL. Гарантии:
 *  - неизвестные ключи/теги → reject (zod .strict + enum);
 *  - v1-задачи без mode/runBudget/syllabusTags парсятся (дефолты);
 *  - narrative ≤ 6 строк;
 *  - все out.to и source.route ссылаются на существующие станции или сток;
 *  - min ≤ max в решениях (в схеме).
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

  // ИНВАРИАНТ «LLM/автор не считает»: frontier и solutionExists — прерогатива solver.
  // Автор/генератор НЕ вправе их присылать (иначе можно подсунуть выдуманные числа).
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  if (Array.isArray(raw['frontier']) && (raw['frontier'] as unknown[]).length > 0) {
    issues.push({ path: 'frontier', message: 'frontier считает solver — автор/LLM не задаёт' });
  }
  if ('solutionExists' in raw) {
    issues.push({ path: 'solutionExists', message: 'solutionExists определяет solver — автор не задаёт' });
  }

  // narrative ≤ 6 строк (устойчиво к CRLF/висячему переводу)
  if (task.narrative.replace(/\r/g, '').replace(/\n+$/, '').split('\n').length > 6) {
    issues.push({ path: 'narrative', message: 'narrative > 6 строк' });
  }

  /*
   * 🔴 ТЕКСТ ЗАДАЧИ НЕ ВПРАВЕ ОБЕЩАТЬ ДРУГОЙ ПОРОГ, ЧЕМ СУДИТ ГЕЙТ.
   *
   * ЗАМЕР 2026-08-11 по CURATED: из 11 задач, называющих порог в тексте,
   * РАЗОШЛИСЬ ТРИ — t1-buffer-ward («p95 ≤ 12» при slo 11), t2-buffer-sizing
   * («≤ 18» при slo 12), t2-two-streams («≤ 9» при slo 10). Игрок видит оба
   * числа в ОДНОЙ панели (LeftPanel рисует narrative и рядом «SLO: p95 ≤ …»),
   * и там, где текст мягче факта, он строит недостаточную систему, а где строже —
   * переплачивает за запас, которого гейт не требует.
   *
   * Проверка стоит в ВАЛИДАТОРЕ, а не в тесте курированного банка, намеренно:
   * тот же дефект возможен у сгенерированных задач, а гейт в одном месте
   * означает, что мимо него читают все остальные входы.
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

  // ссылочная целостность: каждый out.to и source.route → станция или (неявный) сток
  const stationIds = new Set(task.stations.map((s) => s.id));
  /**
   * Ф54-tr: узлы-задержки — такие же полноправные узлы, как станции. Если не
   * считать их «известными», цель ребра в дорогу молча превратится в СТОК:
   * `buildNetwork` создаст сток с этим id, заявки будут уходить из системы на
   * въезде, а время цикла окажется коротким и правдоподобным.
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

  // источник должен указывать на станцию
  if (!stationIds.has(task.source.route)) {
    issues.push({ path: 'source.route', message: `route "${task.source.route}" — не станция` });
  }
  // хотя бы один выход должен вести в сток (не-станцию), иначе поток некуда девать
  const hasSink = [...referenced].some((id) => !knownIds.has(id));
  if (!hasSink) {
    issues.push({ path: 'stations', message: 'нет выхода в сток (все out.to — станции)' });
  }
  // сумма prob на каждой станции ≈ 1
  for (const st of task.stations) {
    const sum = st.out.reduce((a, e) => a + e.prob, 0);
    if (Math.abs(sum - 1) > 1e-6) {
      issues.push({ path: `stations.${st.id}.out`, message: `Σprob=${sum.toFixed(3)} ≠ 1` });
    }
  }
  // ── Ф54-tr: те же требования к дорогам ──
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
   * Один id на станцию и дорогу — не «переопределение», а ДВА РАЗНЫХ узла с
   * одним именем в одной сети: движок получил бы обоих, а ссылки разошлись бы
   * молча (кто из них цель ребра — решал бы порядок в массиве).
   */
  for (const id of transitIds) {
    if (stationIds.has(id)) {
      issues.push({ path: `transits.${id}`, message: `id "${id}" занят станцией` });
    }
  }
  // дубликаты id станций
  if (stationIds.size !== task.stations.length) {
    issues.push({ path: 'stations', message: 'дубликаты id станций' });
  }
  /**
   * Ф54-rt — МЁРТВАЯ ОЧЕРЕДЬ. Проверяется ровно то, чем она отличается от
   * обычного стока: потеря обязана быть ВИДИМОЙ и отдельной.
   *
   * `dlq`, совпавший с именем станции или дороги, — это не «сложим потери туда»,
   * а два разных узла с одним именем: движок получил бы и рабочий узел, и
   * мёртвую очередь, а метрики потерь смешались бы с метриками работы.
   */
  /**
   * Ф54-fj — РАСЩЕПЛЕНИЕ И СБОРКА. Ошибки здесь тихие особым образом: ветвь,
   * которая не ведёт в барьер, не «падает» — родитель просто ЖДЁТ ЕЁ ВЕЧНО, и
   * на метриках это выглядит как «система не справляется», а не как ошибка
   * постановки. Поэтому всё проверяется до прогона.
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
     * `require` больше числа ветвей = барьер, который не соберётся НИКОГДА:
     * заявки копились бы в нём молча, а время цикла ушло бы в бесконечность
     * без единого слова о причине.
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
       * 🔴 Найдено МУТАЦИЕЙ и проверено замером: движок исполняет повторы на
       * рёбрах СТАНЦИЙ (Ф29), а выход дороги их не обрабатывает — заявка просто
       * едет дальше. Замер: dlqCount = 0 при политике, которая должна была
       * отправлять в возврат ~9 % потока. Молча принятое поле = «надёжность
       * настроена», которой нет; поэтому отказ, а не выдуманная поддержка.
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
       * 🔴 HIGH-1 (найдено вторым независимым ревью, подтверждено замером):
       * ПОВТОР В ДРУГОЙ УЗЕЛ ЗНАЧИТ НЕ ТО, ЧТО ЧИТАЕТ АВТОР.
       *
       * В движке доставка в другой узел — это УСПЕХ (`sim.ts`, `clearAttempts`),
       * и попытка засчитывается неудачной только когда цель НЕ ПРИНЯЛА, то есть
       * при переполненном входном буфере. Если у цели буфер бесконечен, она
       * принимает всегда — и политика не срабатывает НИ РАЗУ.
       *
       * Замер (λ=0.9, maxAttempts=2, одна и та же политика):
       *   буфер цели ∞ → dlqCount = 0,    throughput 0.895
       *   буфер цели 0 → dlqCount = 6421, throughput 0.557
       *   буфер цели 2 → dlqCount = 2797, throughput 0.748
       *
       * Опасность именно учебная: «рекламация → ПЕРЕДЕЛКА → снова обработка,
       * после N кругов в брак» — самая ходовая формулировка, и она молча даёт
       * нули, подтверждая заблуждение «повторы бесплатны». Для дорог этот же
       * случай уже отвергается явным текстом; здесь он принимался.
       *
       * Повтор «попытка обработки не удалась» моделируется САМО-ПЕТЛЁЙ.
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
   * DLQ, совпавшая со стоком, — та же беда с другой стороны: исчерпавшие
   * попытки попали бы в общий выход и зачлись как благополучно обслуженные.
   */
  for (const id of dlqNames) {
    if (referenced.has(id) && !knownIds.has(id)) {
      issues.push({ path: 'stations', message: `dlq "${id}" используется и как обычный выход — потери смешались бы с успехом` });
    }
  }

  // predict-режим: predictStationId (если задан) должен ссылаться на станцию
  if (task.predictStationId !== undefined && !stationIds.has(task.predictStationId)) {
    issues.push({ path: 'predictStationId', message: `"${task.predictStationId}" — не станция` });
  }
  // predict/estimate: конфиг ФИКСИРОВАН (игрок предсказывает/оценивает, не строит) —
  // servers.min==max и буфер не решается. Иначе setServers/setBuffer «подгонят» систему.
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

  // достижимость стока из КАЖДОЙ станции (обратный BFS от стоков): иначе поток
  // зациклится и утечёт только через предохранитель maxVisits.
  const canReachSink = new Set<string>();
  let changed = true;
  /*
   * Ф54-tr: путь до стока может идти ЧЕРЕЗ дорогу. Если её не учитывать,
   * станция, отдающая поток в дорогу, объявлялась бы «не достигает стока» — та
   * же ложная ошибка на каждой корректной сети, что уже ловили в конструкторе.
   */
  const outOf = new Map<string, Array<{ to: string }>>([
    ...task.stations.map((s) => [s.id, s.out] as const),
    ...transits.map((t) => [t.id, t.out] as const),
    // Ф54-fj: путь до стока идёт и через сборку; расщепитель «выходит» в свои ветви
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
   * Ф54-fj: КАЖДАЯ ветвь обязана дойти до барьера.
   *
   * Ветвь, уходящая мимо сборки, не даёт ошибки в прогоне: собранный родитель
   * просто НИКОГДА не дождётся её. На метриках это неотличимо от перегрузки —
   * время цикла растёт, заявки копятся, — и человек чинил бы мощность там, где
   * сломана топология.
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
