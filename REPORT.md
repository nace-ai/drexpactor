# drex-compact: what the candidates scored

Ways to compact a coding agent's context with Drex were run against four controls on the same 100 cut sessions.
The controls are plain truncation, Intern's LLM summary, fast-jev-compaction pointed at Drex, and a self-editing
agent in the style of FreeHand. Nothing here is published: the cases are private sessions and stay in `.bench/`.

## What came out

1. **Drex's cut is as right as an LLM summary at a fiftieth of the cost.** One Drex request reads the whole session
   and decides, piece by piece, what stays. On the 50 held-out Intern cases it answers 88% of the questions at a 35%
   budget and 74% at 15%; Intern's summary answers 86% and 75%. The cut costs $0.004 and 3 to 4 seconds, the summary
   $0.20. Truncation answers 76% and 57%.
2. **At a 35% budget it keeps the start of the session, which the summary and truncation lose.** Of questions about
   the oldest third, the cut answers 84%, the summary 70% and truncation 48% (Intern held-out cases). At 15% the cut
   and the summary are level there (61% and 62%).
3. **Recall is where Drex beats search.** Nothing cut is deleted. Given one tool, `recall`, that takes a plain
   question and has Drex return the passages that answer it, an agent on a truncated 15% context answers 97%, in 2.1
   calls. The same tool on word search answers 93% in 3.5 calls; grep and read answer 93% in 3.9. After Drex's cut
   the tool reaches 98% in 1.7 calls, on 42% fewer tokens than truncation with grep and read.
4. **The agent's own notes plus Drex's cut is the best fixed context**: 90% at 35% and 83% at 15%, 8 points over the
   summary at 15%. It costs one model call ($0.23).
5. **fast-jev-compaction keeps too little.** It has no size target, keeps about 7K tokens and answers 62%. Drex's
   cut held to that size also answers 62%: at 7K tokens the method does not matter, the size does.
6. **Compacting again costs about a point each time.** So compact late and rarely, and let recall cover the rest.

Proposed shape for the repo, from these: **cut and recall, two decisions and no rewriting**, with the notes as an
option for hosts that can pay one model call. What the numbers would support in public is under "What the
numbers support" below.

## How it was measured

- **Cases.** 100 sessions cut where the user is about to write: 70 from the Intern replay bench (51 sessions) and 30
  new ones from local Claude Code (15) and pi (15) sessions, built with the same cut rule and question writer.
  Median 65.7K tokens before the cut on the held-out cases.
- **Split.** 20 Intern cases, by whole session, were for tuning. The other 80 (50 Intern, 30 new) were touched only
  for the tables here. Arms that cost a model call per compaction, the lookup protocols and the judge ran on the 50
  Intern held-out cases only, to stay under the spend cap; the new cases have no host summary to compare with.
- **Questions.** 10 per case, written from the full session by the model. Only questions the full context answers
  right are scored (790 of 800 on held-out).
- **Budgets.** 35% and 15% of the case's window, the replay bench's meter (3 characters a token).
- **Context alone.** The answering model (`gpt-6.1-sol`) gets the compacted context and the questions, and answers
  "not in my context" when it cannot.
- **With the archive in reach.** The same, with tools over the uncut session: `grep` and `read`, or the one `recall`
  tool. At most 5 rounds; every round's tokens are counted.
- **Next step.** The model replies to the user's real next message; a judge that sees the real continuation scores
  each reply 0 to 3, blind to the arm. 20 Intern held-out cases.
- **Intervals** are 95% bootstrap intervals over cases, paired with the arm named.

Arm names in the tables, and what they are in the code:

