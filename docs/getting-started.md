# Getting started: the clinic case

This walk-through takes one synthetic case, a multi-specialty outpatient clinic, from model file to a compared decision. It also shows how to read Nercy when it *declines* to recommend.

All numbers in this case are **assumptions** (typical values, not data from a real clinic). The case tests whether the process can be expressed, not what the numbers are. All outputs quoted below come from real runs of the CLI. Two sources are used, and each quote says which one:

- **[recorded]**: the files in `docs/cases/clinic/out/`, produced by `docs/cases/clinic/run-all.sh` (seed 1, 5 replications, 8000 h after a 1000 h warm-up). A test locks these outputs bit-for-bit.
- **[light]**: a lighter run made for this guide (seed 1, 3 replications, 2000 h after a 200 h warm-up).

> The CLI's human-readable text is currently in Russian, and so are some identifiers in this case (patient classes, tags). English glosses are given next to each quote. JSON keys and codes are stable and English-like.

## 1. The model

`docs/cases/clinic/model.json` is a **model package** (schema: `contract/package.schema.json`). The process:

```
patient → REG reception (admin pool) ─┬─► THER general practitioner (pool of 3 doctors, 2 rooms) ─┬─► PAY cashier → exit
  classes: appointment / walk-in /    ├─► CARD cardiologist 10–16 ───────────────────────────────┤
           urgent (priority)          ├─► DRAW blood draw 8–11 ──► LAB external lab ──► THER (with results)
                                      └─► no-show / cancelled
THER → DRAW (25 %) / US ultrasound (10 %, needs the ultrasound device)
LAB: courier at 12:00 once a day, results after ~24 h, back to THER tagged "with results" → only to PAY
```

How the real-world facts map to fields (from the case README):

| In the clinic | In the package |
|---|---|
| three patient types, urgent ones jump the queue | `model.source.classes` with `priority`; routing by `probByClass` |
| appointments with lateness | `classes[].appointment.lateness` (empirical quantiles) |
| three doctors, only two rooms | THER `staffedBy: "pool"` + `needs: ["cab_ther"]`, `assets[cab_ther].capacity: 2` |
| blood is drawn only in the morning | nurse shift 8–11 + `queueUntilShift` |
| external lab, one courier a day | `transits[LAB]` with `batch.period 24, offset 12` |
| return visit with results | edge LAB → THER with a `tag`; THER uses `probByTag` |

Every number also has an entry in `parameters`, which records where it came from:

```json
"source.lambda": {
  "value": { "kind": "point", "value": 4.5 },
  "source": "assumed", "status": "assumed", "confidence": "draft",
  "note": "ДОПУЩЕНИЕ: ≈54 обращения за 12 ч …"
}
```

(`ДОПУЩЕНИЕ` = "ASSUMPTION: about 54 visits in 12 h; no clinic data".)

The model also declares two **levers**, named changes that can be tried:

- `draw_evening`: the nurse also draws blood 16–19 (cost 9000);
- `hire_ther`: a fourth doctor 9–18 (cost 45000), though there are still only two rooms.

## 2. Validate

Run all commands from the repository root. Outputs go to `out/` here:

```bash
mkdir -p out
pnpm ops validate docs/cases/clinic/model.json --out out/validate.json
```

**[recorded]** `status: "ok"`, `code: 0`, 27 warnings: 17 × `L007_PARAM_NO_SOURCE`, 6 × `L004_NO_STAFF_AT_ARRIVAL`, 3 × `L190_MODEL_WARN`, 1 × `L014_LOAD_NOT_CHECKED`. A typical one:

```json
{
  "code": "L004_NO_STAFF_AT_ARRIVAL",
  "path": "/model/stations/1",
  "text": "«THER»: ни у кого из людей пула с навыком шага нет смены с 0 до 8, с 20 до 24, а заявки приходят",
  "hint": "в эти часы поток идёт, а людей 0: добавь смену или сдвинь окно приёма (или подтверди, что очередь до утра — норма)"
}
```

In English: nobody in the THER pool is on shift 0–8 and 20–24, yet arrivals happen then. The hint says to add a shift, move the intake window, or confirm that waiting until morning is intended. Warnings do not block a run. Only blocking codes do (overload, or shifts that cannot cover the flow), and those return `status: "invalid"` with exit code 1.

## 3. Readiness: is it good enough to decide anything?

```bash
pnpm ops readiness docs/cases/clinic/model.json --out out/readiness.json
```

**[recorded]**

```json
"result": {
  "confident": false,
  "missing": [
    { "path": "REG.serviceMean", "why": "время шага «REG»: условно — нужен замер или журнал" },
    { "path": "THER.serviceMean", "why": "время шага «THER»: условно — нужен замер или журнал" },
    …
    { "path": "source.lambda", "why": "поток на входе: условно … — нужен замер или журнал" }
  ],
  "unchecked": [ { "path": "/model/resources/adm1/staffing", "why": "смены «Администратор 1» … — метки у расписания нет, правило его не проверяет" }, … ]
}
```

