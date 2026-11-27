/**
 * «Выжимка» (07.11): замок на структуру и ссылки. Каждая ссылка «Глубже» обязана вести в существующую
 * карточку Справочника — в тех же коллекциях, что открывает GlossaryPanel (термины, метрики, формулы,
 * принципы, ядро-глоссарий).
 */
import { describe, it, expect } from 'vitest';
import { DIGEST, DIGEST_MAX_CARDS, type DigestCard } from './digest.js';
import { REF_TERMS } from './terms.js';
import { REF_METRICS } from './metrics.js';
import { REF_FORMULAS } from './formulas.js';
import { REF_PRINCIPLES } from './principles.js';
import { GLOSSARY } from '../glossary.js';

const KNOWN = new Set<string>([
  ...REF_TERMS.map((e) => e.id),
  ...REF_METRICS.map((e) => e.id),
  ...REF_FORMULAS.map((e) => e.id),
  ...REF_PRINCIPLES.map((e) => e.id),
  ...GLOSSARY.map((e) => e.id),
]);

const ALL: DigestCard[] = DIGEST.flatMap((s) => s.cards);
const FIELDS = ['title', 'essence', 'symptom', 'inModel', 'lever', 'trap'] as const;

const OPS_TITLES = [
  'Узкое место задаёт выход всей системы',
  'Загрузка выше ~85% — очередь растёт взрывом',
  'Разброс стоит как нехватка людей',
  'Незавершёнка = поток × время (Литтл)',
  'Ждут не потому что заняты, а потому что никого нет',
  'Пик, а не среднее, решает',
  'Переделка съедает мощность',
  'Пинг-понг с клиентом',
  'Партии удлиняют путь',
  'Передача между людьми — место потерь',
  'Один человек на нескольких процессах',
  'Шторм повторов',
  'Клиент ушёл из очереди — невидимая потеря',
  'Незавершёнка прячет проблемы',
  'Ошибка на входе всплывает дорого и поздно',
];

const MGMT_TITLES = [
  'Один согласующий на всё',
  'Скорость реакции важнее точности решения',
  '«Ждём планёрку» — ритм решений задаёт время прохода',
  'Лимит полномочий',
  'Эскалация после N кругов',
  'Метрика видит проблему поздно',
  'Локальная выгода вредит целому',
  'Ответственность без права решать',
  'Ручной контроль вместо правила',
  'Знание у одного человека',
  'Регламент «как должно» ≠ «как есть»',
  'Руководитель утонул в операционке',
  'Цели спорят друг с другом',
];

const OPTIM_TITLES = [
  'Сначала узкое место',
  'Убрать разброс прежде, чем нанимать',
  'Ограничить вход',
  'Смены под приход',
  'Перераспределить, прежде чем нанимать',
  'Сократить передачи',
  'Срочное не должно ждать',
  'Запас перед узким местом',
  'Универсалы или специалисты',
  'Качество на входе',
  'Сначала дешёвый рычаг',
  '«Различить нельзя» — не менять вслепую',
];

const AUTO_TITLES = [
  'Автоматизировать узкое место, а не удобное',
  'Ручной перенос между системами рождает ошибки',
  'Автоматизация плохого процесса ускоряет хаос',
  'Таймеры и напоминания вместо памяти людей',
  'Автоматическая раздача заявок',
  'Самообслуживание клиента снимает поток',
  'Автоматика ломается — нужен ручной обходной путь',
  'Одно место правды для данных',
  'Автоматика без контроля ломается молча',
  'Окупаемость с учётом внедрения и просадки',
];