| name here | arm | what it does |
|---|---|---|
| truncation | `truncate` | the newest turns that fit |
| layout only | `skeleton` | all user and agent text, every tool call as a one-line trace, newest outputs; no Drex |
| Drex cut, whole outputs | `prune` | Drex judges each tool output needed, gist or dead; the budget is spent by rank |
| **Drex cut** | `spans:traces=drex` | the same in 2,000-character pieces, and Drex may also drop call traces |
| Drex-picked statements | `brief` | the agent's own paragraphs picked by Drex, in place of the history |
| checked brief | `briefv` | a brief written by the model; Drex drops lines the session does not support |
| index | `pointer`, `fresh` | newest turns plus an index of the archived session; `fresh` has Drex star calls |
| LLM summary | `intern-main`, `intern-main15` | Intern's own compaction at 35% and 15%, from the replay run |
| small summaries | `intern-P`, `intern-A` | two other Intern summary arms from the replay run |
| self-edit | `selfedit` | the agent rewrites its own transcript with a sandboxed shell (FreeHand's prompt) |
| notes + Drex cut | `hybrid` | the self-edit notes (at most half the budget), then Drex's cut of the session |
| brief + Drex cut | `hybrid:notes=brief` | the same with the model-written brief as the notes |
| brief from Drex's 35% cut + Drex cut | `distilled` | the same, the brief written from Drex's 35% cut and not from the whole session |
| fast-jev-compaction | `fjc` | `fast-jev-compaction@0.4.1` unchanged, Drex as its asker |
| automatic recall | `recall` | a 15% context plus the pieces Drex picks for the questions, appended |
| recall tool | `--tool recall` | the agent calls `recall(questions)`; Drex picks the passages |

## Results on the held-out cases

### Context alone

All 80 held-out cases, 790 questions. Cost and time are per compaction.

| arm | questions right | vs truncation at 35% | abstained | context tokens | cost | seconds |
|---|---|---|---|---|---|---|
| full session | 100% | +0.23 [+0.19, +0.27] | 0% | 65.7K | | |
| **35% budget** | | | | | | |
| truncation | 77% | – | 16% | 31.3K | 0 | 0 |
| layout only | 83% | +0.06 [+0.04, +0.09] | 11% | 32.0K | 0 | 0 |
| Drex-picked statements | 82% | +0.05 [+0.03, +0.07] | 13% | 31.5K | $0.003 | 1.9 |
| Drex cut, whole outputs | 89% | +0.12 [+0.08, +0.15] | 6% | 32.7K | $0.004 | 2.3 |
| **Drex cut** | **90%** | **+0.13 [+0.10, +0.16]** | 5% | 31.9K | $0.004 | 3.3 |
| **15% budget** | | | | | | |
| truncation | 59% | -0.18 [-0.21, -0.14] | 29% | 13.9K | 0 | 0 |
| index (`pointer`) | 64% | -0.13 [-0.17, -0.09] | 24% | 12.8K | 0 | 0 |
| index with Drex stars (`fresh`) | 64% | -0.13 [-0.17, -0.10] | 24% | 12.8K | $0.003 | 2.3 |
| Drex-picked statements | 68% | -0.09 [-0.12, -0.05] | 21% | 13.8K | $0.003 | 2.0 |
| layout only | 69% | -0.08 [-0.12, -0.04] | 19% | 14.2K | 0 | 0 |
| **Drex cut** | **77%** | **+0.00 [-0.04, +0.04]** | 14% | 14.2K | $0.004 | 3.9 |
| **about 7K tokens** | | | | | | |
| fast-jev-compaction | 62% | -0.15 [-0.19, -0.10] | 26% | 7.0K | $0.001 | 1.2 |
| Drex cut held to that size | 62% | -0.15 [-0.20, -0.10] | 26% | 7.2K | $0.004 | 3.4 |

- What Drex adds over the same layout without it: +0.07 [+0.04, +0.10] at 35% and +0.08 [+0.05, +0.11] at 15%.
- Pieces against whole outputs: +0.01 [-0.01, +0.03]. Not a real difference.
- Wrong answers are under 1% for every arm: a context that lacks something makes the model abstain, not invent.
- By agent, Drex cut at 35% / 15%: Intern 88% / 74%, Claude Code 92% / 83%, pi 94% / 83%. Truncation: 76% / 57%,
  75% / 59%, 81% / 67%.

The 50 Intern held-out cases, 495 questions, where the summary and the model-written arms also ran:

| arm | questions right | vs the LLM summary at the same budget | context tokens | cost |
|---|---|---|---|---|
| **35% budget** | | | | |
| truncation | 76% | | 31.0K | 0 |
| LLM summary | 86% | – | 33.2K | $0.20 |
| Drex cut, whole outputs | 87% | +0.01 [-0.04, +0.05] | 31.8K | $0.004 |
| **Drex cut** | 88% | +0.02 [-0.01, +0.06] | 29.9K | $0.004 |
| notes + Drex cut | 90% | +0.04 [-0.00, +0.08] | 30.0K | $0.23 |
| **15% budget** | | | | |
| truncation | 57% | | 12.9K | 0 |
| LLM summary | 75% | – | 15.7K | $0.20 |
| **Drex cut** | 74% | -0.01 [-0.06, +0.03] | 13.6K | $0.004 |
| checked brief | 76% | +0.01 [-0.02, +0.04] | 12.2K | $0.19 |
| brief + Drex cut | 81% | +0.06 [+0.02, +0.09] | 13.5K | $0.19 |
| **notes + Drex cut** | **83%** | **+0.08 [+0.04, +0.11]** | 13.4K | $0.23 |
| brief from Drex's 35% cut + Drex cut | 78% | +0.03 [-0.01, +0.07] | 13.5K | $0.10 |
| **smaller** | | | | |
| self-edit | 79% | | 3.5K | $0.23, 51 s |
| small summary P | 80% | | 6.7K | $0.25 |
| fast-jev-compaction | 61% | | 7.6K | $0.002 |
| small summary A | 65% | | 3.3K | $0.21 |

Seconds for the summary are not in the replay run. For the model-written arms the model call is cached per case and
is not in the seconds column; the self-edit call took 51 s (median) and 95 s (90th percentile).

### Where each arm loses

Questions right by the third of the history the answer is in. "A term cut" means an exact name or value of the
reference answer is no longer in the context; "all there" means every one still is.

All 80 held-out cases, 790 questions:

| arm | oldest third | middle | newest third | missed | a term cut / all there |
|---|---|---|---|---|---|
| truncation, 35% | 50% | 81% | 100% | 181 | 99 / 82 |
| layout only, 35% | 65% | 85% | 100% | 132 | 69 / 63 |
| Drex cut, 35% | 88% | 88% | 95% | 78 | 36 / 42 |
| truncation, 15% | 39% | 46% | 92% | 323 | 200 / 123 |
| layout only, 15% | 53% | 70% | 85% | 243 | 142 / 101 |
| Drex cut, 15% | 70% | 79% | 83% | 180 | 98 / 82 |
| fast-jev-compaction | 49% | 61% | 77% | 297 | 204 / 93 |

The 50 Intern held-out cases, 495 questions:

| arm | oldest third | middle | newest third | missed | a term cut / all there |
|---|---|---|---|---|---|
| truncation, 35% | 48% | 80% | 100% | 117 | 64 / 53 |
| LLM summary, 35% | 70% | 88% | 100% | 69 | 40 / 29 |
| Drex cut, 35% | 84% | 87% | 94% | 57 | 27 / 30 |
| notes + Drex cut, 35% | 84% | 91% | 93% | 51 | 21 / 30 |
| truncation, 15% | 36% | 43% | 92% | 214 | 135 / 79 |
| LLM summary, 15% | 62% | 70% | 94% | 122 | 75 / 47 |
| Drex cut, 15% | 61% | 77% | 83% | 129 | 72 / 57 |
| notes + Drex cut, 15% | 73% | 83% | 92% | 85 | 43 / 42 |
| self-edit | 71% | 78% | 88% | 105 | 64 / 41 |
| fast-jev-compaction | 47% | 60% | 77% | 191 | 129 / 62 |

Patterns:

- **Truncation forgets the start at either budget. At 35% the summary does too, and Drex's cut does not** (84%
  against 70%). At 15% the cut and the summary are level on the oldest third (61% and 62%); the cut is ahead in the
  middle (77% against 70%) and behind on the newest third (83% against 94%).
