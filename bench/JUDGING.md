# How arms are compared

An **arm** is one way of answering the same question on the same frozen snapshot: an agent alone, an agent with the catalog, an agent with a method prompt, a tool. An **output** is one run of an arm: its top 20 findings. These rules decide when one arm is better than another. They exist because a single blind judge was measured to move the same output by 2–3 points between two sessions, which was larger than the margin a previous criterion asked for.

## Rules

1. **One judge, one batch, blind.** All arms are judged by the same judge prompt and model in one batch. Outputs carry random labels; the mapping is sealed and its hash registered before judging. No arm is judged in a separate session from the others.
2. **Three outputs per arm in every batch.** An arm is never represented by one run. A deterministic tool contributes its single output.
3. **Judging is done twice.** The second round uses a fresh session and a new shuffle of labels. For each metric the **judge noise** is `N = mean over outputs of |round 1 − round 2|`. An output's score is the mean of the two rounds; an arm's score is the mean of its outputs.
4. **The threshold is set above the measured noise.** Two arms differ on a metric only if the difference of their scores exceeds both `T = max(2·N, 1)` and the spread between the runs of each of the two arms (max − min of its runs). Below that the result is "no visible difference", whatever the sign. (The first comparison was registered with `T` alone; the run-spread condition was added after it, because the runs of one arm spread by 2.25 while the judge moved by 0.2.)
5. **The main metric is findings confirmed by the snapshot.** For each of the top 20 findings the judge decides *confirmed / wrong / cannot be checked* from the snapshot alone. The count of confirmed findings is the main metric. **Hits against an answer key are second**: the key is written by a person who knows the business, so it rewards agreeing with that person, not being right.
6. **The criterion is registered before the runs.** It names the arms, the prompts, the snapshot fingerprint, the metrics, the threshold rule and the expected outcome.

## Practical limits

- Checking 20 findings against a snapshot takes dozens of file reads. When the whole batch does not fit one session, the snapshot check runs in sessions of two outputs from **different** arms, and the second round re-pairs them. The key check, which needs no file reads, stays in one session.
- The judge sees only the snapshot, the key (for the key metric) and the outputs. Anything an output names that is not in the snapshot is "cannot be checked", not "wrong".
- An arm whose runs show knowledge from outside the snapshot (for example, a fact the snapshot does not contain) is marked and re-run; such outputs are not scored.

- On a ready snapshot "confirmed by the snapshot" hits its ceiling: every agent run scored 18.5–20 of 20, so it does not separate agent arms there. It still separates an agent from a tool that guesses (0 of 20).

## Why two metrics disagree

"Precision against the key" is the share of the 20 findings the judge matched to *some* key point, even partly. "Confirmed by the snapshot" is the share whose facts the data supports. A finding can be true and absent from the key, or match a key point while misreading the data, so the two shares differ: in one run the catalog arm had 0.83 against the key and 18.7 of 20 confirmed. Those numbers split as ≈ 16.0 matched and true, 2.7 true but not in the key, 0.7 matched but not confirmed, 0.7 neither (means of three runs).