describe('Выжимка: структура', () => {
  it('«Автоматизация» — ровно 10 утверждённых названий, в утверждённом порядке', () => {
    expect(DIGEST.find((s) => s.id === 'auto')!.cards.map((c) => c.title)).toEqual(AUTO_TITLES);
  });
  it('«Автоматизация»: автоматику и поломки движок не моделирует — карточки так и говорят', () => {
    const auto = DIGEST.find((s) => s.id === 'auto')!.cards;
    const get = (id: string) => auto.find((x) => x.id === id)!.inModel;
    for (const id of ['d-auto-bottleneck', 'd-auto-bad-process', 'd-auto-reminders', 'd-auto-fallback', 'd-auto-silent-failure']) {
      expect(get(id), id).toMatch(/не моделирует|не считает|в движке нет/);
      expect(get(id), id).toMatch(/Приближённо/);
    }
    // карта «Системы» движком не прогоняется
    for (const id of ['d-auto-manual-transfer', 'd-auto-single-truth']) expect(get(id), id).toMatch(/карта/);
    // окупаемость: цена одним числом, окупаемость вилкой, разложения и просадки нет
    expect(get('d-auto-payback')).toMatch(/одним числом/);
    expect(get('d-auto-payback')).toMatch(/вилкой/);
    expect(get('d-auto-payback')).toMatch(/просадки[^.]*в модели нет/);
  });
  it('все четыре раздела заполнены', () => {
    for (const s of DIGEST) expect(s.cards.length, s.id).toBeGreaterThan(0);
  });
  it('«Оптимизация» — ровно 12 утверждённых названий, в утверждённом порядке', () => {
    expect(DIGEST.find((s) => s.id === 'optim')!.cards.map((c) => c.title)).toEqual(OPTIM_TITLES);
  });
  it('«Оптимизация»: у перебора рычагов нет кнопки — карточка говорит «командой», а не обещает кнопку', () => {
    const c = DIGEST.find((s) => s.id === 'optim')!.cards.find((x) => x.id === 'd-optim-cheap-lever')!;
    expect(c.inModel).toMatch(/pnpm ops optimize/);
    expect(c.inModel).toMatch(/кнопки нет/);
  });
  it('«Управление» — ровно 13 утверждённых названий, в утверждённом порядке', () => {
    expect(DIGEST.find((s) => s.id === 'mgmt')!.cards.map((c) => c.title)).toEqual(MGMT_TITLES);
  });
  it('«Управление»: где механизма в движке нет, карточка так и говорит (не выдаёт приближение за счёт)', () => {
    const mgmt = DIGEST.find((s) => s.id === 'mgmt')!.cards;
    for (const id of ['d-mgmt-one-approver', 'd-mgmt-meeting-rhythm', 'd-mgmt-authority-limit', 'd-mgmt-no-authority', 'd-mgmt-escalation']) {
      const c = mgmt.find((x) => x.id === id)!;
      expect(c.inModel, id).toMatch(/не считает|не ведёт/);
      expect(c.inModel, id).toMatch(/Приближённо/);
    }
  });
  it('четыре раздела в утверждённом порядке', () => {
    expect(DIGEST.map((s) => s.id)).toEqual(['ops', 'mgmt', 'optim', 'auto']);
    expect(DIGEST.map((s) => s.label)).toEqual(['Операционка', 'Управление', 'Оптимизация', 'Автоматизация']);
  });
  it(`в каждом разделе не больше ${DIGEST_MAX_CARDS} карточек`, () => {
    expect(DIGEST_MAX_CARDS).toBe(15);
    for (const s of DIGEST) expect(s.cards.length, s.id).toBeLessThanOrEqual(DIGEST_MAX_CARDS);
  });
  it('«Операционка» — ровно 15 утверждённых названий, в утверждённом порядке', () => {
    expect(DIGEST.find((s) => s.id === 'ops')!.cards.map((c) => c.title)).toEqual(OPS_TITLES);
  });
  it('id карточек уникальны', () => {
    expect(new Set(ALL.map((c) => c.id)).size).toBe(ALL.length);
  });
  it('все поля карточки непустые, ссылок хотя бы одна', () => {
    for (const c of ALL) {
      for (const f of FIELDS) expect(c[f].trim(), `${c.id}.${f}`).not.toBe('');
      expect(c.refs.length, `${c.id}.refs`).toBeGreaterThan(0);
    }
  });
});