- **The cut pays in the newest third** (94% against 100% at 35%): only a quarter of its budget is reserved for the
  newest turns.
- **About half of the cut's misses still had every answer term in the context** (42 of 78 at 35%). The fact was kept
  without the lines that explain it: a file name survives, the reason it mattered does not.
- **At 15% the layout itself takes most of the room.** With every call trace kept, the user text, agent text, call
  traces, cut notes and newest turns fill 84% of the budget (median, tuning cases). Letting Drex drop call traces
  too brings that to 64% (50% on held-out, against 34% at a 35% budget). In 10 of the 80 held-out cases the layout
  alone is over the 15% budget, and calls then go by rank before any output can be kept.
- **The misses are details of code read or written long ago**: a helper's name, a test file, an exact value. With
  the archive in reach nearly all of them come back (next section).

### With the archive in reach

50 Intern held-out cases, 15% budget. The model may look into the uncut session before it answers.

| context | tool | questions right | calls | rounds | tokens over all rounds |
|---|---|---|---|---|---|
| truncation | grep and read | 93% | 3.9 | 4.7 | 81.0K |
| index (`pointer`) | grep and read | 94% | 3.9 | 4.4 | 75.0K |
| Drex cut | grep and read | 96% | 3.1 | 3.8 | 63.4K |
| truncation | recall on word search | 93% | 3.5 | 4.5 | 83.9K |
| truncation | **recall on Drex** | **97%** | **2.1** | 3.1 | 55.0K |
| Drex cut | **recall on Drex** | **98%** | **1.7** | 2.7 | 47.0K |