`confident: false` means the decisive numbers (every step time, the arrival rate) are assumptions, each one "needs a measurement or a log". `unchecked` lists what the rule could not check (shift schedules carry no label). This is the first place Nercy says "not enough data". You can still run the model, but treat the results as estimates.

## 4. Run

```bash
pnpm ops run docs/cases/clinic/model.json --out out/run.json --R 3 --seed 1 --warmup 200 --horizon 2000
```

**[light]** stderr (took about 4 s; output path shortened):

```text
ops: model.json · R=3 seed=1 · p50=1.822468699448791 p95=51.15050925893643 → out/run.json
ops: деньги на находках — итого ≈ 886 165 RUB/нед [824 169; 948 161]
ops:   очередь «DRAW»: 554 696 RUB/нед [510 121; 599 271] (из них нет в смене 535 521, все заняты 19 175)
ops:   очередь «THER»: 197 434 RUB/нед [173 113; 221 754] (из них нет в смене 98 171, все заняты 64 755, ждут место/прибор 34 508)
ops:   очередь «CARD»: 88 886 RUB/нед [66 537; 111 236] (из них нет в смене 76 562, все заняты 12 324)
ops:   очередь «PAY»: 21 474 RUB/нед [14 501; 28 447] (из них нет в смене 19 465, все заняты 2 008)
ops:   очередь «US»: 11 972 RUB/нед [0; 27 007] (из них нет в смене 11 399, все заняты 573)
ops:   ⚠ в деньги ожидания входят только очереди шагов; не оценено: время в пути
ops: потери ≈ 886 165 RUB/нед = ожидание в очередях 886 165 RUB + потерянные — цены потери нет (за окно потеряно 0 заявок)
```

How to read it:

- **Lead time**: median 1.8 h, p95 51 h. The long tail comes from the lab branch: a patient who needs blood work comes back the next day.
- **Money in queues** (the model has a price per waiting hour): about 886k per week, with a 95 % interval of [824k; 948k] across replications. Each queue is split by cause: *nobody on shift* (`нет в смене`), *everyone busy* (`все заняты`), *waiting for a room or device* (`ждут место/прибор`).
- **What is not priced** is stated explicitly (`не оценено: время в пути`, "not estimated: travel time"). Nothing was lost in this window, and loss has no price in the model.
- The US interval starts at 0, which means that with 3 replications that number is barely resolved.

The same numbers are in `out/run.json` under `result` (`leadP50`, `leadP95`, `perStation[]`, `money.lines[]` with `perWeek`, `lo`, `hi`, `byCause`), and `meta` records the seed, replications, window, engine and contract versions, and a network hash.

## 5. Explain: why do people wait?

```bash
pnpm ops explain docs/cases/clinic/model.json --out out/explain.json --R 5 --seed 1 --warmup 1000 --horizon 8000
```

**[recorded]** `result.headline`, translated:

| Label | Value |
|---|---|
| Bottleneck | blood draw room, utilisation 52 % |
| Longest wait | blood draw: 12.5 h on average in queue |
| Why they wait | **nobody on shift: 82 % of all waiting.** "There are enough people, but not at the right hours; look at shifts and presence." |
| Visit takes | typically 1.9 h; 95 of 100 finish within 51.2 h |
| Throughput | 2.25 patients per hour |

`result.waitCauses`: `offShift 0.82`, `busy 0.13`, `asset 0.05`. So the bottleneck is not at full utilisation (52 %), and the remedy is about *hours*, not *headcount*.

## 6. Compare variants

```bash
pnpm ops variant docs/cases/clinic/model.json --levers draw_evening --out out/variant-draw_evening.json
pnpm ops variant docs/cases/clinic/model.json --levers hire_ther    --out out/variant-hire_ther.json
pnpm ops compare docs/cases/clinic/model.json out/variant-draw_evening.json out/variant-hire_ther.json \
  --metric leadP95 --out out/compare.json --R 3 --seed 1 --warmup 200 --horizon 2000
```

**[light]** stderr:

```text
ops: p95 времени прохода — в ед. времени
ops: порог существенности 5 % от базы (--min-effect)
ops: Вывод: «держится ли на одном допущении» не проверено — у чисел нет вилок (31 без вилки); задайте вилки (мин–макс) неуверенным числам
ops: ops compare — ok
```

("Metric: p95 of lead time. Materiality threshold: 5 % of base. Conclusion: whether it rests on a single assumption is *not checked*: 31 numbers have no range; give ranges to uncertain numbers.")

`result.rows` (difference vs. base, 95 % CI of the paired difference):