describe('Выжимка: замки-регрессии ревью 07.11 (каждое — сверено по коду)', () => {
  const card = (id: string): DigestCard => ALL.find((c) => c.id === id)!;
  it('планёрка: закрытое окно не держит заявку (core/sim.ts У8) — приближение через смену шага', () => {
    const t = card('d-mgmt-meeting-rhythm').inModel;
    expect(t).not.toMatch(/окн/i);
    expect(t).toContain('нет в смене');
  });
  it('раздумья: цена — в «🎯 Цели и цены», а не «Цена задержки» слоя (та × только очередь)', () => {
    const t = card('d-mgmt-reaction-speed').inModel;
    expect(t).toContain('Цели и цены');
    expect(t).not.toContain('Цена задержки');
  });
  it('ограничение входа переносит ожидание за порог — время прохода смотреть от прихода', () => {
    expect(card('d-ops-little').lever).toContain('от прихода');
    expect(card('d-optim-limit-input').trap).toContain('от прихода');
  });
  it('эскалация — не «Повтор попытки» (после последней неудачи заявка потеряна)', () => {
    expect(card('d-mgmt-escalation').inModel).not.toContain('Повтор попытки');
  });
  it('запас перед узким местом: механизма нет; отказ только на входе, внутри — остановка предыдущего', () => {
    const t = card('d-optim-buffer').inModel;
    expect(t).toMatch(/в модели нет/);
    expect(t).toContain('на входе');
    expect(t).toContain('останавливает');
  });
  it('рейс: только в файле схемы, редактора в окне нет', () => {
    const t = card('d-ops-batch').inModel;
    expect(t).toContain('файле схемы');
    expect(t).toContain('редактора в окне нет');
  });
  it('узкое место = наибольшая очередь за прогон, а не «самый медленный» / «самая высокая загрузка»', () => {
    const c = card('d-ops-bottleneck');
    expect(c.inModel).toContain('очередь');
    expect(c.inModel).not.toMatch(/самая высокая загрузка/);
    expect(c.essence).not.toContain('самый медленный');
  });
  it('«Идти МЕРЯТЬ» — только после торнадо и при числах из журнала', () => {
    const t = card('d-optim-cant-tell').inModel;
    expect(t).toContain('🌪 Построить торнадо');
    expect(t).toContain('из журнала');
  });
  it('ускорение не узкого места: выход растёт только при перегрузе или потерях', () => {
    for (const id of ['d-auto-bottleneck', 'd-mgmt-local-gain']) expect(card(id).inModel, id).toMatch(/только если/);
  });
  it('ссылка «не истребляй разброс» (p-reinertsen-v) не стоит у карточек «убрать разброс»', () => {
    for (const id of ['d-ops-variability', 'd-optim-variability-before-hiring']) expect(card(id).refs, id).not.toContain('p-reinertsen-v');
  });
});

describe('Выжимка: ссылки на глубину', () => {
  it('каждая ссылка ведёт в существующую карточку Справочника', () => {
    for (const c of ALL) for (const id of c.refs) expect(KNOWN.has(id), `${c.id} → ${id}: карточки нет`).toBe(true);
  });
  it('ссылки внутри карточки не задвоены', () => {
    for (const c of ALL) expect(new Set(c.refs).size, c.id).toBe(c.refs.length);
  });
});

describe('Выжимка: чисел не выдумываем', () => {
  it('в тексте нет цифр, кроме точных надписей продукта («p95», «+1 прибор»), пояснения p95 и порога «примерно 85%»', () => {
    for (const c of ALL) {
      for (const f of ['essence', 'symptom', 'inModel', 'lever', 'trap'] as const) {
        const rest = c[f].replace(/\(95 из 100 заявок быстрее\)/g, '').replace(/p95/g, '')
          .replace(/\+1 прибор/g, '').replace(/примерно 85%/g, '');
        expect(rest, `${c.id}.${f}`).not.toMatch(/\d/);
      }
    }
    const u = ALL.find((c) => c.id === 'd-ops-utilization')!;
    expect(u.lever).toMatch(/примерно 85%/);
    expect(u.lever).toMatch(/точно считает модель/);
  });
  it('без англицизмов из запретного списка', () => {
    const banned = /\b(WIP|throughput|bottleneck|DLQ|batch)\b/i;
    for (const c of ALL) for (const f of FIELDS) expect(c[f], `${c.id}.${f}`).not.toMatch(banned);
  });
});