Paired differences in questions right:

- recall on Drex against recall on word search, both after truncation: +0.040 [+0.018, +0.062]
- recall on Drex against grep and read, both after truncation: +0.040 [+0.016, +0.066]
- recall on word search against grep and read: -0.000 [-0.034, +0.034]
- Drex cut with recall on Drex against truncation with grep and read: +0.048 [+0.022, +0.075]

A recall call costs $0.004 to $0.005 of Drex. Dollar cost per answer is left out: it ran from $0.03 to $0.07 with
the provider's prompt caching, which was not steady between runs.

**Automatic recall** needs no tool call: the 15% context gets the pieces Drex picks for the questions appended
(at most 10% of the window more). All 80 held-out cases:

| arm | questions right | context tokens |
|---|---|---|
| Drex cut, 15% | 77% | 14.2K |
| Drex cut, 35% | 90% | 31.9K |
| Drex cut, 15% + recall by Drex | 92% | 20.5K |
| Drex cut, 15% + recall by word search | 91% | 21.6K |
| truncation, 15% + recall by Drex | 88% | 19.3K |

Here word search does as well as Drex (+0.01 [-0.01, +0.03]). The questions were written by a model that had the
session in front of it and they repeat its identifiers, which suits word search. When the agent phrases the question
itself, as in the tool table, Drex is 4 points ahead.

### The next step

20 Intern held-out cases, taken in hash order. The provider refused one truncation reply, so that row has 19.

| arm | next step (0–3) | vs the full session | replies scored 0 or 1 |
|---|---|---|---|
| full session | 2.85 | – | 5% |
| truncation, 35% | 2.70 | -0.15 [-0.50, +0.10] | 15% |
| LLM summary, 35% | 2.75 | -0.10 [-0.40, +0.20] | 10% |
| Drex cut, 35% | 2.90 | +0.05 [-0.15, +0.30] | 5% |
| truncation, 15% | 2.68 | -0.16 [-0.53, +0.21] | 16% |
| LLM summary, 15% | 2.70 | -0.15 [-0.50, +0.20] | 15% |
| Drex cut, 15% | 2.90 | +0.05 [-0.15, +0.30] | 5% |
| notes + Drex cut, 15% | 2.80 | -0.05 [-0.35, +0.20] | 10% |
| Drex cut, 15% + recall for the user's message, by Drex | 2.90 | +0.05 [-0.15, +0.30] | 5% |
| Drex cut, 15% + recall for the user's message, by word search | 2.70 | -0.15 [-0.45, +0.15] | 10% |
| fast-jev-compaction | 2.80 | -0.05 [-0.30, +0.20] | 5% |
| self-edit | 2.60 | -0.25 [-0.65, +0.10] | 20% |
| truncation, 15%, with grep and read | 2.85 | +0.00 [-0.30, +0.30] | 5% |
| Drex cut, 15%, with grep and read | 2.75 | -0.10 [-0.40, +0.20] | 10% |
| truncation, 15%, with the recall tool | 2.60 | -0.25 [-0.65, +0.10] | 20% |
| Drex cut, 15%, with the recall tool | 2.90 | +0.05 [-0.15, +0.30] | 5% |

No arm can be told from the full session on 20 cases: every interval includes zero. Drex's cut is at the top (2.90
at both budgets) and self-edit and truncation at the bottom, but that order is not established. The user's next
message can usually be acted on from the newest turns, which every arm keeps, so this measure separates arms far
less than the questions do; the earlier 70-case replay run showed the same (2.59 to 2.90). With a tool in reach
the model looked something up before replying in about half the cases (0.7 to 1.1 calls).

A free check on all held-out cases (79 of the 80 have enough such names): of the exact names the real continuation
goes on to use (paths, functions, commands the session had already shown), how many does the context still hold?

