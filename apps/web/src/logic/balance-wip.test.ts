/**
 * Ф51-Б4, ПОЧИНКА ПО РЕВЬЮ — «закон, который написали и не позвали».
 *
 * 🔴 ЧТО БЫЛО. `wipPlacementCheck` (78 строк) существовала, была описана в
 * сообщении коммита как та, «что и ловит фантомную незавершёнку», — и НЕ
 * ВЫЗЫВАЛАСЬ НИГДЕ: единственное вхождение имени во всём репозитории было её
 * собственным определением. Витрина собиралась без неё и потому не работала
 * детектором ровно там, где обещала.
 *
 * ПОЧЕМУ ЭТО НЕ ЛОВИЛОСЬ. Прежний «тест детектора» мутировал ОБЪЕКТ `RunResult`
 * (`{...r, abandoned: 0}`), а не движок. Порчу счётчика он ловит; порчу
 * интеграла занятости на сцене с потерями — нет, потому что при `lost > 0`
 * полная форма Литтла подменяется односторонним `L ≥ λ·W`, а оно МОНОТОННО В
 * НЕВЕРНУЮ СТОРОНУ: раздувание `L` не нарушит его никогда.
 *
 * ЗАМЕР МУТАЦИЕЙ ДВИЖКА (не объекта!) — сцена NET_PATIENCE, seed 42, R=3,
 * мутация `abandonEntity`: убрано `totalInSystem--`.
 *
 * | | честный движок | мутант |
 * |---|---|---|
 * | `Lsystem` | 1.205 / 1.228 / 1.218 | 1380.483 / 1322.278 / 1346.537 |
 * | шапка витрины ДО починки | «Сошлось 1 из 4» | «Сошлось 1 из 4» — 🔴 НЕТ |
 * | шапка витрины ПОСЛЕ | «Сошлось 2 из 5» | «🔴 МОДЕЛЬ ПРОТИВОРЕЧИТ СЕБЕ: 1 из 5» |
 * | строка `wip-placement` | ✅ невязка 0.00 % | 🔴 невязка 99.91 % |
 *
 * Замки ниже держат ДВЕ разные вещи, и обе нужны:
 *   1) ПРОВОДКА — закон входит в отчёт и доезжает до экрана (ловит рецидив
 *      «написана, но не позвана»; именно этого замка не было);
 *   2) ЛОГИКА — сам закон отличает фантомный WIP от здоровой сцены.
 * Замок (2) искажает объект результата СОЗНАТЕЛЬНО: он проверяет функцию, а не
 * доказывает DoD. Доказательство DoD — только мутация движка, её числа выше.
 */
import { describe, it, expect } from 'vitest';
import { simulate } from '@ops/core';
import type { RunResult } from '@ops/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { toNetworkCfg } from './sandbox.js';
import type { SandboxNet } from './sandbox.js';
import { balanceReport } from './balance.js';
import { BalancePanel, BalanceView } from '../components/BalancePanel.js';
import { useSandboxStore } from '../sandbox-store.js';

/** React экранирует текст — сравнивать надо с экранированным. */
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
}

/** терпение: часть заявок уходит не дождавшись — сцена С ПОТЕРЯМИ, где Литтл слеп. */
const NET_PATIENCE: SandboxNet = {
  source: { lambda: 0.95, cv: 1, patienceMean: 2 },
  stations: [{ id: 'S1', serviceMean: 1, serviceCv: 1, servers: 1, out: [{ to: 'SINK', prob: 1 }] }],
};

function run(net: SandboxNet, R = 3): RunResult[] {
  const cfg = toNetworkCfg(net);
  const out: RunResult[] = [];
  for (let r = 0; r < R; r++) {
    out.push(simulate(cfg, { seed: 42, replication: r, warmup: 1000, horizon: 9000 }));
  }
  return out;
}

