# Contributing to Nercy

Thanks for considering a contribution. Nercy is alpha software with a single maintainer, so reviews may take a while. Small, focused pull requests are the easiest to review.

## Build and test

Requirements: Node.js ≥ 20, pnpm 9+.

```bash
pnpm install
pnpm typecheck          # tsc --noEmit in every package
pnpm test               # vitest: all packages, without perf and slow tests
pnpm test:perf          # engine performance budget (run on an idle machine)
pnpm test:slow          # *.slow.test.ts: heavy locks, minutes
pnpm test:full          # full suite under a memory budget (light stage, then heavy files one at a time)
```

`pnpm test` is long: it runs real simulations, and some single files take close to a minute. If your machine is short on memory, use `pnpm test:full`. During development, run only the files you touched first, for example `pnpm vitest run apps/web/src/cli/ops-search.test.ts`.

Try the CLI on a synthetic case:

```bash
pnpm ops validate docs/cases/clinic/model.json --out -
pnpm ops run docs/cases/clinic/model.json --out out/run.json --R 3 --seed 1 --warmup 200 --horizon 2000
```

## Rules for changes

These rules are why people can trust the output at all. A PR that breaks one of them will be asked to change, however useful the feature is.

### 1. Numbers of existing models do not change without an explicit reason

The synthetic cases and templates are locked bit-for-bit. If your change moves any recorded output:

- say so in the PR description, and say **why** this is a correction and not a regression;
- regenerate the affected `docs/cases/*/out` files with the case's `run-all.sh`, and update the numbers quoted in that case's `README.md` / `GAPS.md`;
- never loosen a lock or a tolerance just to make it pass.

Refactors (module splits, renames, comment translation) must leave every output identical.

### 2. New mechanics are off by default

A new engine feature (a new kind of resource, routing rule, failure mode, …) must be opt-in through an explicit field in the model. A model that does not use the field must produce byte-identical output. Add:

- a schema change in `contract/package.schema.json` with a migration if needed;
- a lint rule if the field can be misused;
- a test proving that output without the field is unchanged, and a test of the mechanic itself (an analytic cross-check is best where a closed form exists).

### 3. Every output number has an interval or a source

New output fields go through the provenance guard (`apps/web/src/contract/provenance-guard.ts`). Use one of the forms it recognises: a `…Ci` sibling, `{value, lo, hi}`, or the canonical `provNum` `{value, ci | point, source}` from `contract/output.schema.json`. A legitimate point value (count, echo of input, exact from data) goes into `provenance-whitelist.ts` **with a reason**. A known gap gets a `gap` entry with a linked issue; it is not a permanent exemption.

### 4. Tests must be able to fail

A test that passes before and after your change proves nothing about the change. For guards and gates, check that the test fails when the guarded condition is mutated: one mutation at a time, on a green baseline, with the same runner. The scripts in `tools/` show the pattern. Test inputs should come from the real producer of that data (for example, the output of `ops import`), not from an invented format.

### 5. No numbers from the LLM

Code that uses an LLM may plan or phrase, never compute. Any number it emits must be checked against a deterministic source (see `apps/web/src/logic/ask-numbers.ts`).

## Language

New code, comments, docs and commit messages should be in English. Existing Russian comments are being translated; translation-only PRs are welcome if they do not change behaviour. CLI output is currently in Russian. English output is being added, so please route new user-facing strings through the same mechanism once it lands, rather than hard-coding them.

## Commit style

- One logical change per commit. Summary line in the imperative, ≤ 72 characters, optionally with a scope: `core: add preemptive-resume for assets`, `cli/search: print gate thresholds`.
- The body explains **why**, and whether any recorded numbers changed (`Numbers: unchanged` or `Numbers: clinic leadP95 51.17 → 51.20 because …`).
- Reference issues as `Fixes #123` / `Refs #123`.

## Sign-off (DCO) and CLA

Contributions to **plugins, industry packs, cases and documentation** require a [Developer Certificate of Origin](https://developercertificate.org/) sign-off on each commit:

```bash
git commit -s -m "docs: clarify holdout split"
# adds: Signed-off-by: Your Name <you@example.com>
```

For contributions to the **core** (engine, CLI, contract), a Contributor License Agreement will be required. Its text is **TBD**, and the license itself is not final yet (proposed: AGPL-3.0 core, Apache-2.0 SDK). Until the CLA is published, core PRs can be opened and discussed but may not be merged.

## Reporting problems

- Bugs and feature ideas: GitHub issues (templates provided).
- Security issues: see [SECURITY.md](SECURITY.md). Do not open a public issue.
- Conduct: [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

Please never attach real client data to an issue. Use or adapt a synthetic case instead.
