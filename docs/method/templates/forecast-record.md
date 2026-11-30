# Forecast record

*Template. Step 5 of [the Nercy Method](../README.md). One record per premortem reason that found a trace, one per decision, and one per negative outcome. Write it before the re-placement. This page lists the fields to think through.*

**Two kinds of forecast, two places today.**

- A **model forecast** (a metric over a window, predicted by the model) is registered with `ops forecast record` and checked with `ops forecast check`; that registry is append-only and hash-chained, so a record cannot be changed after the fact. Its own format is in the CLI help.
- An **event forecast** ("the deal field stops being filled within two weeks", with a probability) is written in this form, in the workspace, dated, and never edited after the change; a correction is a new record. **Planned:** event forecasts with a probability and a judge in the same registry. Not implemented.

**The judge is not the author.** Whoever wrote the forecast does not decide whether it came true. The judge is named before the change: a person or an agent of a different origin who can see the source of the event. Without a named judge the forecast is not recorded yet.

```markdown
## Forecast: <short name>

- Record id: <F-001>
- Recorded on: <YYYY-MM-DD>, before the change (change date: <YYYY-MM-DD>)
- Recorded by (author): <who>
- Judge (not the author; named now): <who, and what they will look at>
- Depth: standard / full
- Linked cards: <asobi card ids>; role sheet: <role>; task card: <T-...>; functions: <F-...>
- Came from: premortem reason <#> / outgoing check <O-...> / decision on <function> / negative outcome

### The change
- What changes: <switch off / hand over / transfer / mod / keep the person / re-placement / accept the loss / no asobi found>
- Step and performer before → after:

### The event (for an event forecast)
- Event: <one observable event, e.g. "the field X in deals is empty for new deals">
- By when: <YYYY-MM-DD>
- Probability that it happens by then (the author's): <0–1>
- Where the judge will see it: <system, report, field, chat; who has access>

### The forecast (for a decision or a model forecast)
- What will break or stall without the asobi: <specific; "nothing" for a negative outcome>
- What the transfer or the mod will give back:
- Metric that shows it: <one of validation.md metrics, or another named one>
- Source of the metric: <log, export, count by hand; who>
- Baseline: <value, interval, period, source; or "no data">
- Expected after: <value or direction, with a range>
- Comparable period for the check: <same season, holidays, volume>

### How it fails
- The forecast fails if: <a condition that can be observed>
- Check date: <YYYY-MM-DD> (2–4 weeks after the change, unless stated)

### Check (filled after, by the judge; a new entry, never an edit)
- Checked on:            Judge:
- Observed value, interval, source:
- Came true / failed / cannot say (why):
- If failed: does it show a fault in a step or a term? → CHANGES.md entry: <id or "no">
```