| Variant | p95, h | diff | CI | verdict |
|---|---|---|---|---|
| base | 51.15 | — | — | — |
| `draw_evening` | 51.13 | −0.02 | [−0.32; 0.28] | indistinguishable |
| `hire_ther` | 50.80 | −0.35 | [−1.01; 0.30] | indistinguishable |

**[recorded]** With more replications and a longer window (R = 5, 8000 h) the picture sharpens:

| Variant | p95, h | diff | CI | statistical | final verdict |
|---|---|---|---|---|---|
| `draw_evening` | 51.28 | +0.11 | [−0.06; 0.29] | indistinguishable | indistinguishable |
| `hire_ther` | 50.86 | −0.31 | [−0.50; −0.13] | better | **immaterial** |

How to read it:

- `draw_evening` does nothing for p95, even though (per the case README) waiting at the blood draw drops from 12.5 h to 2.2 h. Blood drawn in the evening still waits for the 12:00 courier, so time "in the lab" grows. The model is giving a correct and non-obvious answer here: as long as the courier comes once a day, evening draws do not shorten the patient's total time.
- `hire_ther` is *statistically* better with more replications, but by about 0.6 %, below the 5 % materiality threshold. So the final verdict is "immaterial": the fourth doctor still has only two rooms. With only 3 replications, the same lever was not even distinguishable. That is why the verdict comes with its CI and replication count.

## 7. When Nercy declines: reading a gate

There are three different "no"s, and it helps to tell them apart.

**a) Not confident (readiness).** `confident: false` plus a `missing[]` list (step 3). Meaning: the result is an estimate built on assumptions. What to do: measure, or load a log. `pnpm ops readiness docs/cases/clinic/model.json --voi` ranks the missing numbers by whether they could change the decision and estimates how many observations each needs.

**b) Not checked (robustness).** In `compare`, `result.robustness` **[light]**:

```json
"holds": true,
"headline": "Вывод держится: у допущений нет вилок — переворачивать нечем (это не проверка чисел: задайте вилки допущениям)",
"notChecked": [
  { "path": "CARD.serviceMean", "why": "допущение без вилки (мин–макс): устойчивость к нему не проверить — задайте вилку" },
  { "path": "CARD.serviceCv", "why": "число без метки (откуда — не сказано) и без вилки: …", "unmarked": true },
  …
]
```

Read `holds: true` together with the headline: "the conclusion holds, *because no assumption has a range, so there is nothing to flip it with*. This is not a check of the numbers." Every number that could not be tested is listed with a reason. The fix is to give uncertain numbers a `min–max` range in `parameters`. `compare` will then rerun each variant at the range ends, one at a time and in combination, and tell you whether the verdict survives.

**c) Gate not passed (search).** `ops search` explores lever combinations, but it only uses the word "recommend" if the gate in `contract/search-gate.json` passes. The gate requires a backtest on a held-out part of a real log (score ≥ 0.8, ≥ 3 rows) and an influence-weighted measured share of inputs of at least 0.7. On this case there is no log, so the gate cannot pass. The reason the code gives (`apps/web/src/logic/search.ts`) is:

> `модель не проверена на прошлом: нет журнала (--log журнал.csv) — backtest не предъявлен`
> ("the model is not checked against the past: no log, no backtest")

and a variant that beats the base significantly and materially is still reported as `status: "hypothesis"`, "better than base, but the gate is not passed: this is a hypothesis to test". The thresholds are printed in the output. You can change them with `--gate-config`, but a config with a threshold below a hard floor (0.5) is rejected, and the gate then stays closed.

All three refusals mean the same thing: the tool has done the arithmetic, but the inputs do not yet support acting on it. Each one tells you what is missing.

## 8. Next steps

- Put your own process into a package. `contract/recipes.md` maps owner-level statements ("we have two rooms", "the courier comes at noon") to fields.
- Start from data: `pnpm ops draft <export> --adapter csv --map <mapping.json> --dir work/` runs import → discover → fit → validate → backtest → readiness in one go (`--adapter events` if you already have an event journal; `--spans` for exports with only milestone timestamps). `--dir` is created if missing; the draft is also written as `model-package.json`, a 1.0 package you can use as the workspace `model.json`. If the held-out part is shorter than the engine's minimum observed window (100 h), the backtest stage is skipped with that reason and the hold-out share that would fit. Mapping rules are described in `docs/reference/import-adapters.md`. `docs/cases/synthetic-log/` contains a log with **known** parameters for `ops log`: if the command recovers those numbers, it is ready for a real log.
- Look at the other synthetic cases in `docs/cases/`. Each `GAPS.md` lists honestly what the model gets wrong.
- Read [MANIFESTO.md](../MANIFESTO.md) for what each trust check guarantees, and what it does not.
