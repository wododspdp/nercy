import { describe, it, expect } from 'vitest';
import { REF_METRICS } from './metrics.js';
import { METRIC_CATEGORIES } from './types.js';
import { REF_NUMERIC_CLAIMS } from './numeric-claims.js';
import { GLOSSARY } from '../glossary.js';

/** Allowed source ids (defined by ref-sources.ts / corpus section 5). */
const ALLOWED_SOURCE_IDS = new Set([
  'factory-physics', 'little-1961', 'kingman-1961', 'pk-mg1', 'goldratt-goal',
  'reinertsen-flow', 'deming-crisis', 'deming-new-economics', 'wheeler-uv',
  'ashby-1956', 'conant-ashby-1970', 'goodhart-1975', 'strathern-1997',
  'campbell-1976', 'conway-1968', 'team-topologies-2019', 'meadows-1999',
  'meadows-2008', 'cachon-terwiesch', 'dumas-bpm-2018', 'vdaalst-pm-2016',
  'google-sre', 'ascm-dictionary', 'bpmn-omg', 'asq-sixsigma', 'iso-9001',
  'law-kelton', 'montgomery-sqc', 'silver-pyke-thomas', 'fpp3',
  'hyndman-koehler-2006', 'pm-handbook-2022', 'scor', 'lean-lexicon',
  'isixsigma', 'moresteam', 'oee-vorne', 'projectproduction',
  'donellameadows-org', 'dora-2024', 'forbes-otif-2024', 'gartner-otif',
  'buijs-2014', 'coskun-2020', 'bezos-2015', 'lpd2',
  // Corpus section 6. `ops-analytic` is an INTERNAL source (the project's
  // computation core); it is allowed deliberately and marked in ref-sources.ts as
  // non-literature: the card must match the engine, otherwise the player reads
  // one thing while the trainer checks another.
  'champ-woodall-1987', 'hillier-lieberman', 'goldratt-toc-1990', 'corbett-1998',
  'luebbe-finch-1992', 'plenert-1993', 'kaplan-anderson-wp2004',
  'richards-laughlin-1980', 'harris-1913', 'dantzig-lp', 'ops-analytic',
  'western-electric-1956', 'nelson-1984', 'aiag-spc-2005', 'mit-15053',
  'goetschalckx-lsd', 'brealey-myers-allen', 'erlenkotter-1990', 'goldratt-haystack-1990',
  // Corpus section 8 (delay node): M/G/∞ and insensitivity to the shape of the
  // time distribution. The source is `secondary` — the book was not read.
  'takacs-1962',
]);

const byId = (id: string) => {
  const m = REF_METRICS.find((e) => e.id === id);
  expect(m, `метрика ${id} отсутствует`).toBeTruthy();
  return m!;
};