| arm | 80 held-out | 50 Intern held-out | context (est. tokens) |
|---|---|---|---|
| truncation, 35% | 80.1% | 81.8% | 37K |
| LLM summary, 35% | | 83.1% | 40K |
| notes + Drex cut, 35% | | 83.2% | 36K |
| Drex cut, 35% | 86.0% | 84.9% | 36K |
| truncation, 15% | 64.5% | 64.8% | 15K |
| Drex cut, 15% | 65.4% | 64.0% | 16K |
| LLM summary, 15% | | 68.0% | 18K |
| notes + Drex cut, 15% | | 62.7% | 16K |
| Drex cut, 15% + recall for the user's message, by Drex | 70.6% | | 19K, 4.7 pieces |
| Drex cut, 15% + recall for the user's message, by word search | 70.7% | | 21K, 8.0 pieces |
| fast-jev-compaction | 50.2% | 49.6% | 8K |
| self-edit | | 46.2% | 5K |

At 35% Drex's cut holds the most; at 15% the arms are within a few points and the summary is ahead. Recall for
the user's waiting message adds 5 points; Drex and word search bring back the same share, Drex with 41% fewer
pieces.

### Compacting more than once

Sessions with two cuts (19 later cuts, 14 held-out and 5 tuning): compact at the first cut, carry the result on,
compact again at the second.

| arm | once | twice | difference |
|---|---|---|---|
| Drex cut, 35% | 90% | 89% | -0.01 [-0.05, +0.03] |
| Drex cut, whole outputs, 35% | 90% | 88% | -0.02 [-0.06, +0.02] |
| Drex cut, 15% | 79% | 76% | -0.03 [-0.08, +0.02] |

Compacting every time the context grows by a tenth of the window (tuning cases only): 4 compactions at 35% answer
92% against 95% once (-0.03 [-0.06, +0.01]); 6 compactions at 15% answer 77% against 82% (-0.05 [-0.10, +0.00]). The loss is in the oldest
and middle thirds. Not checked: notes + Drex cut compacted twice.

## The candidates, one by one

| | candidate | verdict | signal |
|---|---|---|---|
| C0 | fast-jev-compaction on Drex | 62% at 7.0K tokens | It drops 91% of the session (tuning cases) whatever the window. Its misses are spread over the whole session, the newest third included (77%). |
| C1 | Drex cut, whole outputs | 89% / – | Works. Pieces add a point at most. |
| C2 | **Drex cut** | **90% / 77%** | The base to ship. Loses 5 points in the newest third at 35%. |
| C3 | intent: the agent says what it does next, Drex cuts against it | tuning only: 93% / 82% against 95% / 82% without | A $0.21 model call that changed nothing. Dropped before the finals. |
| C4 | Drex-picked statements | 82% / 68% | The agent's own paragraphs are 4% of a session; picking among them is no substitute for tool outputs. Level with layout only. |
| C4 | checked brief | – / 76% | Level with the summary. Drex dropped about 1 line in 49: the model's brief rarely says anything the session does not support, so the check has nothing to catch. |
| C5 | index, with or without Drex stars | 64% alone; 94% with grep and read | The stars do nothing (1.5 of 78 calls starred). What matters is that the archive can be reached, not the index. |
| ref | self-edit | 79% at 3.5K tokens | The densest context of all, a median 12% of its budget, but 51 s and $0.23, and it loses exact values (64 of 105 misses had a term cut). FreeHand edits at any time; this replay could only ask at the cut. |
| new | notes + Drex cut | 90% / 83% | Notes and evidence add up: at 15%, +9 over the cut alone and +4 over the notes alone. |
| new | automatic recall | 92% from a 15% context | Works; word search matches it on these questions. |
| new | **recall tool** | **97–98%, 1.7–2.1 calls** | The Drex-specific win: +4 over word search and over grep and read. |

Tried on the tuning cases after the note asking for decision-model-centric ideas, and not carried further:

