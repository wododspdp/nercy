/**
 * Ф48 — выход за границы задачи: сообщать, а не запрещать.
 *
 * Решение владельца: Тренажёр и Конструктор сливаются ПОЛНОСТЬЮ, то есть в
 * задаче тоже можно менять топологию, а не только серверы и буфер в заданных
 * пределах.
 *
 * Названный риск: «уложись в бюджет при ЗАДАННОЙ сети» перестаёт быть
 * ограничением, если сеть можно дорисовать. Задача, решаемая добавлением
 * станции, перестаёт учить тому, ради чего написана, а mastery-лестница теряет
 * опору — она считает сданными задачи, которые были решены обходом условия.
 *
 * Компромисс внутри решения владельца: свобода полная, но **факт выхода за
 * исходные границы считается и показывается**. Тогда игрок волен строить что
 * угодно, а журнал знает, решена ли задача в её собственных условиях. Молчать
 * об этом нельзя — иначе продукт учит, что ограничения можно не замечать.
 */
import type { Task, Config } from '@ops/tasks';
import { taskToSandboxNet, type SandboxNet } from './sandbox.js';

export type BoundsBreach =
  | { kind: 'topology-added'; detail: string }
  | { kind: 'topology-removed'; detail: string }
  | { kind: 'servers-out-of-range'; station: string; value: number; min: number; max: number }
  | { kind: 'buffer-out-of-range'; station: string; value: number; min: number; max: number }
  | { kind: 'service-changed'; station: string; from: number; to: number }
  | { kind: 'source-changed'; from: number; to: number }
  | { kind: 'service-cv-changed'; station: string; from: number; to: number }
  | { kind: 'source-cv-changed'; from: number; to: number }
  | { kind: 'routing-changed'; station: string; from: string; to: string }
  | { kind: 'buffer-added'; station: string }
  | { kind: 'over-budget'; spent: number; budget: number };

export interface BoundsReport {
  /** решение осталось в условиях задачи */
  withinTask: boolean;
  breaches: BoundsBreach[];
  /** человекочитаемо, для журнала и вердикта */
  summary: string;
}

const EPS = 1e-9;

/** Стоимость решения по прайсу задачи (серверы + буфер, как в скрытой сдаче). */
export function taskSpend(task: Task, net: SandboxNet): number {
  let total = 0;
  for (const st of net.stations) {
    const decision = task.stations.find((s) => s.id === st.id);
    if (decision === undefined) continue; // станция, которой в задаче не было
    total += st.servers * (decision.servers?.costPerServer ?? 0);
    const cap = st.inputCap;
    if (cap !== undefined && decision.buffer !== undefined) {
      total += cap * decision.buffer.costPerUnit;
    }
  }
  return total;
}

/**
 * Сверяет фактическую сеть с условиями задачи.
 *
 * Возвращает ВСЕ нарушения, а не первое: игрок, дорисовавший станцию и
 * вышедший за бюджет, должен видеть обе причины — иначе, починив одну, он
 * решит, что решение стало законным.
 */
/** Маршрут станции словами: цель, доля, попытки — в стабильном порядке. */
function routingKey(out: SandboxNet['stations'][number]['out']): string {
  return out
    .map((e) => `${e.to} ${(e.prob * 100).toFixed(1)}%${e.retry !== undefined ? ` ×${e.retry.maxAttempts}` : ''}`)
    .sort()
    .join(', ');
}

