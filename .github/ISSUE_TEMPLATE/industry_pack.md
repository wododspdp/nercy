---
name: Industry pack proposal
about: Propose a template, import adapter or prior card for an industry
title: "[industry] "
labels: industry-pack
assignees: ''
---

**Industry and process**

<!-- e.g. dental clinic: reception → chair → X-ray → payment -->

**What the pack would contain**

- [ ] Synthetic case (model.json + README with a source for every number + GAPS.md)
- [ ] Template
- [ ] Import adapter / mapping for a common export format
- [ ] Prior card(s) (`docs/priors/cards/` format)

**Where the numbers come from**

<!-- Every number needs a source: published study, public dataset, measured (anonymised, with permission), or explicitly labelled assumption.
     Synthetic cards do not count towards the priors gate (≥ 3 real cases); please say which kind yours are. -->

**What the model cannot express yet**

<!-- Known gaps: mechanics that are missing or approximated. -->

**Data and privacy**

- [ ] No real client data, names or identifiers are included
- [ ] I have the right to share any measured values included

**Sign-off**

- [ ] Commits will carry a DCO `Signed-off-by` line (see CONTRIBUTING.md)
