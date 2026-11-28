# Forecast record

*Template. Step 5 of [the Nercy Method](../README.md). One record per decision, and one per negative outcome. Write it before the re-placement. Register it with `ops forecast record`, check it with `ops forecast check`; the registry is append-only, so a record cannot be changed after the fact. This page lists the fields to think through; the registry's own format is in the CLI help.*

```markdown
## Forecast: <short name>

- Record id: <F-001>
- Recorded on: <YYYY-MM-DD>, before the change (change date: <YYYY-MM-DD>)
- Recorded by: <who>
- Depth: standard / full
- Linked cards: <asobi card ids>; role sheet: <role>

### The change
- What changes: <transfer / mod / keep the person / re-placement / accept the loss / no asobi found>
- Step and performer before → after:

### The forecast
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

### Check (filled after; in the registry, a new entry)
- Checked on:
- Observed value, interval, source:
- Came true / failed / cannot say (why):
- If failed: does it show a fault in a step or a term? → CHANGES.md entry: <id or "no">
```