| idea | result | signal |
|---|---|---|
| compact every turn ("always on") | -3 at 35%, -5 at 15% | Each compaction costs about a point. Compact rarely. |
| steer the cut by the user's waiting message | names of the next steps held: 72.2% against 70.7% at 15%, 82.7% against 84.7% at 35% | No gain. |
| anchor the cut on the user's earlier asks | answer terms held: 71.3% at 17K tokens, against 76.8% at 20K for the cut and 72.1% at 20K for the layout alone | No gain. |
| finer pieces (500 and 1,000 characters) | answer terms held: 79.7% and 77.6% against 76.8% at 15%; 85.5% and 87.0% against 86.3% at 35% | Within noise. |
| risk dial: size the cut by Drex's probabilities | rank correlation of "needed" mass cut with questions missed: about 0 over 100 cases | Drex's probabilities rank pieces inside a session; they do not say how much a session loses. |
| a brief written from Drex's 35% cut, then Drex's cut | 87% at 15% for $0.12, against 90% for $0.22 with the brief from the whole session | Half the cost for 3 points. Held-out (50 Intern cases): 78% for $0.10, against 81% for $0.19 (-0.02 [-0.04, -0.00]) and 74% with no brief. |

## Signals for what to build next

1. **Asking Drex what to keep has reached its ceiling.** Its "needed" judgement ranks pieces only a little better
   than chance at finding the pieces that hold an answer (AUC 0.56 to 0.68 on the tuning cases across the wordings,
   against 0.47 to 0.52 for plain recency), and no steer moved it: stated intent,
   the waiting message, past asks, finer pieces, three wordings. More work on that question is unlikely to pay.
2. **Asking Drex with the question in hand works.** Asked what will be needed, Drex gives 0.5 or more to 1 piece in
   150; asked which piece answers a given question, it gives 0.5 or more to 60% of the pieces it returns and 0.9 or
   more to 18% (held-out cases).
   Decisions belong at the moment the question is known: recall, not a cleverer cut.
3. **Drex beats search when the agent phrases the question**, not when an exam writer does. The product surface is
   the tool.
4. **Written notes are the one thing Drex cannot make, and they add 8 points at 15%.** A brief written from Drex's
   cut costs half as much and keeps about half of that gain.
5. **The newest turns deserve more than a quarter of the budget at 35%.** The tuning cases scored 100% on the newest
   third, so this only showed on held-out.
6. **Keep the neighbours.** Half the misses had every term but not the explanation; keeping the lines around a kept
   piece, or the agent's sentence that used it, is untested.
7. **The layout is the cost at 15%.** It takes half to two thirds of the budget before Drex keeps a single output;
   shorter call traces and cut notes are the cheapest room there is.
8. **Drex refuses a state that quotes a data URL** (`data:image/png;base64,…`): 7 of the 80 held-out sessions. The
   client now breaks the pattern before sending; any integration that sends tool outputs needs the same.

Not built, worth a look: a ledger of the user's asks with Drex's status for each (done, in progress, not started);
a heat map of a session by Drex's keep probability, for the README; Drex checking the agent's first reply after a
compaction against the archive.

## What the numbers support

- Against an LLM summary: the same share of questions right (88% and 86% at 35%, 74% and 75% at 15%, intervals
  overlap), for $0.004 against $0.20, in 3 to 4 seconds. At 35% it also keeps the start of the session (84% against
  70% of questions about the oldest third); at 15% the two are level there.
- Against fast-jev-compaction: it chooses its own size, about 7K tokens, and answers 62%; drex-compact answers 77%
  at 15% and 90% at 35%. At equal size the two tie, so the claim is the size control and the recall, not a better
  judgement.
- Against grep over the old session: 4 points more right with 46% fewer calls and 32% fewer tokens, and 4 points
  over the same tool on word search.
- Against a self-editing agent: self-edit answers 79% from 3.5K tokens but takes 51 s and $0.23 a compaction.

These are measured on private sessions with questions a model wrote. Before any of them is published they need a
run on sessions that can be shown.

## What was not checked

- The next-step judge ran on 20 cases; its intervals are wide.
- The questions are written from the full session by a model and lean on exact names. That favours word search in
  the automatic-recall table.
- Automatic recall sees the questions. It is comparable with the lookup tables, not with the context-alone ones.
- The new Claude Code and pi cases have no host summary, no notes arm and no lookup run.
- The notes in "notes + Drex cut" are the self-edit notes written at the cut, with the whole session in view.
- Seconds for arms with a model call leave that call out; the summary's time was not recorded by the replay run.
- Compacting every turn ran on the tuning cases only.
- The tables above are all replays from a cut. What was then run inside live agents is under "In running agents"
  below: one run an arm, a check of the mechanism and not a measurement.

