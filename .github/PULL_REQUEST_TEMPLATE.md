## What and why

<!-- One paragraph. Link the issue: Fixes #… / Refs #… -->

## Numbers

- [ ] Recorded outputs of existing models are **unchanged**
- [ ] Recorded outputs changed **on purpose**, explained below, and `docs/cases/*/out` + case READMEs are regenerated

<!-- If changed: which case, which metric, before → after, and why this is a correction. -->

## Checklist

- [ ] New mechanics are opt-in (off by default); a model without the new field gives identical output
- [ ] New output numbers carry an interval or a source (provenance guard passes; whitelist entries have a reason)
- [ ] Tests added or updated, and they fail when the change is reverted (mutation-checked for guards/gates)
- [ ] `pnpm typecheck` and the relevant tests pass locally
- [ ] No real client data, secrets or personal identifiers in code, fixtures or docs
- [ ] New code, comments and docs are in English
- [ ] Commits are signed off (`git commit -s`) where required (plugins, packs, docs)

## How it was verified

<!-- Commands you ran and their real output (trimmed). -->
