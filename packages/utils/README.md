# @jspsych-multiplayer/utils

Shared helpers for plugins and adapters built on the jsPsych multiplayer API (`jsPsych.multiplayer`). Experiments mostly don't need it directly: the plugins use it. The exception is the round coordinator, which an experiment passes to the reference-game plugin.

## Round coordinator

`createRoundCoordinator(multiplayer, options)` lets two players agree on one result per round. One player's page, the authority, commits the result, and both pages confirm each step before the round completes. The reference-game plugin uses it for [coordinated rounds](../plugin-multiplayer-reference-game/README.md#coordinated-rounds); most experiments use it through that plugin rather than directly.

| Option        | Description                                                                                                                 |
| ------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `members`     | The two participant ids.                                                                                                    |
| `authorityId` | The member whose page commits the result.                                                                                   |
| `roundIndex`  | A non-negative integer, used only once per authority in the session.                                                        |
| `deadlines`   | `{ preparation, response, receipt, feedback, write }`, each a positive number of ms. Both players must use the same values. |
| `validate`    | `(value) => boolean`: whether a submitted value is a valid result. Both players must use the same check.                    |
| `signal`      | Optional `AbortSignal`. Aborting it fails the round with reason `"cancelled"`.                                              |
| `diagnostics` | Optional, default `false`. Records timing events in `state.diagnostics`.                                                    |

It returns a `RoundCoordinator`:

| Member                | Description                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `state`               | The current state: `{ roundId, phase, revision, result, failure, pendingWrites }`.                                                         |
| `ready()`             | Tell the other page this one is ready. The round becomes active once both are.                                                             |
| `submit(value)`       | Authority only. Commits `value` as the result before the response deadline, or a timeout after it. Returns whether a result was committed. |
| `ack("result", id)`   | Confirm that this page received the result.                                                                                                |
| `ack("feedback", id)` | Confirm that this page finished feedback, after receiving the result.                                                                      |
| `subscribe(callback)` | Calls `callback` with the state now and on every change. Returns a function that unsubscribes.                                             |
| `abort(reason?)`      | Fail the round (reason `"cancelled"` by default), keeping any accepted result.                                                             |
| `dispose()`           | Remove its timers and subscriptions. Call it when you are done with the round.                                                             |

`phase` moves through `"preparing"`, `"active"`, `"result"` and `"complete"`, or ends at `"failed"`. `result` is `{ id, kind, value, rt }`: `kind` is `"selection"` or `"timeout"`, `value` is `null` for a timeout, and `rt` is measured on the authority's page from the start of the active phase. The first result is final. Treat the round as done only when `phase` is `"complete"` and `pendingWrites` is `0`.

A missed deadline, a member leaving, a closed connection, a restart or `abort()` fails the round, and `failure` (`{ reason, phase, reporter }`) records why. A failure is never turned into a timeout result, and a result accepted before the failure is kept. The coordinator does not score anything, and if the authority's page stalls, the round fails; the other page does not take over. It trusts the members' pages, so it does not protect against a participant forging their own data.

## For plugins

| Helper | What it does |
| --- | --- |
| `getMultiplayer(jsPsych, packageName)` | Returns `jsPsych.multiplayer`, or throws a clear error on a jsPsych build without it. |
| `isMultiplayerError(e, code?)` | True when `e` is a `MultiplayerError`, with the given `code` if one is passed. Matches by name, so it works across bundles. |
| `outcomeOf(e)` | The `multiplayer_outcome` a trial records for a failed wait (`timeout`, `participant_left`, `connection_lost`, `cancelled`), or `null` for an error to rethrow. |
| `pluginTimeout(value)` | A plugin's `timeout` parameter as milliseconds, or `null` for no limit (plugins treat `null`, `0`, and negative values as no limit). |
| `remainingParticipants(multiplayer)` | The other participants a wait should depend on: the sealed roster minus those who left, or else the others connected now. |
| `sealedGroupSize(multiplayer)` | Members of a sealed group who haven't left, or `null` before the group is sealed. |
| `withoutLeft(ids, presence)` | The IDs whose participants haven't left. |
| `waitForAll(multiplayer, key, { count, participants, timeout, signal })` | Resolves once `count` participants have a value under `key` in the current trial's data. |

Every multiplayer plugin records how its trial ended in `multiplayer_outcome` (`completed`, `timeout`, `participant_left`, `connection_lost`, or `cancelled`), plus `left_participant` when someone left. The `MultiplayerOutcome` type lists the values.

## For adapters

| Helper | What it does |
| --- | --- |
| `sessionIdFromUrl(param?)` | Reads `?mp_session=` (or `param`), or mints one and writes it into the URL so the link can be shared. |
| `tabId(storageKey)` | An ID that survives reloads of this tab, kept in `sessionStorage`. |
| `generateId()` | A random UUID. |
| `validateId(adapterName, label, value)` | Throws unless `value` is an ID every adapter can store: non-empty, without `: / . # $ [ ]`. |
