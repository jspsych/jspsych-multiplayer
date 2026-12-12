# @jspsych-multiplayer/utils

## 0.1.0

### Minor Changes

- [#107](https://github.com/jspsych/jspsych-multiplayer/pull/107) [`403bfc4`](https://github.com/jspsych/jspsych-multiplayer/commit/403bfc482be7162b45432b0c7836af43c1eac919) Thanks [@jodeleeuw](https://github.com/jodeleeuw)! - Add `@jspsych-multiplayer/utils`, the helpers the multiplayer plugins and adapters share: `isMultiplayerError`, `outcomeOf` and the `MultiplayerOutcome` type, `pluginTimeout`, `remainingParticipants`, `sealedGroupSize`, `withoutLeft`, the `waitForAll` barrier, and the adapter helpers `sessionIdFromUrl`, `tabId`, `generateId`, and `validateId`.

- [#117](https://github.com/jspsych/jspsych-multiplayer/pull/117) [`a11a562`](https://github.com/jspsych/jspsych-multiplayer/commit/a11a562e80a6da232bc2e05f7021461a59f2036b) Thanks [@htsukamoto5](https://github.com/htsukamoto5)! - Add opt-in round coordination for two-player reference games, so both players reach the same outcome for each round even when one page builds the trial late or stalls.

  - utils: `createRoundCoordinator(multiplayer, options)` returns a `RoundCoordinator` for a fixed pair. The matcher decides the round: it commits one result, either a selection or a timeout, and both players confirm that they built the trial, received the result, and finished feedback before the trial ends. Each step has a deadline (`deadlines.preparation`, `response`, `receipt`, `feedback`, `write`). A missed confirmation or a lost connection fails the round with a stated cause, and keeps any result already accepted.
  - reference-game: the new `round_coordinator` parameter takes a factory that returns a coordinator, and `on_round_state` observes each phase of the round. In coordinated mode the coordinator owns the response deadline, so `selection_timeout` and `round_timeout` are not used. Rows add `coordination_round_id`, `coordination_result`, `coordination_failure`, `coordination_local_submission` and `coordination_raw_plugin_result`. `coordination_diagnostics: true` also saves local timing diagnostics in the row.

  Without `round_coordinator`, the plugin behaves as before. Known limitation: a direct `jsPsych.abortExperiment()` during a coordinated round saves the row without its coordination fields ([#118](https://github.com/jspsych/jspsych-multiplayer/issues/118)).
