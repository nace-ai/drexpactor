# Changelog

## [0.5.1] - 2026-12-24

- OpenCode 2: `recall` is on the model's own tool list, beside `read` and `grep`. It was only inside Code Mode's
  `execute`, where the model had to look it up first.
- README: Drex Max v2.5 is the #1 decision model on the Artificial Analysis Decision Index. The same in the Python
  package's README, 0.3.1.

## [0.5.0] - 2026-12-23

When Drexpactor compacts is unchanged unless you set a percentage.

- `DREXPACTOR_AT` also takes a percentage of the model's window, like `40%`. It never compacts below 180000 tokens.
- Each compaction says what set it off: the context, its share of the window, and the setting or limit.
- A `DREXPACTOR_AT` or `DREXPACTOR_KEEP` that cannot be used, like `300k`, gets a warning. It was ignored in silence.
  A `DREXPACTOR_AT` between 0 and 1, which compacted after every turn, is now one of these.
- README: when each agent compacts, and what `DREXPACTOR_KEEP` is a share of.
- The same in the Python package, 0.3.0.

## [0.4.1] - 2026-12-23

- OpenCode 2: when the session already fits, as on an early `/compact`, Drexpactor leaves the compaction to OpenCode.
  It used to hand the session back whole, and OpenCode compacted again at once.

## [0.4.0] - 2026-12-23

- OpenCode 2: the plugin loads there, and Drex's cut is OpenCode's compaction, so OpenCode writes no summary. OpenCode
  keeps the newest turns beside it, and `recall` brings back what was cut. The same package still runs on OpenCode 1.
- The tests run on Windows too.

## [0.3.1] - 2026-12-17

- pi.dev: the package's page shows the README's hero and a recording of a live compaction in pi, starting as Drex
  reads the session.

## [0.3.0] - 2026-12-17

- In pi, each compaction plays above the editor while Drex reads the session: the session is drawn oldest first,
  every piece as tall as Drex's chance that the work still needs it, and the cut sweeps through it. Then it moves
  into the chat as a card; expand it for the largest pieces kept and cut.
- `/drexpactor` opens the last compaction piece by piece, with the text of each piece from the archive.
- A compaction that would cut nothing is no longer made: between turns the next turn tries again, and on `/compact`
  pi compacts by itself.

## [0.2.1] - 2026-12-16

- README and package description: Drex's rank and the measured result.

## [0.2.0] - 2026-12-15

- The OpenCode plugin: the cut is sent in place of the old turns before each model call, and `recall` is a tool.

## [0.1.0] - 2026-12-15

- The pi extension: Drex's cut of the session takes the place of pi's written summary, and `recall` brings back what
  was cut.
