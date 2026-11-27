# Security policy

## Supported versions

Nercy is in alpha (`0.1.0-alpha`). Only the latest commit on the default branch receives fixes.

## Reporting a vulnerability

**Please do not open a public issue for security problems.**

Report privately by one of these channels:

- GitHub private vulnerability reporting (the "Report a vulnerability" button on the repository's Security tab), if it is enabled; or
- email **a private GitHub security advisory (TBD)**.

Please include:

- what is affected (command, module, file) and the version or commit;
- steps to reproduce, ideally with a **synthetic** model or log (never real client data);
- the impact you expect.

You can expect an acknowledgement within 7 days. This is a single-maintainer project, so fixes may take longer; we will keep you informed and credit you in the changelog unless you prefer otherwise.

## Scope notes

Areas where reports are particularly useful:

- **Data leakage**: anonymised outputs (`ops report` default, `explain --anonymize`, `--onepager`, `lab` pages) that still reveal names or identifiers; priors stores that leak case names into a client model.
- **Untrusted input**: model packages, CSV/JSONL logs and import mappings are parsed from files that may come from third parties. Crashes, unbounded resource use or path traversal on such input are in scope.
- **LLM path** (`ops ask`): a way to make a plan run a command or flag outside the whitelist, or to get an unchecked number into the shown text.
- **Forecast registry**: a way to alter or insert entries without breaking the hash chain (deleting the whole tail is a known limitation, see MANIFESTO §7).

Out of scope: the numerical correctness of a model built on wrong assumptions. That is a modelling issue; please open a regular issue.