describe('Ф51-Б4 проводка: закон размещения WIP доезжает до отчёта и до экрана', () => {
  it('входит в balanceReport — и как поле, и в общий список', () => {
    const rep = balanceReport(NET_PATIENCE, run(NET_PATIENCE));
    expect(rep.wip.id).toBe('wip-placement');
    expect(rep.all.map((c) => c.id)).toContain('wip-placement');
    // «в списке» — это и «посчитано в шапке»: именно из `all` берутся 🔴/✅
    expect(rep.all.length).toBe(new Set(rep.all.map((c) => c.id)).size);
  });

  /**
   * 🔴 ЭТОТ ЗАМОК БЫЛ СЛЕП. Он считал вхождения подстроки `rep.wip` в ИСХОДНИКЕ
   * панели — и `{false && <LawRow c={rep.wip} />}`, и закомментированная строка
   * давали счёт 1 и ЗЕЛЁНЫЙ. Ловилось только полное удаление имени.
   *
   * Теперь панель РЕНДЕРИТСЯ (`renderToStaticMarkup`, окружение `node` это
   * позволяет), и проверяется, что вердикт и знаменатель попали в разметку
   * ДОСЛОВНО. Мутация `{false && …}` теперь краснит: текста в выводе нет.
   */
  it('панель РЕНДЕРИТ эту строку — вердикт и знаменатель есть в разметке', () => {
    const rep = balanceReport(NET_PATIENCE, run(NET_PATIENCE));
    expect(rep.wip.id).toBe('wip-placement');
    expect(rep.wip.text.length).toBeGreaterThan(40); // есть чему не доехать

    const html = renderToStaticMarkup(createElement(BalanceView, { rep }));
    // текст вердикта — ДОСЛОВНО, а не «панель что-то нарисовала»
    expect(html).toContain(escapeHtml(rep.wip.title));
    expect(html).toContain(escapeHtml(rep.wip.text));
    expect(html).toContain(escapeHtml(rep.wip.basis));
    // соседние строки на месте — значит замок не путает «строки нет» с «панель пуста»
    expect(html).toContain(escapeHtml(rep.little.title));
    expect(html).toContain(escapeHtml(rep.flow.title));
    expect(html).toContain(escapeHtml(rep.headline));
    // и андон покрытия тоже доезжает
    expect(html).toContain(escapeHtml(rep.andon[0]!));
  });

  /**
   * 🔴 ПЕРВАЯ ВЕРСИЯ ЭТОГО ЗАМКА ПЕРЕЖИЛА МУТАЦИЮ. Она искала подстроки «запас» и
   * «невязка» во ВСЁМ выводе — а слово «запас» стоит ещё и в тексте вердикта
   * («Ослабленная форма… ✅ (запас 18.17%)»). Мутация «панель печатает ярлык
   * константой» оставляла тест зелёным. Теперь ярлыки вынимаются из ТОЙ САМОЙ
   * плашки с числом и сверяются с `gapKind` каждой строки по порядку.
   */
  it('ярлык числа берётся из вердикта, а не зашит в разметку', () => {
    const rep = balanceReport(NET_PATIENCE, run(NET_PATIENCE));
    const html = renderToStaticMarkup(createElement(BalanceView, { rep }));
    // сцена не вырождена: ярлыки на ней РАЗНЫЕ, иначе замок ничего не различает
    const kinds = rep.all.map((c) => c.gapKind);
    expect(new Set(kinds).size).toBe(2);
    expect(rep.little.gapKind).toBe('запас');

    const плашки = [...html.matchAll(/white-space:nowrap">([^< ]+) /g)].map((m) => m[1]!);
    expect(плашки).toHaveLength(rep.all.length);
    expect(плашки).toEqual(kinds);
  });

  it('store доносит отчёт до панели: реальный прогон конструктора не падает', async () => {
    useSandboxStore.getState().reset();
    await useSandboxStore.getState().run();
    const s = useSandboxStore.getState();
    const rep = balanceReport(s.net, s.result!.reps);
    expect(rep.all.length).toBeGreaterThan(3);
    expect(rep.wip.status).not.toBe('n/a');
    expect(renderToStaticMarkup(createElement(BalancePanel)).length).toBeGreaterThan(100);
  });

  it('шапка считает ПЯТЬ проверок на этой сцене, а не четыре', () => {
    const rep = balanceReport(NET_PATIENCE, run(NET_PATIENCE));
    expect(rep.all.length).toBe(5);
    expect(rep.headline).toContain('из 5');
  });
});

describe('Ф51-Б4 логика: закон отличает фантомный WIP от здоровой сцены', () => {
  it('честный прогон со ЗНАЧИТЕЛЬНЫМИ потерями — сходится (потери его не ослепляют)', () => {
    const reps = run(NET_PATIENCE);
    const rep = balanceReport(NET_PATIENCE, reps);
    // сцена обязана быть НЕ вырожденной: потери реальны, иначе замок ничего не значит
    const lost = reps.reduce((a, r) => a + (r.abandoned ?? 0), 0);
    expect(lost).toBeGreaterThan(1000);
    expect(rep.wip.status).toBe('ok');
    expect(rep.wip.gap).toBeLessThan(0.03);
  });

  it('фантомный WIP: L раздут, а по местам стоять некому → 🔴 и диагноз назван', () => {
    const reps = run(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1000 }));
    const rep = balanceReport(NET_PATIENCE, reps);
    expect(rep.wip.status).toBe('fail');
    expect(rep.wip.text).toContain('ФАНТОМНАЯ');
    expect(rep.headline).toContain('МОДЕЛЬ ПРОТИВОРЕЧИТ СЕБЕ');
  });

  it('обратный знак читается ИНАЧЕ: по местам больше, чем числится', () => {
    const reps = run(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem / 1000 }));
    const rep = balanceReport(NET_PATIENCE, reps);
    expect(rep.wip.status).toBe('fail');
    expect(rep.wip.text).toContain('посчитали дважды');
    expect(rep.wip.text).not.toContain('ФАНТОМНАЯ');
  });

  it('полная форма Литтла на этой сцене МОЛЧИТ — потому закон размещения и нужен', () => {
    // это и есть корень дефекта, зафиксированный числом: при потерях `little`
    // уходит в 🟡 и раздувание L его не трогает, а `wip` — краснеет
    const reps = run(NET_PATIENCE).map((r) => ({ ...r, Lsystem: r.Lsystem * 1000 }));
    const rep = balanceReport(NET_PATIENCE, reps);
    expect(rep.little.status).not.toBe('fail');
    expect(rep.wip.status).toBe('fail');
  });
});
