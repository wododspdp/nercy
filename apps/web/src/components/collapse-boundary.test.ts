/**
 * Ф51 (ревью-3): ГРАНИЦА СВОРАЧИВАНИЯ. Что разрешено прятать под «ⓘ», а что нет.
 *
 * 🔴 Почему замок понадобился. Уплотнение объявило правило: сворачиваются ТОЛЬКО
 * объяснения, а числа, вердикты, предупреждения и ЗНАМЕНАТЕЛИ остаются на виду.
 * Правило не было заперто ничем, и ревьюер показал числом, чем это кончилось:
 *
 *   • мутация «сворачивать разбор ЛЮБОГО закона, включая провалившийся» пережила
 *     весь набор — прятать разбор расхождения значит прятать расхождение;
 *   • под ⓘ незаметно уехали разрешение ряда (бакет), число корзин гистограммы и
 *     знаменатель зелёного закона.
 *
 * Причина слепоты: `<details>` держит содержимое в статической разметке, поэтому
 * `toContain` зеленеет одинаково и для видимого, и для спрятанного. Здесь всё
 * проверяется через `visibleMarkup` — разметку БЕЗ свёрнутых блоков.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { visibleMarkup, visibleText } from './Why.js';
import { BalanceView } from './BalancePanel.js';
import { balanceReport } from '../logic/balance.js';
import { simulate } from '@ops/core';
import { toNetworkCfg, defaultSandboxNet, type SandboxNet } from '../logic/sandbox.js';

/** Отчёт витрины по честной сети (все законы сходятся). */
function healthyReport(): ReturnType<typeof balanceReport> {
  const net: SandboxNet = defaultSandboxNet();
  const cfg = toNetworkCfg(net);
  const reps = [0, 1].map((r) => simulate(cfg, { seed: 42, replication: r, warmup: 500, horizon: 8_000 }));
  return balanceReport(net, reps);
}

const render = (rep: ReturnType<typeof balanceReport>): string =>
  renderToStaticMarkup(createElement(BalanceView, { rep }));

describe('граница: помощник отличает видимое от свёрнутого', () => {
  it('🔴 сцена не вырождена: `toContain` НЕ различает, а visibleMarkup различает', () => {
    const html = '<div>видно</div><details><summary>ⓘ поясн</summary><div>спрятано</div></details>';
    expect(html).toContain('спрятано');            // вот почему прежние замки были слепы
    expect(visibleMarkup(html)).toContain('видно');
    expect(visibleMarkup(html)).not.toContain('спрятано');
  });

  /**
   * 🔴 ВТОРАЯ СЛЕПАЯ ЗОНА, НАЙДЕННАЯ В Ф52: ТЕКСТ В АТРИБУТЕ.
   *
   * Замок «причина запрета видна на экране» зеленел при мутации «не печатать
   * причины вовсе»: та же строка стояла в `title` кнопки. Из шестнадцати мутаций
   * гейта выжила ровно эта одна. Подсказка при наведении не читается ни с
   * телефона, ни с клавиатуры — это не текст на экране.
   */
  it('🔴 текст в `title` — НЕ видимый: visibleMarkup слеп, visibleText различает', () => {
    const html = '<button title="причина запрета">Сдать</button><span>на виду</span>';
    expect(html).toContain('причина запрета');                  // слепота toContain
    expect(visibleMarkup(html)).toContain('причина запрета');   // и visibleMarkup тоже
    expect(visibleText(html)).not.toContain('причина запрета'); // а этот — нет
    expect(visibleText(html)).toContain('на виду');
    expect(visibleText(html)).toContain('Сдать');
  });

  /**
   * 🔴 НАЙДЕНО РЕВЬЮ Ф52: инструмент проверки видимости САМ врал на двух входах.
   * Замок на помощника обязан быть не мягче замка на то, что помощник стережёт.
   */
  it('🔴 ВЛОЖЕННЫЙ <details>: спрятанное под ВНЕШНИМ блоком не считается видимым', () => {
    const html = '<details><summary>внешний</summary>'
      + '<div>СПРЯТАНО-ДО</div><details><summary>внутренний</summary>ГЛУБОКО</details>'
      + '<div>СПРЯТАНО-ПОСЛЕ</div></details><span>НА-ВИДУ</span>';
    const vis = visibleText(html);
    expect(vis).toContain('НА-ВИДУ');
    expect(vis).not.toContain('СПРЯТАНО-ДО');
    expect(vis).not.toContain('ГЛУБОКО');
    expect(vis).not.toContain('СПРЯТАНО-ПОСЛЕ'); // нежадная замена сдавалась здесь
  });

  it('🔴 «>» ВНУТРИ значения атрибута не протекает как видимый текст', () => {
    const html = '<button title="стоимость > бюджета">Сдать</button>';
    const vis = visibleText(html);
    expect(vis).toContain('Сдать');
    expect(vis).not.toContain('бюджета');
    expect(vis).not.toContain('"');
  });

  it('🔴 МНОГО блоков: помощник не сдаётся на выдуманном потолке', () => {
    /* Ревью Ф52: предохранитель цикла стоял константой 100, и на 101 блоке
       помощник МОЛЧА переставал резать — починка вложенности завела новую дыру
       ровно того сорта, что чинила. */
    const many = Array.from({ length: 150 }, (_, i) =>
      `<details><summary>с${i}</summary>СПРЯТАНО${i}</details>`).join('') + '<span>НА-ВИДУ</span>';
    const vis = visibleText(many);
    expect(vis).toContain('НА-ВИДУ');
    expect(vis).not.toContain('СПРЯТАНО');
  });

  it('соседние узлы не слипаются в одно слово', () => {
    expect(visibleText('<span>раз</span><span>два</span>')).toMatch(/раз\s+два/);
  });

  it('visibleText режет и свёрнутое, и атрибуты — оба среза сразу', () => {
    const html = '<div data-testid="метка">видно</div><details><summary>ⓘ</summary>спрятано</details>';
    expect(visibleText(html)).toContain('видно');
    expect(visibleText(html)).not.toContain('спрятано');
    expect(visibleText(html)).not.toContain('метка');
    // а visibleMarkup атрибут сохраняет — там он нужен для проверок про свёрнутость
    expect(visibleMarkup(html)).toContain('метка');
  });
});