## In running agents

After the eval, the cut and recall were built for three agents and each was run where it installs. The eval's
tables stand as they are; these are single runs.

**pi** (the extension supplies the compaction; `eval/live.ts`, pi over RPC with no other extension, `gpt-6.1-sol`).

- Six held-out pi sessions of 113K to 180K tokens were opened in pi at the case's cut, compacted with `/compact`,
  and asked the case's questions with `recall` as the only tool. At a 35% budget: 57 of 59 right, 1.0 recall calls
  a case. At 15%: 58 of 59, 2.0 calls. The eval on the same cases, context alone: 54 of 59 and 44 of 59 for Drex's
  cut, 44 and 39 for truncation. A compaction took 3.3 to 5.8 seconds.
- A fresh task in a scratch copy of this repo: read every source file, then answer seven questions about exact
  values in them. With the cut forced at 30K tokens the extension compacted once, between two turns, in 1.2
  seconds; the agent made 3 recall calls and answered 7 of 7.

**Claude Code and Codex** (the agent keeps its own summary; the hooks archive the session, hand back what Drex
ranks highest and name the recall command; `eval/hosts.ts`). The agent reads the same source without being told
what it will be asked, the session is compacted, the files are removed, and it is asked the seven questions. Each
agent ran once with drex-compact and once without.

| agent | compaction | with drex-compact | without |
|---|---|---|---|
| Claude Code, Sonnet | `/compact`, once | 7 of 7; 8 tool calls, 7 of them recall; 196K input tokens over the requests | 7 of 7; 20 tool calls, grep and Read over its own transcript file; 755K input tokens |
| Codex, low reasoning | its own, twice while reading | 7 of 7; one recall call and one search of the archive | 2 of 7; "unknown" for the other five |

Both hooks ran in both agents, and what the second one hands back reached the agent whole (8,020 and 6,948
characters). Claude Code's summary names the session's transcript file, which is how the agent without
drex-compact found the values; Codex's compaction leaves nothing to search.

Two earlier runs of these tasks were thrown away: the scratch copy held `eval/live.ts` and `eval/hosts.ts`, which
contain the questions and their answers. Both files are now left out of the copy.

## Spend

OpenAI: **$277.85** of the $300 cap, 5,860 calls.

| | |
|---|---|
| answering the questions, context alone | $161.48 |
| writing the questions and cutting the 30 new cases | $29.32 |
| answering with grep and read or the recall tool | $23.72 |
| briefs: from the whole session $13.69, from Drex's cut $7.07 | $20.76 |
| self-edit compactions | $16.51 |
| next-step replies and the judge | $16.29 |
| grading | $5.57 |
| intent statements | $4.14 |

Drex: **about $10.50** at its list price ($0.04 per million tokens): $9.31 in the compactions kept and $1.20 in
recall-tool calls; reruns that were overwritten are not counted. That is over the $5 the plan set. The plan did
not allow for the second round of ideas, and recall sends the whole session on every call.

Per compaction: Drex cut $0.004; LLM summary $0.20; brief $0.20; brief from Drex's cut $0.10; self-edit $0.23.
A recall call is $0.004 to $0.005.

## Running it

```
node eval/run.ts compact --arm "spans:traces=drex@35" --split heldout
node eval/run.ts answer  --arm "spans:traces=drex@35" --split heldout
node eval/run.ts grade   --arm "full,spans:traces=drex@35" --split heldout
node eval/run.ts report  --arm "full,truncate@35,spans:traces=drex@35" --split heldout
node eval/run.ts patterns --arm "spans:traces=drex@35" --split heldout
node eval/run.ts answer --lookup      --arm "truncate@15" --split test    # grep and read
node eval/run.ts answer --tool recall --arm "truncate@15" --split test    # recall on Drex; --tool words for word search
```

Splits are `dev` (20 tuning), `test` (50 Intern held-out), `new` (30), `heldout` (80). The Intern cases are read
from the folder `REPLAY_DIR` names; without it the eval runs on the cases built from local sessions, and
[eval/README.md](eval/README.md) walks through that run. Keys come from the environment (`DREX_API_KEY`,
`OPENAI_API_KEY`), and `SPEND_CAP_USD` stops the eval (20 by default; it was 300 for these runs). Contexts, answers
and grades are kept under `.bench/` and are reused.