export function checkTaskBounds(task: Task, net: SandboxNet, config: Config): BoundsReport {
  const breaches: BoundsBreach[] = [];
  const ref = taskToSandboxNet(task, { servers: {}, buffer: {} });

  const taskIds = new Set(task.stations.map((s) => s.id));
  const netIds = new Set(net.stations.map((s) => s.id));

  for (const id of netIds) {
    if (!taskIds.has(id)) breaches.push({ kind: 'topology-added', detail: id });
  }
  for (const id of taskIds) {
    if (!netIds.has(id)) breaches.push({ kind: 'topology-removed', detail: id });
  }

  for (const st of net.stations) {
    const decision = task.stations.find((s) => s.id === st.id);
    if (decision === undefined) continue;

    if (decision.servers !== undefined) {
      const { min, max } = decision.servers;
      if (st.servers < min || st.servers > max) {
        breaches.push({ kind: 'servers-out-of-range', station: st.id, value: st.servers, min, max });
      }
    }
    if (decision.buffer !== undefined) {
      const { min, max } = decision.buffer;
      /*
       * 🔴 Ревью 17.09: стёртый на схеме буфер (∞) проходил молча — сверка
       * смотрела только заданный. Бесконечная очередь вместо буфера задачи —
       * выход за диапазон, а не «совпадает».
       */
      const cap = st.inputCap ?? Infinity;
      if (cap < min || cap > max) {
        breaches.push({ kind: 'buffer-out-of-range', station: st.id, value: cap, min, max });
      }
    } else if (st.inputCap !== undefined) {
      // буфера в задаче нет — конечная ёмкость на схеме меняет саму систему
      breaches.push({ kind: 'buffer-added', station: st.id });
    }
    /*
     * Время обслуживания и интенсивность источника задачей НЕ решаются: они
     * описывают систему, а не решение. Их правка — не «дорогое решение», а
     * подмена условия, поэтому проверяются отдельно от диапазонов.
     */
    if (Math.abs(st.serviceMean - decision.serviceMean) > EPS) {
      breaches.push({ kind: 'service-changed', station: st.id, from: decision.serviceMean, to: st.serviceMean });
    }
    /*
     * 🔴 Ревью 17.09: CV обслуживания и маршрутизация (доли сплита, попытки
     * повтора) тоже УСЛОВИЕ, но не сверялись — сплит 95/5 при задаче 60/40
     * давал «совпадает», и ученик гонял на холсте одну сеть, а сдавал другую.
     * Эталон рёбер — та же задача, перенесённая в конструктор (`taskToSandboxNet`):
     * одинаковые переименования и слияние рёбер с обеих сторон.
     */
    if (Math.abs(st.serviceCv - decision.serviceCv) > EPS) {
      breaches.push({ kind: 'service-cv-changed', station: st.id, from: decision.serviceCv, to: st.serviceCv });
    }
    const refSt = ref.stations.find((s) => s.id === st.id);
    if (refSt !== undefined) {
      const from = routingKey(refSt.out);
      const to = routingKey(st.out);
      if (from !== to) breaches.push({ kind: 'routing-changed', station: st.id, from, to });
    }
  }
  if (Math.abs(net.source.cv - task.demand.cv) > EPS) {
    breaches.push({ kind: 'source-cv-changed', from: task.demand.cv, to: net.source.cv });
  }

  // интенсивность спроса живёт в task.demand (источник задачи описывает маршрут),
  // и это УСЛОВИЕ, а не решение: её правка меняет саму задачу
  if (Math.abs(net.source.lambda - task.demand.lambda) > EPS) {
    breaches.push({ kind: 'source-changed', from: task.demand.lambda, to: net.source.lambda });
  }

  const spent = taskSpend(task, net);
  if (spent > task.budget + EPS) {
    breaches.push({ kind: 'over-budget', spent, budget: task.budget });
  }
  void config;

  return {
    withinTask: breaches.length === 0,
    breaches,
    summary: describeBreaches(breaches),
  };
}

/**
 * Обратный перенос: решение, собранное в Конструкторе → `Config` задачи.
 *
 * Почему перенос вообще нужен и почему он частичный. Сдача идёт через
 * `runner.run({ task, config })`: раннер строит сеть сам из задачи и решения,
 * поэтому произвольную топологию журнал физически принять не может. Значит
 * слияние работает в обе стороны только для того, что задача умеет оценивать —
 * приборы и буфер. Всё остальное (дорисованная станция, изменённое τ или λ)
 * переносу не подлежит, и притворяться тут нельзя: вернуть половину решения и
 * назвать это сдачей задачи — то же вранье, что молча срезать ограничения.
 *
 * Возвращает `null`, если сеть уже не про эту задачу; тогда интерфейс обязан
 * сказать, что именно мешает, а не просто заблокировать кнопку.
 */
export function configFromNet(task: Task, net: SandboxNet): Config | null {
  const severity = breachSeverity(checkTaskBounds(task, net, { servers: {}, buffer: {} }).breaches);
  if (severity === 'changed-problem') return null;

  const servers: Record<string, number> = {};
  const buffer: Record<string, number> = {};
  for (const st of net.stations) {
    const decision = task.stations.find((s) => s.id === st.id);
    if (decision === undefined) continue;
    if (decision.servers !== undefined) servers[st.id] = st.servers;
    if (decision.buffer !== undefined && st.inputCap !== undefined) buffer[st.id] = st.inputCap;
  }
  return { servers, buffer };
}

