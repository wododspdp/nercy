---
name: Bug report
about: Something produced a wrong result, crashed, or refused when it should not have
title: "[bug] "
labels: bug
assignees: ''
---

<!-- Please do not attach real client data. Reproduce on a synthetic case (docs/cases/*) or a minimal model. -->

**What happened**

**What you expected**

**How to reproduce**

```bash
# exact command(s), including --seed, --R, --warmup, --horizon
pnpm ops ...
```

**Output**

<!-- the envelope's status/code/errors/warnings, and the relevant part of result; stderr if useful -->

```json
```

**Version**

- `pnpm ops --version` output:
- commit:
- Node.js version / OS:

**Is it deterministic?**

- [ ] Same seed reproduces it every time
- [ ] Depends on seed / only sometimes

**Which kind of problem is this?**

- [ ] Crash or wrong exit code
- [ ] Number looks wrong (please say how you know: closed-form result, hand calculation, other tool)
- [ ] Number without interval or source in the output
- [ ] Gate passed or refused incorrectly
- [ ] Output of an existing model changed between versions
- [ ] Other
