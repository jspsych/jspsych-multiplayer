---
"@jspsych-multiplayer/adapter-multiplayer-firebase": minor
"@jspsych-multiplayer/adapter-multiplayer-local": minor
"@jspsych-multiplayer/plugin-multiplayer-countdown": minor
---

Support `jsPsych.multiplayer.now()`, the group's shared clock. The Firebase adapter reports Firebase's server time (`.info/serverTimeOffset`) through the new optional `serverTimeOffset()` connection method, and the local adapter reports an offset of 0, since its tabs share one computer's clock. `multiplayer-countdown` now times the group's countdown with `now()`, so a computer whose clock is wrong no longer shifts the countdown for everyone when the backend reports its time, and records whether it did in the new `clock_synced` data field.