export function describeBreaches(breaches: BoundsBreach[]): string {
  if (breaches.length === 0) return 'Решение получено в условиях задачи.';
  const parts = breaches.map((b) => {
    switch (b.kind) {
      case 'topology-added': return `добавлена станция «${b.detail}»`;
      case 'topology-removed': return `убрана станция «${b.detail}»`;
      case 'servers-out-of-range':
        return `приборов на «${b.station}»: ${b.value} вне диапазона ${b.min}…${b.max}`;
      case 'buffer-out-of-range':
        return `буфер на «${b.station}»: ${b.value} вне диапазона ${b.min}…${b.max}`;
      case 'service-changed':
        return `время обслуживания «${b.station}» изменено ${b.from} → ${b.to} — это условие, а не решение`;
      case 'source-changed':
        return `интенсивность потока изменена ${b.from} → ${b.to} — это условие, а не решение`;
      case 'service-cv-changed':
        return `разброс обслуживания «${b.station}» изменён ${b.from} → ${b.to} — это условие, а не решение`;
      case 'source-cv-changed':
        return `разброс прихода изменён ${b.from} → ${b.to} — это условие, а не решение`;
      case 'routing-changed':
        return `маршрут из «${b.station}» изменён: было ${b.from}, стало ${b.to} — это условие, а не решение`;
      case 'buffer-added':
        return `на «${b.station}» появился буфер, которого в задаче нет — это условие, а не решение`;
      case 'over-budget':
        return `бюджет превышен: ${b.spent.toFixed(0)} против ${b.budget}`;
      default: return 'неизвестное отклонение';
    }
  });
  return `Решение вышло за условия задачи: ${parts.join('; ')}.`;
}

/**
 * Разделение важно для журнала: «дороже, чем разрешено» и «решал другую задачу»
 * — разные вещи. Первое ещё сравнимо с другими решениями, второе нет.
 */
export function breachSeverity(breaches: BoundsBreach[]): 'none' | 'over-budget' | 'changed-problem' {
  if (breaches.length === 0) return 'none';
  const changesProblem = breaches.some((b) =>
    b.kind === 'topology-added' || b.kind === 'topology-removed'
    || b.kind === 'service-changed' || b.kind === 'source-changed'
    || b.kind === 'service-cv-changed' || b.kind === 'source-cv-changed'
    || b.kind === 'routing-changed' || b.kind === 'buffer-added');
  return changesProblem ? 'changed-problem' : 'over-budget';
}

/**
 * 🔴 Проверка 17.09 (живой Chrome): СДАЁТСЯ НЕ ТО, ЧТО НА СХЕМЕ. Конструктор и
 * задача — два стора; «🏁 Сдать» берёт решение задачи, а правка на холсте туда
 * попадает только по «↩ применить к задаче» в полосе над схемой. Воспроизведено:
 * на холсте ВЫДАЧА c=1 (потрачено 270), а сдача засчитала прежние c=2 (360).
 * Об этом нигде не говорилось рядом с кнопкой сдачи.
 *
 * Функция отвечает ровно на вопрос «совпадает ли схема с тем, что уйдёт в сдачу»
 * и перечисляет расхождения словами. Сравнение — по значению, которое реально
 * получит раннер (`config[id] ?? min`), а не по наличию ключа.
 */
export type CanvasTaskDiff =
  | { kind: 'same' }
  | { kind: 'changed-problem' }
  /**
   * 🔴 Ревью 17.09, живой Chrome: задача выбрана, а на холсте ЧУЖАЯ сеть
   * (свободная песочница после перезагрузки). Игрок правил приборы с 1 до 16 —
   * вердикт не менялся байт-в-байт, потому что сдача считает сеть по условию
   * задачи, а узла с холста в ней нет вовсе. Экран об этом молчал: расхождение
   * считалось только когда схема ИЗ этой задачи.
   */
  | { kind: 'not-loaded' }
  | { kind: 'differs'; diffs: string[] };

export function canvasTaskDiff(task: Task, net: SandboxNet, config: Config): CanvasTaskDiff {
  const fromNet = configFromNet(task, net);
  if (fromNet === null) return { kind: 'changed-problem' };
  const diffs: string[] = [];
  for (const st of task.stations) {
    if (st.servers !== undefined && fromNet.servers[st.id] !== undefined) {
      const sent = config.servers[st.id] ?? st.servers.min;
      if (fromNet.servers[st.id] !== sent) diffs.push(`приборы ${st.id}: на схеме ${fromNet.servers[st.id]}, сдаётся ${sent}`);
    }
    if (st.buffer !== undefined) {
      const sent = config.buffer[st.id] ?? st.buffer.min;
      const onCanvas = net.stations.find((x) => x.id === st.id);
      if (onCanvas !== undefined && onCanvas.inputCap === undefined) {
        // буфер стёрт на схеме: там очередь без ограничения, а в сдачу уйдёт конечная
        diffs.push(`буфер ${st.id}: на схеме без ограничения, сдаётся ${sent}`);
      } else if (fromNet.buffer[st.id] !== undefined && fromNet.buffer[st.id] !== sent) {
        diffs.push(`буфер ${st.id}: на схеме ${fromNet.buffer[st.id]}, сдаётся ${sent}`);
      }
    }
  }
  return diffs.length === 0 ? { kind: 'same' } : { kind: 'differs', diffs };
}