describe('витрина законов: числа и знаменатели — на виду, разбор — можно свернуть', () => {
  const rep = healthyReport();
  const visible = visibleMarkup(render(rep));

  it('сцена не вырождена: законы посчитаны и среди них есть сошедшиеся', () => {
    expect(rep.all.length).toBeGreaterThan(3);
    expect(rep.all.some((c) => c.status === 'ok')).toBe(true);
  });

  it('🔴 ЗНАМЕНАТЕЛЬ каждого закона виден без клика', () => {
    // «Число без своего знаменателя здесь не печатается вовсе» — правило панели;
    // при уплотнении знаменатель уехал под ⓘ вместе с разбором
    for (const c of rep.all) {
      expect(visible, `знаменатель «${c.title}» спрятан`).toContain(c.basis);
    }
  });

  it('🔴 вердикт и число расхождения видны у КАЖДОГО закона', () => {
    expect(visible).toContain(rep.headline);
    for (const c of rep.all) {
      expect(visible, `заголовок «${c.title}» спрятан`).toContain(c.title);
    }
  });

  it('🔴 разбор ПРОВАЛИВШЕГОСЯ закона прятать нельзя', () => {
    // берём честный отчёт и портим статус одного закона — так проверяется САМА
    // граница, а не конкретная сцена
    const broken = {
      ...rep,
      all: rep.all.map((c, i) => (i === 0 ? { ...c, status: 'fail' as const } : c)),
      flow: { ...rep.flow, status: 'fail' as const },
    };
    const vis = visibleMarkup(render(broken));
    expect(vis).toContain(broken.flow.text);   // разбор расхождения — на виду
    expect(vis).toContain(broken.flow.basis);
  });

  it('разбор СОШЕДШЕГОСЯ закона под ⓘ — это и есть разрешённое уплотнение', () => {
    const ok = rep.all.find((c) => c.status === 'ok');
    expect(ok).toBeDefined();
    const full = render(rep);
    expect(full).toContain(ok!.text);          // текст в разметке есть
    expect(visible).not.toContain(ok!.text);   // но не на виду
  });
});