describe('справочник метрик (раздел 1 корпуса): структура и целостность', () => {
  it('каждая запись валидна (id-формат, категория, непустые en/ru/definition)', () => {
    for (const e of REF_METRICS) {
      expect(e.id, `id ${e.id}`).toMatch(/^m-[a-z0-9-]+$/);
      expect(METRIC_CATEGORIES).toContain(e.category);
      expect(e.en.length, `${e.id}: пустой en`).toBeGreaterThan(0);
      expect(e.ru.length, `${e.id}: пустой ru`).toBeGreaterThan(0);
      expect(e.definition.length, `${e.id}: пустое definition`).toBeGreaterThan(0);
    }
  });

  it('id уникальны', () => {
    const ids = REF_METRICS.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('покрыты все 10 категорий метрик', () => {
    for (const c of METRIC_CATEGORIES) {
      expect(REF_METRICS.some((e) => e.category === c), `категория ${c} пуста`).toBe(true);
    }
  });

  it('метрик не меньше 55 (каталог раздела 1 ≈ 60+)', () => {
    expect(REF_METRICS.length).toBeGreaterThanOrEqual(55);
  });

  /**
   * The `|| verify === true` clause is REMOVED from the rule.
   *
   * A MEASUREMENT, not taste. A mutation run over both copies of the rule
   * (here and in integrity.test.ts):
   *   • drop `|| e.verify === true`   → 0 metrics out of 104 fail;
   *   • drop `|| contextDependent`    → 2 fail (m-oee, m-toil).
   * So the `verify` loophole held nothing — it was a LATENT hole: the field
   * `verify: true` means "NOT verified" in this project (types.ts), and letting
   * it permit a benchmark without year and source would accept an admission of
   * debt as its repayment. Removing it cost nothing, so it was removed before
   * anyone used it.
   */
  it('бенчмарк: (year + sourceId) ИЛИ явный contextDependent — «verify» больше не оправдание', () => {
    for (const e of REF_METRICS) {
      if (!e.benchmark) continue;
      const b = e.benchmark;
      expect(b.value.length, `${e.id}: пустой benchmark.value`).toBeGreaterThan(0);
      const dated = typeof b.year === 'number' && typeof b.sourceId === 'string';
      const ok = dated || b.contextDependent === true;
      expect(ok, `${e.id}: бенчмарк без (year+sourceId) и без contextDependent`).toBe(true);
    }
  });

  /**
   * The other side: `contextDependent` is a STATEMENT "this number cannot be
   * trusted as an industry figure", and every such benchmark must have its
   * numeric token accounted for. A hole was found exactly at this joint:
   * `m-ltv-cac` ("often target ≥3") passed the benchmark lock via
   * contextDependent while the number scanner did not see it at all — the number
   * lived outside both ledgers. This check stitches the two locks together.
   */
  it('🔴 у каждого contextDependent-бенчмарка с числом есть запись в реестре чисел', () => {
    const registered = new Set(
      REF_NUMERIC_CLAIMS.filter((c) => /benchmark\.value$/.test(c.field)).map((c) => c.cardId),
    );
    const unaccounted = REF_METRICS
      .filter((e) => e.benchmark?.contextDependent === true && /\d/.test(e.benchmark.value))
      .filter((e) => !registered.has(e.id))
      .map((e) => `${e.id} («${e.benchmark!.value}»)`);
    expect(
      unaccounted,
      'бенчмарк с числом объявлен контекстно-зависимым, но само число нигде не учтено',
    ).toEqual([]);
  });

  it('sources пуст ТОЛЬКО при verify: true; id источников — из разрешённого списка', () => {
    for (const e of REF_METRICS) {
      if (e.sources.length === 0) {
        expect(e.verify, `${e.id}: без источников и без verify`).toBe(true);
      }
      for (const sid of e.sources) {
        expect(ALLOWED_SOURCE_IDS.has(sid), `${e.id} → неизвестный источник ${sid}`).toBe(true);
      }
    }
  });

  it('related: только m-* этого справочника или id старого глоссария', () => {
    const metricIds = new Set(REF_METRICS.map((e) => e.id));
    const glossaryIds = new Set(GLOSSARY.map((g) => g.id));
    for (const e of REF_METRICS) {
      for (const rid of e.related ?? []) {
        const ok = rid.startsWith('m-') ? metricIds.has(rid) : glossaryIds.has(rid);
        expect(ok, `${e.id} → висячая ссылка related ${rid}`).toBe(true);
      }
    }
  });
});

describe('дословные строки корпуса (verbatim, docs/reference/corpus.md)', () => {
  it('DPMO: формула дословно', () => {
    expect(byId('m-dpmo').formula).toContain('(дефекты × 1 000 000)/(единицы × возможности на единицу)');
  });

  it('Sigma level: 6σ = 3.4 DPMO и таблица со сдвигом 1.5σ', () => {
    const f = byId('m-sigma-level').formula ?? '';
    expect(f).toContain('6σ = 3.4');
    expect(f).toContain('5σ = 233');
    expect(f).toContain('4σ ≈ 6 210');
    expect(f).toContain('3σ ≈ 66 807');
  });

  it('Sigma level: ловушка — конвенция 1.5σ, «чистые» 6σ ≈ 0.002 DPMO (Coskun & Ialongo)', () => {
    const t = byId('m-sigma-level').trap ?? '';
    expect(t).toContain('эмпирическая конвенция');
    expect(t).toContain('0.002 DPMO');
    expect(byId('m-sigma-level').sources).toContain('coskun-2020');
  });

  /*
   * The "99.99%" cell is CORRECTED from the primary source. It used to be
   * 4.4 min/month — Google SRE, Appendix A, Availability Table gives 4.32 min for
   * a 30-day window, and 0.0001 × 43 200 = 4.32. The card also gained the window
   * BASIS: without it the table cells are ambiguous (43 and 21.6 were computed
   * over 30 days, "4.4" was not).
   */
  it('Availability: 99.9% = 43 мин/мес, 99.99% = 4.32 (не 4.4), базис назван', () => {
    const d = byId('m-availability').definition;
    expect(d).toContain('99.9% = 43 мин/мес');
    expect(d).toContain('99.99% = 4.32 мин/мес');
    expect(d).toContain('99.999% = 26 сек/мес');
    expect(d).toContain('30 дней = 43 200 мин');
    expect(d, 'страж на возврат неверной клетки').not.toContain('4.4');
  });

  it('OEE: формула и цитата Vorne про world-class 85%', () => {
    expect(byId('m-oee').formula).toContain('Availability × Performance × Quality');
    expect(byId('m-oee').trap).toContain('It is often thought that a World-Class OEE score is 85%');
    expect(byId('m-oee').benchmark?.sourceId).toBe('oee-vorne');
  });

  it('WIP: связь WIP = TH × CT (Little)', () => {
    expect(byId('m-wip').formula).toContain('WIP = TH × CT');
  });

  it('Flow efficiency: value-add time / total lead time, часто <10%', () => {
    expect(byId('m-flow-efficiency').formula).toContain('value-add time / total lead time');
    expect(byId('m-flow-efficiency').benchmark?.value).toContain('часто <10%');
    expect(byId('m-flow-efficiency').benchmark?.contextDependent).toBe(true);
  });

  it('Takt: доступное время / спрос клиента', () => {
    expect(byId('m-takt-time').formula).toContain('доступное время / спрос клиента');
  });

  it('Utilization: ловушка >85–90% (Kingman)', () => {
    expect(byId('m-utilization').trap).toContain('>85–90%');
  });

  it('OTIF: определение Gartner дословно + пороги Walmart', () => {
    expect(byId('m-otif').formula).toContain('calculated by multiplying fill rate by on time');
    const b = byId('m-otif').benchmark;
    expect(b?.value).toContain('90% on-time / 95% in-full');
    expect(b?.year).toBe(2024);
    expect(b?.sourceId).toBe('forbes-otif-2024');
  });

  it('Toil: цитата Google SRE про 50% cap', () => {
    expect(byId('m-toil').definition).toContain(
      'We cap the amount of time SREs spend on purely operational work at 50%',
    );
    expect(byId('m-toil').benchmark?.value).toContain('33%');
  });

  it('Cp/Cpk: формулы дословно', () => {
    const f = byId('m-cp-cpk').formula ?? '';
    expect(f).toContain('Cp = (USL−LSL)/6σ');
    expect(f).toContain('Cpk = min[(USL−μ),(μ−LSL)]/3σ');
  });

  it('NPS: %промоутеров − %детракторов', () => {
    expect(byId('m-nps').formula).toContain('%промоутеров − %детракторов');
  });

  it('Cash-to-Cash: DSI + DSO − DPO', () => {
    expect(byId('m-cash-to-cash').formula).toContain('DSI + DSO − DPO');
  });

  it('Error budget: 1 − SLO', () => {
    expect(byId('m-error-budget').formula).toContain('1 − SLO');
  });

  it('DORA 2024: Elite-пороги всех четырёх метрик с годом и источником', () => {
    /*
     * The change failure rate threshold is aligned with the report. The
     * "Performance levels" table (p. 13 of the DORA 2024 PDF) has exactly 5% —
     * without "~". The former test fragment pinned "~5%", i.e. LOCKED IN an
     * approximation the source does not have.
     */
    const expected: Array<[string, string]> = [
      ['m-deployment-frequency', 'on-demand'],
      ['m-lead-time-for-changes', '<1 дня'],
      ['m-change-failure-rate', '5%'],
      ['m-failed-deployment-recovery-time', '<1 часа'],
    ];
    for (const [id, frag] of expected) {
      const b = byId(id).benchmark;
      expect(b?.value, id).toContain('Elite');
      expect(b?.value, id).toContain(frag);
      expect(b?.year, id).toBe(2024);
      expect(b?.sourceId, id).toBe('dora-2024');
    }
  });

  /**
   * GUARDS on removed attributions. Each of these numbers used to stand in a
   * card with a reference to a source that does NOT contain it (not "unverified"
   * but disproved by full-text search / the opened page). The guards keep them
   * removed: bringing any of them back turns the test red.
   */
  it('страж: снятые приписки не возвращаются в бенчмарки', () => {
    // DORA 2024: there is no "top 15% <4%" sub-cluster in the report (searched all 120 pages).
    expect(byId('m-change-failure-rate').benchmark?.value).not.toContain('top 15%');
    expect(byId('m-change-failure-rate').benchmark?.value).not.toContain('4%');
    // OEE: oee.com has components 90/95/99 → 84.6%; "99.9%" and "85.4%" are not there.
    const oee = byId('m-oee').benchmark?.value ?? '';
    expect(oee).toContain('84.6%');
    expect(oee).not.toContain('99.9%');
    expect(oee).not.toContain('85.4%');
    // OTIF: "3% COGS" and "prepaid" do not belong to the Forbes article.
    const otif = byId('m-otif').benchmark?.value ?? '';
    expect(otif).not.toContain('3% COGS');
    expect(otif).not.toContain('prepaid');
  });

  it('MASE: рекомендован Hyndman & Koehler (2006); MAPE — ловушка около нуля', () => {
    expect(byId('m-mase').definition).toContain('Hyndman & Koehler (2006)');
    expect(byId('m-mape').trap).toContain('Взрывается около нуля');
  });
});
