/**
 * Фаза 5а «Масштаб 200+»: генератор РЕАЛИСТИЧНОЙ сети для замеров (как в §15.2
 * плана: ветвления, 3 класса, пул людей с навыками, повторы). Детерминирован
 * по параметрам — один и тот же замер повторяется бит-в-бит.
 *
 * Форма: вход S1 делится на `lanes` линий (виды работ) по ~(n−1)/lanes шагов;
 * заявка проходит ОДНУ линию (~20 шагов при 200 узлах), а не все узлы подряд —
 * иначе маршрут в 200 шагов упирается в бюджет событий раньше, чем в скорость.
 * Каждый 7-й шаг — с повтором; люди умеют шаги своей линии.
 *
 * Не для моделей клиента: это стенд производительности.
 */
import { SANDBOX_SINK, type SandboxNet, type SandboxStation, type SandboxResource } from './sandbox.js';

export interface ScaleNetOpts {
  /** число станций (≥ 2) */
  stations: number;
  /** людей в пуле (0 — у станций свои приборы) */
  people: number;
  /** интенсивность входа, шт/ч */
  lambda: number;
  /** классов заявок (по умолчанию 3; 0 — без классов) */
  classes?: number;
  /** линий (по умолчанию 10) */
  lanes?: number;
}

export function scaleNet(o: ScaleNetOpts): SandboxNet {
  const n = Math.max(2, Math.floor(o.stations));
  const lanes = Math.max(1, Math.min(n - 1, o.lanes ?? 10));
  const pooled = o.people > 0;
  const laneOf: number[] = []; // индекс станции (с 2) → линия
  const byLane: string[][] = Array.from({ length: lanes }, () => []);
  for (let i = 2; i <= n; i++) {
    const l = (i - 2) % lanes;
    laneOf[i] = l;
    byLane[l]!.push(`S${i}`);
  }
  const perLaneLambda = o.lambda / lanes;
  const stations: SandboxStation[] = [{
    id: 'S1',
    // вход: ~0.5 загрузки на своих приборах (у пула — как любой шаг)
    serviceMean: pooled ? 0.1 / o.lambda : 0.5 / o.lambda,
    serviceCv: 1,
    servers: 1,
    out: byLane.map((ids) => ({ to: ids[0]!, prob: 1 / lanes })),
    ...(pooled ? { staffedBy: 'pool' as const } : {}),
  }];
  for (const ids of byLane) {
    ids.forEach((id, k) => {
      const next = ids[k + 1] ?? SANDBOX_SINK;
      const i = Number(id.slice(1));
      stations.push({
        id,
        // загрузка шага ~0.4–0.7 от потока своей линии; у пула — так, чтобы люди линии
        // были заняты на ~70 % (иначе пул тонет и замер меряет затор, а не движок)
        serviceMean: pooled
          ? ((0.7 * (o.people / lanes)) / ids.length) * (0.85 + 0.1 * (i % 4)) / perLaneLambda
          : (0.4 + 0.1 * (i % 4)) / perLaneLambda,
        serviceCv: 1,
        servers: 1,
        out: [{ to: next, prob: 1, ...(i % 7 === 0 && next !== SANDBOX_SINK ? { retry: { maxAttempts: 3 } } : {}) }],
        ...(pooled ? { staffedBy: 'pool' as const } : {}),
      });
    });
  }
  const resources: SandboxResource[] = [];
  for (let r = 1; r <= o.people; r++) {
    const lane = byLane[(r - 1) % lanes]!;
    const skills: Record<string, number> = r <= lanes ? { S1: 1 } : {};
    for (const id of lane) skills[id] = 1;
    resources.push({ id: `R${r}`, skills });
  }
  const cls = o.classes ?? 3;
  return {
    source: {
      lambda: o.lambda,
      cv: 1,
      route: 'S1',
      ...(cls > 0
        ? { classes: Array.from({ length: cls }, (_, k) => ({ id: `класс ${k + 1}`, share: 1 / cls, priority: k })) }
        : {}),
    },
    stations,
    ...(pooled ? { resources } : {}),
  };
}
