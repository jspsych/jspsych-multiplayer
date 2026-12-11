import {
  getMultiplayer,
  MultiplayerOutcome,
  outcomeOf,
  remainingParticipants,
  Multiplayer,
  RoundCoordinator,
  RoundDiagnosticEvent,
  RoundState,
} from "@jspsych-multiplayer/utils";
import {
  GroupSessionData,
  JsPsych,
  JsPsychPlugin,
  ParameterType,
  PresenceData,
  TrialType,
} from "jspsych";

import { version } from "../package.json";
import { ChatMessage, appendOwnMessage, mergeMessages } from "./chat-core";
import {
  InteractionEvent,
  ScoreResult,
  ScoringSpec,
  ScrambleMode,
  ShuffleFn,
  SlotAssignment,
  StimulusSpec,
  Submission,
  assignObject,
  displayOrder,
  isComplete,
  nextUnfilledSlot,
  readSubmission,
  runningScore,
  scoreAssignment,
} from "./reference-core";

// Public types are part of the API. They erase at build time, so exporting them does not add a
// runtime named export — the bundle stays a single default export, per the jsPsych plugin packaging
// convention (`output.exports: "default"`).
export type {
  InteractionEvent,
  ScoreResult,
  ScoringSpec,
  ScrambleMode,
  SlotAssignment,
  StimulusSpec,
  Submission,
} from "./reference-core";
export type { ChatMessage } from "./chat-core";

export interface ReferenceGameRoundContext {
  multiplayer: Multiplayer;
  authorityId: string;
  members: readonly string[];
  roundIndex: number;
  validate: (value: unknown) => value is Submission;
}
export type ReferenceGameRoundFactory = (
  context: ReferenceGameRoundContext,
) => RoundCoordinator<Submission>;

const info = <const>{
  name: "multiplayer-reference-game",
  version: version,
  parameters: {
    /** Optional fixed-authority round factory. FUNCTION prevents dynamic evaluation by jsPsych. */
    round_coordinator: {
      type: ParameterType.FUNCTION,
      default: null,
    },
    /** Local lifecycle observer, e.g. to pause reminders outside active interaction. */
    on_round_state: {
      type: ParameterType.FUNCTION,
      default: null,
    },
    /** Opt-in local visibility/feedback timing; no extra timers or shared writes. */
    coordination_diagnostics: {
      type: ParameterType.BOOL,
      default: false,
    },
    // ── Stimuli & display ───────────────────────────────────────────────────────────────────────
    /**
     * The shared object set (required). Each entry is `{ id, src?, html?, label? }`: `src` renders
     * an image URL, `html` renders inline SVG/HTML/emoji (experimenter-authored, so HTML is
     * allowed), otherwise `label` (or the id) renders as text. Length = number of objects on
     * screen (any N).
     */
    stimuli: {
      type: ParameterType.OBJECT,
      array: true,
      default: undefined,
    },
    /** Number of grid columns. Ignored when `rows` is set (columns are then derived). */
    columns: {
      type: ParameterType.INT,
      default: 6,
    },
    /** Number of grid rows; null derives the shape from `columns`. */
    rows: {
      type: ParameterType.INT,
      default: null,
    },
    /** Object display size in px; null lets the grid size itself. */
    cell_size: {
      type: ParameterType.INT,
      default: null,
    },
    /**
     * How the two layouts relate: `"independent"` (director and matcher see different scrambles —
     * the classic "you can't point by position" design), `"disjoint"` (as independent, but NO object
     * may occupy the same slot for both players — the stricter rule the original tangrams experiment
     * enforces, since under plain `independent` about a third of objects still coincide by chance),
     * `"shared"` (identical layouts), or `"matcher_only"` (director sees the canonical `stimuli`
     * order, matcher a scramble). `"disjoint"` requires at least 2 stimuli — a single object cannot
     * differ in position between layouts, so that combination fails loudly at setup.
     */
    scramble_mode: {
      type: ParameterType.STRING,
      default: "independent",
    },
    /**
     * Picks different arrangements within the session. Randomness is seeded by the session ID (or
     * the `randomSeed` connect option), so each group gets its own arrangements. (The round and — in
     * per-participant modes — the participantId are ALWAYS mixed in, so a fixed seed does not
     * collapse "independent" into "shared".)
     */
    seed: {
      type: ParameterType.STRING,
      default: null,
    },
    /** Show each object's `label` as a caption under it. */
    show_labels: {
      type: ParameterType.BOOL,
      default: false,
    },
    // ── Targets & scoring ───────────────────────────────────────────────────────────────────────
    /**
     * ORDERED target object ids (required). Length 1 = the classic click task; length ===
     * stimuli.length = the full-board match; any k in between works (k numbered answer slots).
     */
    targets: {
      type: ParameterType.STRING,
      array: true,
      default: undefined,
    },
    /**
     * Must the matcher reproduce the target ORDER (slot i must hold targets[i]), or only the set?
     * Null derives the classic defaults: true when k > 1, false when k = 1.
     */
    ordered: {
      type: ParameterType.BOOL,
      default: null,
    },
    /** `"per_slot"` (count correct slots out of k) or `"all_or_nothing"` (k or 0). */
    scoring: {
      type: ParameterType.STRING,
      default: "per_slot",
    },
    /**
     * `(assignment, targets) => number`. Your own scoring in place of `scoring`; the result is
     * rounded and kept between 0 and k. FUNCTION, so jsPsych passes the function itself rather than
     * calling it before the trial.
     */
    score_function: {
      type: ParameterType.FUNCTION,
      default: null,
    },
    // ── Roles ───────────────────────────────────────────────────────────────────────────────────
    /**
     * This participant's role: `"director"` or `"matcher"` (required). Typically supplied
     * dynamically from the role plugin: `role: () => jsPsychMultiplayerRole.getMyRole()`.
     */
    role: {
      type: ParameterType.STRING,
      default: undefined,
    },
    /** Display names for the two roles. */
    role_labels: {
      type: ParameterType.OBJECT,
      default: { director: "Director", matcher: "Matcher" },
    },
    /** Let the director click objects too (a local, unscored highlight — e.g. to think aloud). */
    director_can_select: {
      type: ParameterType.BOOL,
      default: false,
    },
    /** Who sees the target highlights before feedback: `"director"`, `"matcher"`, `"both"`, or `"none"`. */
    reveal_target_to: {
      type: ParameterType.STRING,
      default: "director",
    },
    // ── Communication (chat) ────────────────────────────────────────────────────────────────────
    /** Show the integrated free-text chat panel. */
    chat_enabled: {
      type: ParameterType.BOOL,
      default: true,
    },
    /** Focus chat once during round initialization if sending is available. Dynamic per trial. */
    chat_autofocus: {
      type: ParameterType.BOOL,
      default: false,
    },
    /** Move focus to chat when the participant types while no text field has focus. Dynamic per trial. */
    chat_type_to_focus: {
      type: ParameterType.BOOL,
      default: false,
    },
    /** Who may SEND messages: `"director"`, `"matcher"`, or `"both"` (everyone always reads). */
    chat_role: {
      type: ParameterType.STRING,
      default: "both",
    },
    /** Cap on messages this participant may send during this trial. Null means no cap. */
    max_messages: {
      type: ParameterType.INT,
      default: null,
    },
    /** Optional maximum length, in characters, of a single message. Null means no limit. */
    max_length: {
      type: ParameterType.INT,
      default: null,
    },
    /**
     * If true, the matcher cannot commit a selection until the partner (the director) has sent at least
     * one chat message this round — faithful to Hawkins, Frank & Goodman (2020) Exp. 2, whose client
     * gated the matcher's click behind `messageSent`, so a referring expression exists on every trial
     * (and the matcher can't blind-guess to rush through). While gated, matcher grid clicks are ignored
     * (logged as `gated_click` in `interaction_history`) and a brief hint is shown. No effect on the
     * director, and inert when `chat_enabled` is false (gating with no channel would deadlock, so it is
     * skipped with a warning). Applies to both the `click` and `assign_slots` response modes. Which
     * round a message belongs to comes from the `round` stamped on it by its sender, so this stays
     * exact under `chat_persists`: an earlier round's message never pre-opens the gate, and this
     * round's message still counts when the director sends it before this trial is constructed. Note
     * that any `selection_timeout` keeps running while gated, so a silent director can burn the
     * matcher's response clock; prefer `round_timeout` with this flag.
     */
    require_message_before_response: {
      type: ParameterType.BOOL,
      default: false,
    },
    /** Placeholder text shown in the empty message input. */
    placeholder: {
      type: ParameterType.STRING,
      default: "Type a message…",
    },
    /**
     * Carry the chat transcript across rounds (one shared log, kept in the session's shared data)
     * instead of starting each round's panel empty (a log in the round's own trial data). Every
     * reference-game trial with `chat_persists` shares the one log.
     */
    chat_persists: {
      type: ParameterType.BOOL,
      default: false,
    },
    /** Where the chat panel sits relative to the grid: `"below"` or `"beside"`. */
    chat_position: {
      type: ParameterType.STRING,
      default: "below",
    },
    // ── Typing indicator ──────────────────────────────────────────────────────────────────────────
    /**
     * Show a "partner is typing…" hint driven by a timestamp each client maintains in its own
     * data for the trial. Off by default. This is only a chat-activity hint — it never gates trial progress, and
     * a missing/stale timestamp only hides the hint. Cross-client clock skew can stretch or shrink
     * how long the hint shows, which is harmless for a hint.
     */
    typing_indicator: {
      type: ParameterType.BOOL,
      default: false,
    },
    /** Hide the hint this long after the partner's last keystroke, in ms. */
    typing_ttl: {
      type: ParameterType.INT,
      default: 2500,
    },
    /** Write at most one typing timestamp per this many ms of continuous typing. */
    typing_throttle: {
      type: ParameterType.INT,
      default: 800,
    },
    /**
     * Hint text. Null derives it from the partner's role label
     * (`"<Matcher|Director> is typing…"`, honouring `role_labels`); a string is used verbatim.
     */
    typing_label: {
      type: ParameterType.STRING,
      default: null,
    },
    // ── Response & interaction ──────────────────────────────────────────────────────────────────
    /** `"click"` or `"assign_slots"`; null derives it from k (click when k = 1, slots when k > 1). */
    response_mode: {
      type: ParameterType.STRING,
      default: null,
    },
    /**
     * Submit as soon as the assignment is complete, without a Submit button. Null derives the
     * classic defaults: true when k = 1 (a click IS the answer), false when k > 1.
     */
    auto_submit: {
      type: ParameterType.BOOL,
      default: null,
    },
    /** Label of the Submit button (shown whenever auto_submit is off). */
    submit_label: {
      type: ParameterType.STRING,
      default: "Submit",
    },
    /** May the matcher revise an assignment before submitting? */
    allow_change: {
      type: ParameterType.BOOL,
      default: true,
    },
    /**
     * Matcher response limit in ms. On expiry the matcher's CURRENT (possibly partial) assignment
     * is submitted and scored, so both clients still reach feedback and end together, with
     * `multiplayer_outcome: "timeout"`.
     */
    selection_timeout: {
      type: ParameterType.INT,
      default: null,
    },
    // ── Feedback ────────────────────────────────────────────────────────────────────────────────
    /** Show feedback after the matcher submits. When false the trial ends immediately on submission. */
    feedback: {
      type: ParameterType.BOOL,
      default: true,
    },
    /**
     * Which feedback elements to show: `{ reveal_target, show_score, show_partner_choice }`.
     *
     * May instead be keyed BY ROLE — `{ director: {...}, matcher: {...} }` — when the two players
     * should see different things. That is what the original tangrams experiment does: the director
     * sees only what the matcher clicked, the matcher sees only the true target. Any key omitted
     * from a role's object falls back to the default for that key, and a flat object (no `director`
     * / `matcher` key) applies to both roles exactly as before.
     */
    feedback_content: {
      type: ParameterType.OBJECT,
      default: { reveal_target: true, show_score: true, show_partner_choice: true },
    },
    /** Who sees feedback: `"director"`, `"matcher"`, or `"both"`. */
    feedback_to: {
      type: ParameterType.STRING,
      default: "both",
    },
    /** How long feedback stays up before the trial ends, in ms. Null shows a Continue button instead. */
    feedback_duration: {
      type: ParameterType.INT,
      default: 3000,
    },
    /**
     * Show the cumulative score across rounds: this round's `n_correct` plus the `n_correct` of
     * this participant's earlier reference-game trials in the jsPsych data.
     */
    show_running_score: {
      type: ParameterType.BOOL,
      default: false,
    },
    // ── Text, data & robustness ─────────────────────────────────────────────────────────────────
    /**
     * Instructions rendered above the board: an HTML string, or an object with one per role, e.g.
     * `{ director: "…", matcher: "…" }`.
     */
    prompt: {
      type: ParameterType.COMPLEX,
      default: "",
    },
    /**
     * Round index (**required**). It seeds the round's layouts, is recorded in the data, and is
     * stamped on chat messages so `chat_persists` can tell rounds apart; use a UNIQUE value per
     * round, usually `round: jsPsych.timelineVariable("round")`. Each round's shared data is kept
     * apart by the trial's own scope, so don't give several rounds the same `multiplayer_scope`:
     * the trial fails loudly if its scope already holds a submitted assignment.
     */
    round: {
      type: ParameterType.INT,
      default: undefined,
    },
    /**
     * The partner's participantId. Null auto-detects the single other participant: the other
     * member of a sealed group, or else the other connected participant.
     */
    partner_id: {
      type: ParameterType.STRING,
      default: null,
    },
    /** Save `my_order` / `partner_order` (the scrambled layouts) in the trial data. */
    save_orders: {
      type: ParameterType.BOOL,
      default: true,
    },
    /** Save the chat transcript in the trial data. */
    save_transcript: {
      type: ParameterType.BOOL,
      default: true,
    },
    /**
     * Include a copy of every participant's shared data for this trial in the trial data. Off by
     * default to avoid bloat.
     */
    save_group: {
      type: ParameterType.BOOL,
      default: false,
    },
    /**
     * Record the ordered log of the matcher's PRE-SUBMIT actions (every assign / reassign / clear, plus
     * any `gated_click` when `require_message_before_response` blocks a too-early click, with timestamps
     * relative to trial start) as `interaction_history`. The log stays LOCAL until submit — only the
     * final assignment is ever written. Off by default to avoid bloat.
     */
    save_interaction_history: {
      type: ParameterType.BOOL,
      default: false,
    },
    /**
     * Whole-round time limit, in ms: if the trial has not reached feedback after this many ms it
     * ends with `multiplayer_outcome: "timeout"` (and no assignment). This bounds a round whose partner stays
     * connected but never responds; a partner who leaves the study ends the round through
     * `end_on_participant_left` instead. Null waits forever (the plugin warns when neither this nor
     * `selection_timeout` is set).
     */
    round_timeout: {
      type: ParameterType.INT,
      default: null,
    },
    /**
     * End the round, before feedback, when the partner leaves the study (their presence becomes
     * `left`). The trial then ends with `multiplayer_outcome: "participant_left"` and no
     * assignment.
     */
    end_on_participant_left: {
      type: ParameterType.BOOL,
      default: true,
    },
  },
  data: {
    /** Coordinated rounds only. An accepted result may coexist with coordination failure. */
    coordination_round_id: { type: ParameterType.STRING, default: undefined },
    coordination_result: { type: ParameterType.OBJECT, default: undefined },
    coordination_failure: { type: ParameterType.OBJECT, default: undefined },
    coordination_local_submission: { type: ParameterType.OBJECT, default: undefined },
    coordination_raw_plugin_result: { type: ParameterType.OBJECT, default: undefined },
    coordination_diagnostics: { type: ParameterType.OBJECT, default: undefined },
    /** This participant's role this round: `"director"` or `"matcher"`. */
    role: {
      type: ParameterType.STRING,
      default: undefined,
    },
    /** The round index this trial ran as. */
    round: {
      type: ParameterType.INT,
      default: undefined,
    },
    /** The ordered target object ids. */
    targets: {
      type: ParameterType.STRING,
      array: true,
      default: undefined,
    },
    /**
     * The matcher's submitted `slot -> objectId` map (1-based slots); for k = 1 just the one
     * clicked objectId as a bare string. Null if the trial ended without a submission. COMPLEX
     * because the value's shape depends on k (string when k = 1, object when k > 1).
     */
    assignment: {
      type: ParameterType.COMPLEX,
      default: undefined,
    },
    /** Number of correct slots per the configured scoring. Null without a submission. */
    n_correct: {
      type: ParameterType.INT,
      default: undefined,
    },
    /** Number of targets (k). */
    n_targets: {
      type: ParameterType.INT,
      default: undefined,
    },
    /** n_correct / n_targets. Null without a submission. */
    accuracy: {
      type: ParameterType.FLOAT,
      default: undefined,
    },
    /** True iff every slot was right. Null without a submission. */
    correct: {
      type: ParameterType.BOOL,
      default: undefined,
    },
    /** Matcher only: ms from trial start, or authority activation when coordinated. Null for director. */
    rt: {
      type: ParameterType.FLOAT,
      default: undefined,
    },
    /** The chat transcript as this client saw it at trial end — only when `save_transcript`. */
    chat_transcript: {
      type: ParameterType.OBJECT,
      array: true,
      default: undefined,
    },
    /** Total number of distinct messages in this trial's transcript at trial end. */
    message_count: {
      type: ParameterType.INT,
      default: undefined,
    },
    /** How many of those messages this participant sent. */
    messages_sent: {
      type: ParameterType.INT,
      default: undefined,
    },
    /** This client's scrambled display order (object ids) — only when `save_orders`. */
    my_order: {
      type: ParameterType.STRING,
      array: true,
      default: undefined,
    },
    /** The partner's display order (computable locally, both seeds are known) — only when `save_orders`. */
    partner_order: {
      type: ParameterType.STRING,
      array: true,
      default: undefined,
    },
    /**
     * How the round ended: `"completed"` (the matcher submitted), `"timeout"` (`selection_timeout`
     * submitted a partial assignment, or `round_timeout` ended the round with none),
     * `"participant_left"` (the partner left the study), `"connection_lost"` (this participant's
     * connection was lost for good), or `"cancelled"` (the experiment disconnected mid-round).
     */
    multiplayer_outcome: {
      type: ParameterType.STRING,
      default: undefined,
    },
    /** The participant whose departure ended the round, or null. */
    left_participant: {
      type: ParameterType.STRING,
      default: undefined,
    },
    /**
     * Ordered log of the matcher's pre-submit actions (`{ t, action, slot, object_id }`) — only
     * when `save_interaction_history` is true and this client is the matcher; undefined otherwise.
     */
    interaction_history: {
      type: ParameterType.OBJECT,
      array: true,
      default: undefined,
    },
    /** Every participant's shared data for this trial, at trial end — only when `save_group`. */
    group: {
      type: ParameterType.OBJECT,
      default: undefined,
    },
  },
  // prettier-ignore
  citations: '__CITATIONS__',
};

type Info = typeof info;
type Role = "director" | "matcher";

/** Fields of each participant's data for the round, in the trial's own scope. */
const SUBMISSION_KEY = "submission";
const TYPING_KEY = "typing_at";
const ROUND_CHAT_KEY = "chat";
/** The session-scope field of the chat log every round shares under `chat_persists`. */
const PERSISTENT_CHAT_KEY = "reference_game_chat";

/** Class-name prefix, matching this repo's `jspsych-multiplayer-<plugin>-*` convention. */
const P = "jspsych-multiplayer-reference-game";

/**
 * **multiplayer-reference-game**
 *
 * A repeated referential communication game ("tangrams"; Hawkins, Frank & Goodman 2020, Cognitive
 * Science 44, e12845) for two players in fixed roles. Both see the same object set, each in an
 * independently scrambled layout; only the director sees which objects are targets (and, for more
 * than one, in what order). The players talk over an integrated free-text chat, the matcher assigns
 * objects to the director's ordered target slots (a single click when there is one target), and
 * both then see feedback with the true answer revealed.
 *
 * The published "sequential" (1 target, click) and "unconstrained" (all N targets, full-board
 * match) conditions are the same task with two parameters turned differently — `stimuli` length and
 * `targets` length — so this one configurable plugin covers both, plus everything in between.
 *
 * Like `plugin-multiplayer-chat`, the trial stays open and re-renders on every group-session
 * update: it subscribes to the shared session, merges the chat transcript, and watches for the
 * matcher's submitted assignment — the shared trigger on which both clients score, show feedback,
 * and end. Each round's data lives in its trial's own part of the shared data. Requires a connected multiplayer adapter — call `await jsPsych.multiplayer.connect(adapter)`
 * before `jsPsych.run()`.
 *
 * @author Mandy Liao
 * @see {@link https://github.com/jspsych/jspsych-multiplayer/tree/main/packages/plugin-multiplayer-reference-game multiplayer-reference-game plugin documentation}
 */
class MultiplayerReferenceGamePlugin implements JsPsychPlugin<Info> {
  static info = info;

  constructor(private jsPsych: JsPsych) {}

  // Deliberately synchronous (returns undefined, NOT a Promise): jsPsych races a returned promise
  // against `finishTrial()`, so an async `trial` that resolves after setup would end the trial
  // immediately. A sync `trial` makes jsPsych fire `on_load` itself and wait for `finishTrial()`.
  trial(display_element: HTMLElement, trial: TrialType<Info>) {
    const api = getMultiplayer(this.jsPsych, "multiplayer-reference-game");
    const me = api.participantId;
    if (me == null) {
      throw new Error(
        "multiplayer-reference-game: no participantId — the multiplayer adapter must be connected " +
          "(await jsPsych.multiplayer.connect(adapter)) before this trial runs.",
      );
    }
    // Captured so nested `function` declarations (no lexical `this`) can use them too.
    const pluginAPI = this.jsPsych.pluginAPI;
    const jsPsychData = this.jsPsych.data;

    // --- Resolve & validate configuration -------------------------------------------------------
    const stimuli = (trial.stimuli ?? []) as unknown as StimulusSpec[];
    const targets = [...((trial.targets ?? []) as unknown as string[])];
    const ids = stimuli.map((s) => s?.id);
    const role = trial.role as Role;
    const round = trial.round as unknown as number;
    const k = targets.length;
    const coordinated = typeof trial.round_coordinator === "function";
    if (coordinated && (trial.partner_id == null || !Number.isSafeInteger(round) || round < 0)) {
      throw new Error(
        "multiplayer-reference-game: coordinated rounds require explicit partner_id and a nonnegative integer round.",
      );
    }

    if (
      !Array.isArray(stimuli) ||
      stimuli.length === 0 ||
      ids.some((id) => typeof id !== "string")
    ) {
      throw new Error(
        "multiplayer-reference-game: `stimuli` is required and every entry needs a string `id`.",
      );
    }
    if (k === 0) {
      throw new Error("multiplayer-reference-game: `targets` is required and must not be empty.");
    }
    const idSet = new Set(ids);
    if (idSet.size !== ids.length) {
      throw new Error("multiplayer-reference-game: `stimuli` ids must be unique.");
    }
    for (const t of targets) {
      if (!idSet.has(t)) {
        throw new Error(
          `multiplayer-reference-game: target "${t}" does not match any stimulus id.`,
        );
      }
    }
    if (new Set(targets).size !== targets.length) {
      throw new Error("multiplayer-reference-game: `targets` must not contain duplicates.");
    }
    if (role !== "director" && role !== "matcher") {
      throw new Error(
        `multiplayer-reference-game: \`role\` must be "director" or "matcher" (got ${JSON.stringify(
          trial.role,
        )}). Typically: role: () => jsPsychMultiplayerRole.getMyRole().`,
      );
    }
    if (typeof round !== "number" || !Number.isFinite(round)) {
      throw new Error(
        "multiplayer-reference-game: `round` is required and must be a number. Use a UNIQUE index " +
          "per round, e.g. round: jsPsych.timelineVariable('round').",
      );
    }
    // Fail loud when this trial's scope already holds our submission: rounds that share a
    // `multiplayer_scope` would replay that stale submission (jumping straight to feedback) instead
    // of running the round. Only a submitter (matcher) ever writes an assignment, so this catches
    // the bug on the client that owns it.
    if (readSubmission(api.getAll(), me)) {
      throw new Error(
        `multiplayer-reference-game: round ${round}'s shared data already holds this ` +
          "participant's submitted assignment — give each round its own `multiplayer_scope` " +
          "(or leave it unset).",
      );
    }

    const scrambleMode = (trial.scramble_mode ?? "independent") as ScrambleMode;
    // `disjoint` is a derangement between the two layouts: NO object may share a slot. With a single
    // stimulus that is impossible, and silently yielding identical layouts would violate exactly the
    // property the mode promises — so reject it loudly instead of degrading.
    if (scrambleMode === "disjoint" && stimuli.length < 2) {
      throw new Error(
        'multiplayer-reference-game: `scramble_mode: "disjoint"` requires at least 2 stimuli ' +
          "(a single object cannot occupy different slots for the two players).",
      );
    }
    const ordered = (trial.ordered as boolean | null) ?? k > 1;
    const preset = (trial.scoring ?? "per_slot") as string;
    if (preset !== "per_slot" && preset !== "all_or_nothing") {
      throw new Error(
        'multiplayer-reference-game: `scoring` must be "per_slot" or "all_or_nothing" ' +
          `(got ${JSON.stringify(trial.scoring)}). Pass a custom function as \`score_function\`.`,
      );
    }
    const scoring = (trial.score_function ?? preset) as ScoringSpec;
    const responseMode =
      (trial.response_mode as string | null) ?? (k === 1 ? "click" : "assign_slots");
    const autoSubmit = (trial.auto_submit as boolean | null) ?? k === 1;
    const roleLabels = {
      director: "Director",
      matcher: "Matcher",
      ...((trial.role_labels as Record<string, string>) ?? {}),
    };
    const revealToMe = trial.reveal_target_to === "both" || trial.reveal_target_to === role;
    const chatOn = Boolean(trial.chat_enabled);
    const canSend = chatOn && (trial.chat_role === "both" || trial.chat_role === role);
    const showFeedback =
      Boolean(trial.feedback) && (trial.feedback_to === "both" || trial.feedback_to === role);
    // `feedback_content` is either flat (applies to both roles) or keyed by role. Detected by the
    // presence of a `director`/`matcher` key rather than by a separate parameter, so the flat form
    // keeps working untouched.
    const rawFeedbackContent = (trial.feedback_content ?? {}) as Record<string, unknown>;
    const roleKeyed =
      typeof rawFeedbackContent.director === "object" ||
      typeof rawFeedbackContent.matcher === "object";
    const feedbackContent = {
      reveal_target: true,
      show_score: true,
      show_partner_choice: true,
      ...((roleKeyed
        ? (rawFeedbackContent[role] as Record<string, boolean>)
        : (rawFeedbackContent as Record<string, boolean>)) ?? {}),
    };
    // With `chat_persists` every round shares one log in the session scope; without it each round's
    // log is in the round's own trial scope, so the panel starts empty.
    const chatKey = trial.chat_persists ? PERSISTENT_CHAT_KEY : ROUND_CHAT_KEY;
    const chatScope = trial.chat_persists ? { scope: "session" as const } : {};
    const seedBase = (trial.seed as string | null) ?? null;
    const columns =
      trial.rows != null && trial.rows > 0
        ? Math.ceil(stimuli.length / trial.rows)
        : (trial.columns ?? 6);

    // Warn when the trial has NO bounded end path: without `round_timeout` (or `selection_timeout`), a
    // partner who stays connected but never responds leaves the trial (especially the director, which
    // cannot self-end) waiting forever. A partner who leaves ends it via end_on_participant_left.
    const hasRoundTimeout = typeof trial.round_timeout === "number" && trial.round_timeout > 0;
    const hasSelectionTimeout =
      typeof trial.selection_timeout === "number" && trial.selection_timeout > 0;
    if (!coordinated && !hasRoundTimeout && !hasSelectionTimeout) {
      console.warn(
        "multiplayer-reference-game: no `round_timeout` or `selection_timeout` set — if the partner " +
          "never responds this trial cannot end. Set `round_timeout` to bound the round.",
      );
    }
    if (trial.require_message_before_response && !chatOn) {
      console.warn(
        "multiplayer-reference-game: `require_message_before_response` needs a chat channel but " +
          "`chat_enabled` is false — ignoring it (gating with no way to message would deadlock the matcher).",
      );
    }

    // The partner: explicit `partner_id`, or auto-detected as THE single other participant. Never
    // guess among several — with a spectator present, picking the wrong one makes the director
    // watch the wrong participant (→ hang) or mislabel data. `let` because a legitimate partner may
    // not have propagated yet (0 candidates → null now, re-resolved in subscribe once they appear).
    const explicitPartner = trial.partner_id as string | null;
    let partner: string | null;
    if (explicitPartner != null) {
      partner = explicitPartner;
    } else {
      const others = remainingParticipants(api);
      if (others.length > 1) {
        throw new Error(
          "multiplayer-reference-game: cannot auto-detect the partner — " +
            `${others.length} other participants are present. Set \`partner_id\` explicitly ` +
            "(e.g. from plugin-multiplayer-role) so the trial does not guess.",
        );
      }
      partner = others.length === 1 ? others[0] : null;
    }

    // This client's display order is deterministic in (session, seed, round, participant ids), so it
    // is stable across re-renders and reloads — and the partner's order is computable locally the same
    // way (both ids are known), which is how `partner_order` lands in the data without an extra write.
    // Passing `partner` makes "independent" mode GUARANTEE the two layouts differ (N>1). Every
    // shuffle goes through the session's shared shuffle so the two clients cannot disagree (it
    // keeps working after the session closes, for `partner_order` at finish).
    const sessionShuffle: ShuffleFn = (key, list) => api.shuffle(key, list);
    const myOrder = displayOrder(
      ids,
      role,
      scrambleMode,
      round,
      me,
      seedBase,
      partner,
      sessionShuffle,
    );

    // --- Base styling (injected once) ------------------------------------------------------------
    // The plugin ships no separate CSS asset (matching this repo's other plugins' convention).
    const STYLE_ID = `${P}-styles`;
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = `
        .${P} { max-width: 60em; margin: 0 auto; }
        .${P}-main { display: flex; flex-direction: column; gap: 1em; }
        .${P}.is-beside .${P}-main { flex-direction: row; align-items: flex-start; justify-content: center; }
        .${P}.is-beside .${P}-chat { width: 18em; flex: none; }
        .${P}-role { font-weight: bold; margin: 0.5em 0; }
        .${P}-grid {
          display: grid;
          gap: 8px;
          justify-content: center;
          margin: 0 auto;
        }
        .${P}-cell {
          position: relative;
          border: 2px solid #ccc;
          border-radius: 6px;
          padding: 4px;
          cursor: pointer;
          background: #fff;
          box-sizing: border-box;
          user-select: none;
        }
        .${P}-cell-content { pointer-events: none; }
        .${P}-cell-content img, .${P}-cell-content svg { max-width: 100%; max-height: 100%; display: block; margin: 0 auto; }
        .${P}-cell-label { font-size: 0.75em; color: #555; text-align: center; pointer-events: none; }
        .${P}-cell.is-target { border-color: #e8a417; box-shadow: 0 0 0 2px rgba(232, 164, 23, 0.35); }
        .${P}-cell.is-assigned { border-color: #1971c2; box-shadow: 0 0 0 2px rgba(25, 113, 194, 0.3); }
        .${P}-cell.is-selected { border-color: #7048e8; }
        .${P}-cell.is-correct { border-color: #2b8a3e; box-shadow: 0 0 0 2px rgba(43, 138, 62, 0.35); }
        .${P}-cell.is-wrong { border-color: #c92a2a; box-shadow: 0 0 0 2px rgba(201, 42, 42, 0.35); }
        .${P}-badge {
          position: absolute;
          top: -8px;
          right: -8px;
          min-width: 18px;
          height: 18px;
          line-height: 18px;
          padding: 0 3px;
          border-radius: 9px;
          background: #1971c2;
          color: #fff;
          font-size: 12px;
          font-weight: bold;
          text-align: center;
          pointer-events: none;
        }
        .${P}-cell.is-target > .${P}-badge { background: #e8a417; }
        .${P}-mark {
          position: absolute;
          top: -8px;
          left: -8px;
          min-width: 18px;
          height: 18px;
          line-height: 18px;
          padding: 0 3px;
          border-radius: 9px;
          background: #1971c2;
          color: #fff;
          font-size: 12px;
          font-weight: bold;
          text-align: center;
          pointer-events: none;
        }
        .${P}-mark.is-correct { background: #2b8a3e; }
        .${P}-mark.is-wrong { background: #c92a2a; }
        .${P}-slots { display: flex; gap: 6px; justify-content: center; margin: 0.75em 0; flex-wrap: wrap; }
        .${P}-slot {
          min-width: 2.2em;
          padding: 4px 8px;
          border: 2px solid #ccc;
          border-radius: 6px;
          background: #fff;
          cursor: pointer;
          font: inherit;
        }
        .${P}-slot.is-active { border-color: #1971c2; box-shadow: 0 0 0 2px rgba(25, 113, 194, 0.3); }
        .${P}-slot.is-filled { background: #e7f0fa; }
        .${P}-controls { margin: 0.5em 0; }
        .${P}-submit, .${P}-continue { padding: 6px 18px; font: inherit; cursor: pointer; }
        .${P}-submit:disabled { cursor: default; opacity: 0.6; }
        .${P}-status { color: #555; min-height: 1.2em; margin: 0.4em 0; }
        .${P}-feedback { font-weight: bold; min-height: 1.2em; margin: 0.4em 0; }
        .${P}-feedback.is-correct { color: #2b8a3e; }
        .${P}-feedback.is-wrong { color: #c92a2a; }
        .${P}-chat-log {
          max-height: 14em;
          min-height: 6em;
          margin: 0 auto 0.5em;
          padding: 0.5em 0.75em;
          overflow-y: auto;
          text-align: left;
          border: 1px solid #ccc;
          border-radius: 4px;
        }
        .${P}-chat-message { display: block; margin-bottom: 0.4em; }
        .${P}-chat-sender { font-weight: bold; margin-right: 0.4em; }
        .${P}-chat-sender::after { content: ":"; }
        .${P}-chat-message.is-self .${P}-chat-sender { color: #2a6; }
        .${P}-chat-form { display: flex; gap: 0.5em; }
        .${P}-chat-input { flex: 1; font: inherit; }
        .${P}-gate-hint { color: #a60; font-size: 0.9em; margin-bottom: 0.4em; font-style: italic; }
      `;
      document.head.appendChild(style);
    }

    // --- Render the shell ------------------------------------------------------------------------
    const promptParam = trial.prompt as unknown as string | Partial<Record<Role, string>> | null;
    const promptHtml =
      promptParam !== null && typeof promptParam === "object"
        ? String(promptParam[role] ?? "")
        : String(promptParam ?? "");

    display_element.innerHTML = `
      <div class="${P}${trial.chat_position === "beside" ? " is-beside" : ""}">
        ${promptHtml ? `<div class="${P}-prompt">${promptHtml}</div>` : ""}
        <div class="${P}-role"></div>
        <div class="${P}-main">
          <div class="${P}-board">
            <div class="${P}-grid"></div>
            <div class="${P}-slots" hidden></div>
            <div class="${P}-controls" hidden>
              <button type="button" class="${P}-submit" disabled></button>
            </div>
            <div class="${P}-status" aria-live="polite"></div>
            <div class="${P}-feedback" aria-live="polite"></div>
          </div>
          ${
            chatOn
              ? `<div class="${P}-chat">
                   <div class="${P}-chat-log" aria-live="polite"></div>
                   <form class="${P}-chat-form">
                     <input type="text" class="${P}-chat-input"
                            placeholder="${escapeAttr(trial.placeholder)}" autocomplete="off" />
                     <button type="submit" class="${P}-chat-send">Send</button>
                   </form>
                 </div>`
              : ""
          }
        </div>
      </div>`;

    const roleLine = display_element.querySelector(`.${P}-role`) as HTMLElement;
    const grid = display_element.querySelector(`.${P}-grid`) as HTMLElement;
    const slotsRow = display_element.querySelector(`.${P}-slots`) as HTMLElement;
    const controls = display_element.querySelector(`.${P}-controls`) as HTMLElement;
    const submitButton = display_element.querySelector(`.${P}-submit`) as HTMLButtonElement;
    const status = display_element.querySelector(`.${P}-status`) as HTMLElement;
    const feedbackEl = display_element.querySelector(`.${P}-feedback`) as HTMLElement;
    const chatLog = display_element.querySelector(`.${P}-chat-log`) as HTMLElement | null;
    const chatForm = display_element.querySelector(`.${P}-chat-form`) as HTMLFormElement | null;
    const chatInput = display_element.querySelector(`.${P}-chat-input`) as HTMLInputElement | null;

    roleLine.textContent = `You are the ${roleLabels[role]}.`; // textContent — labels are data
    submitButton.textContent = trial.submit_label;
    grid.style.gridTemplateColumns = `repeat(${columns}, ${
      trial.cell_size != null ? `${trial.cell_size}px` : "minmax(3em, 6em)"
    })`;

    // Grid cells, in THIS participant's scrambled order.
    const cellById = new Map<string, HTMLElement>();
    for (const id of myOrder) {
      const stim = stimuli.find((s) => s.id === id)!;
      const cell = document.createElement("div");
      cell.className = `${P}-cell`;
      cell.dataset.objectId = id;
      cell.setAttribute("role", "button");
      cell.tabIndex = 0;

      const content = document.createElement("div");
      content.className = `${P}-cell-content`;
      if (typeof stim.src === "string" && stim.src !== "") {
        const img = document.createElement("img");
        img.src = stim.src;
        img.alt = stim.label ?? stim.id;
        content.appendChild(img);
      } else if (typeof stim.html === "string" && stim.html !== "") {
        content.innerHTML = stim.html; // experimenter-authored stimulus markup — HTML is allowed
      } else {
        content.textContent = stim.label ?? stim.id;
      }
      cell.appendChild(content);

      // Top-right badge: target order (director hint, and revealed to both at feedback).
      const badge = document.createElement("span");
      badge.className = `${P}-badge`;
      badge.hidden = true;
      cell.appendChild(badge);

      // Top-left mark: the matcher's assigned slot. A SEPARATE element from the badge so, at feedback,
      // the correct target order and the matcher's choice can both show without overwriting each other.
      const mark = document.createElement("span");
      mark.className = `${P}-mark`;
      mark.hidden = true;
      cell.appendChild(mark);

      if (trial.show_labels) {
        const caption = document.createElement("div");
        caption.className = `${P}-cell-label`;
        caption.textContent = stim.label ?? stim.id; // textContent — labels may carry participant data
        cell.appendChild(caption);
      }

      grid.appendChild(cell);
      cellById.set(id, cell);
    }

    const badgeOf = (cell: HTMLElement) => cell.querySelector(`.${P}-badge`) as HTMLElement;
    const markOf = (cell: HTMLElement) => cell.querySelector(`.${P}-mark`) as HTMLElement;

    // Director view: highlight targets, with slot-number badges when there is an order to describe.
    if (revealToMe) {
      targets.forEach((id, i) => {
        const cell = cellById.get(id)!;
        cell.classList.add("is-target");
        if (k > 1) {
          const badge = badgeOf(cell);
          badge.textContent = String(i + 1);
          badge.hidden = false;
        }
      });
    }

    // Matcher UI: k numbered answer slots when k > 1; plain click when k = 1.
    const isMatcher = role === "matcher";
    if (isMatcher && responseMode === "assign_slots") {
      slotsRow.hidden = false;
      for (let s = 1; s <= k; s++) {
        const slot = document.createElement("button");
        slot.type = "button";
        slot.className = `${P}-slot`;
        slot.dataset.slot = String(s);
        slot.textContent = String(s);
        slotsRow.appendChild(slot);
      }
    }
    if (isMatcher && !autoSubmit) controls.hidden = false;

    status.textContent =
      role === "director"
        ? "Describe the highlighted object" +
          (k > 1 ? "s, in badge order, " : " ") +
          "to your partner."
        : k > 1
          ? "Click a numbered slot, then the object your partner describes for it. Fill every slot, then submit."
          : "Click the object your partner describes.";

    // --- Trial state -----------------------------------------------------------------------------
    const start = performance.now();
    let ended = false;
    let feedbackShown = false;
    let submitted = false; // matcher only: our push happened
    let coordinator: RoundCoordinator<Submission> | null = null;
    let feedbackFinished = false;
    let acceptedResult: string | null = null;
    let localSubmission: Record<string, unknown> | null = null;
    const canInteract = () => !coordinated || coordinator?.state.phase === "active";
    // matcher only: has the partner (director) sent a message this round? Gates selections when
    // require_message_before_response is set; maintained by `updateGate`. Monotonic within a round
    // (messages only accrue), so once open it never re-closes.
    let partnerHasMessaged = false;
    let assignment: SlotAssignment = {};
    let activeSlot = 1;
    const history: InteractionEvent[] = [];
    let finalScore: ScoreResult | null = null;
    let finalAssignment: SlotAssignment | null = null;
    let finalRt: number | null = null;
    let finalOutcome: "completed" | "timeout" = "completed";
    // Ends the session-scope chat subscription `chat_persists` needs, which would otherwise outlive
    // the trial. The trial-scope subscription ends with the trial by itself.
    const controller = new AbortController();
    const diagnosticsEnabled = coordinated && trial.coordination_diagnostics === true;
    const diagnosticEvents: RoundDiagnosticEvent[] = [];
    let droppedDiagnosticEvents = 0;
    let feedbackScheduledAt: number | null = null,
      feedbackScheduledWall: number | null = null;
    let feedbackFiredAt: number | null = null;
    function diagnostic(event: string, detail: Record<string, unknown> = {}) {
      if (!diagnosticsEnabled || ended) return;
      if (diagnosticEvents.length === 128) {
        diagnosticEvents.shift();
        droppedDiagnosticEvents++;
      }
      diagnosticEvents.push({
        event,
        at: performance.now(),
        wallTime: Date.now(),
        detail: { visibility: document.visibilityState, ...detail },
      });
    }
    if (diagnosticsEnabled) {
      diagnostic("trial_constructed");
      const lifecycle = (event: Event) => diagnostic(event.type);
      for (const name of ["visibilitychange", "freeze", "resume"])
        document.addEventListener(name, lifecycle, { signal: controller.signal });
      for (const name of ["pagehide", "pageshow"])
        window.addEventListener(name, lifecycle, { signal: controller.signal });
    }
    const chatGroup = (): GroupSessionData => api.getAll(chatScope);
    // `number`, not ReturnType<typeof setTimeout>: pluginAPI.setTimeout returns a numeric handle.
    let feedbackTimer: number | null = null;
    let selectionTimer: number | null = null;
    let roundTimer: number | null = null;

    const typingOn = Boolean(trial.typing_indicator) && chatOn;
    const typingTtl =
      typeof trial.typing_ttl === "number" && trial.typing_ttl > 0 ? trial.typing_ttl : 2500;
    const typingThrottle =
      typeof trial.typing_throttle === "number" && trial.typing_throttle >= 0
        ? trial.typing_throttle
        : 800;

    // THIS client's own chat messages under `chatKey` (which hold earlier rounds' messages when
    // `chat_persists` is on). Our own writes show up in reads at once, so this always holds every
    // message sent so far.
    const readOwnMessages = (): ChatMessage[] =>
      mergeMessages({ [me]: api.get(me, chatScope) ?? {} }, chatKey).filter(
        (m) => m.senderId === me,
      );
    // This participant's own outgoing chat sequence counter, seeded past the HIGHEST seq already in
    // our slot (e.g. after a reload) so ids stay unique (max-based, not length-based — see the chat
    // plugin).
    let nextSeq = readOwnMessages().reduce((max, m) => Math.max(max, m.seq), -1) + 1;

    // --- Chat ------------------------------------------------------------------------------------
    const senderLabel = (senderId: string): string => {
      if (senderId === me) return "You";
      // Uses the once-resolved `partner` (updated in subscribe if it was null) rather than
      // re-resolving per message on every chat re-render.
      if (partner != null && senderId === partner) {
        return roleLabels[role === "director" ? "matcher" : "director"];
      }
      return senderId;
    };

    // Open the `require_message_before_response` gate once the PARTNER has messaged THIS round.
    //
    // Deliberately independent of `renderChat`: the gate decides whether a click is honoured, so it
    // must not depend on the chat panel's DOM existing. Both conditions are exact rather than
    // inferred from what was in the log at trial start — the two clients enter a round at different
    // moments, so a snapshot cannot tell an earlier round's message apart from this round's message
    // that merely arrived before this trial was constructed (which would gate the matcher until the
    // director spoke a second time).
    //  - round: the sender stamps `round` on each message. Messages from a build that predates the
    //    stamp are accepted only when `chat_persists` is off, where the round-scoped `chatKey` already
    //    proves they belong to this round.
    //  - sender: only the partner's message counts, so the matcher's own never opens their gate. If
    //    the partner is unresolved (auto-detect with several candidates) fall back to any other
    //    sender — a gate that can never open is the worse failure.
    function updateGate() {
      if (partnerHasMessaged || !trial.require_message_before_response || !chatOn) return;
      const opens = mergeMessages(chatGroup(), chatKey).some(
        (m) =>
          (partner != null ? m.senderId === partner : m.senderId !== me) &&
          (m.round === round || (!trial.chat_persists && m.round == null)),
      );
      if (!opens) return;
      partnerHasMessaged = true;
      setGateHint(false);
    }

    // Rebuild the transcript from scratch on each update. Idempotent (keyed by message id via
    // mergeMessages), so a notification that re-delivers seen messages changes nothing.
    function renderChat() {
      if (!chatLog) return;
      const transcript = mergeMessages(chatGroup(), chatKey);
      const pinnedToBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 4;

      chatLog.replaceChildren(
        ...transcript.map((m) => {
          const row = document.createElement("div");
          row.className = `${P}-chat-message`;
          if (m.senderId === me) row.classList.add("is-self");

          const who = document.createElement("span");
          who.className = `${P}-chat-sender`;
          who.textContent = senderLabel(m.senderId); // textContent — never innerHTML

          const body = document.createElement("span");
          body.className = `${P}-chat-text`;
          body.textContent = m.text; // textContent — untrusted input, must not be parsed as HTML

          row.append(who, body);
          return row;
        }),
      );

      if (pinnedToBottom) chatLog.scrollTop = chatLog.scrollHeight;
    }

    // Our own writes show up in the snapshot at once, so the cap holds from the moment a message is
    // sent.
    const atMessageCap = () =>
      typeof trial.max_messages === "number" &&
      trial.max_messages > 0 &&
      readOwnMessages().length >= trial.max_messages;

    const updateChatAvailability = () => {
      if (!chatInput || !chatForm) return;
      const send = chatForm.querySelector(`.${P}-chat-send`) as HTMLButtonElement;
      const blocked = !canSend || feedbackShown || !canInteract() || atMessageCap();
      chatInput.disabled = blocked;
      send.disabled = blocked;
      if (!canSend) chatInput.placeholder = "You can only read messages.";
      else if (atMessageCap()) chatInput.placeholder = "Message limit reached.";
    };

    // A Director's tangram does nothing when activated unless `director_can_select` is on.
    const directorCellsInert = !isMatcher && !trial.director_can_select;
    // Option types characters on a Mac, where Alt+key is not a shortcut.
    const platform: string =
      (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ??
      navigator.platform ??
      "";
    const optionTypes = /^(mac|iphone|ipad)/i.test(platform);
    // A modal open anywhere, even when focus has fallen back to the body behind it.
    const modalOpen = () =>
      Array.from(document.querySelectorAll<HTMLElement>('dialog[open], [aria-modal="true"]')).some(
        (el) => el.checkVisibility?.() ?? !el.closest("[hidden]"),
      );

    // Focusing during keydown, without preventDefault, lets the browser deliver the same keystroke
    // to the chat input, so the first character is neither lost nor doubled. It listens in the
    // bubble phase so a handler that claimed the key (and prevented it) has already run.
    const onTypeToFocus = (e: KeyboardEvent) => {
      // end() removes this; an aborted experiment clears the display without calling end().
      if (ended || !chatInput?.isConnected) {
        document.removeEventListener("keydown", onTypeToFocus);
        return;
      }
      if (chatInput.disabled) return;
      if (!e.isTrusted || e.isComposing || e.defaultPrevented) return;
      // One character, counted in code points so an emoji (a surrogate pair) counts.
      if ([...e.key].length !== 1) return;
      // AltGr reports Ctrl+Alt on Windows but types a character.
      const altGraph = e.getModifierState?.("AltGraph") ?? false;
      const option = optionTypes && e.altKey && !e.ctrlKey;
      if (e.metaKey || (!altGraph && !option && (e.ctrlKey || e.altKey))) return;
      const active = document.activeElement as HTMLElement | null;
      // Space presses a focused control, so it only redirects from the page itself or from a
      // tangram that would do nothing with it.
      if (
        e.key === " " &&
        !(
          active == null ||
          active === document.body ||
          active === document.documentElement ||
          (directorCellsInert && active.closest(`.${P}-cell`))
        )
      ) {
        return;
      }
      if (
        active?.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), ' +
            'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]',
        ) ||
        modalOpen()
      ) {
        return;
      }
      chatInput.focus({ preventScroll: true });
    };

    const onChatSubmit = (e: Event) => {
      e.preventDefault();
      if (ended || !canInteract() || !canSend || !chatInput || atMessageCap()) return;
      let text = chatInput.value.trim();
      if (text === "") return;
      if (typeof trial.max_length === "number" && trial.max_length > 0) {
        text = text.slice(0, trial.max_length);
      }
      chatInput.value = "";

      // Stamped with `round` so the partner can tell this round's messages from earlier ones once
      // `chat_persists` merges every round into a single log (see `updateGate`).
      const messages = appendOwnMessage(readOwnMessages(), text, me, nextSeq++, Date.now(), round);

      // `update` merges ONLY the chat key into our data, so everything else (this round's
      // submission, typing mark) survives. It notifies subscribers synchronously, which renders the
      // new message. The core retries a failed write itself, and a write only rejects once the
      // session has closed, which ends the trial. Each message takes a fresh seq: a reused one would
      // forge a duplicate id that mergeMessages' dedup silently drops.
      api.update({ [chatKey]: messages }, chatScope).catch(() => {});
      if (typingOn) markTyping(null);
      updateChatAvailability();
    };

    // --- Typing indicator ----------------------------------------------------------------------
    // A "partner is typing…" hint with no effect on trial flow. Each client keeps a timestamp (or
    // null) under `typing_at` in its OWN data for the round; the partner's is read, never written.
    // `update` merges only that key, so a timestamp can't overwrite chat or round data, and the
    // session combines timestamps written while an earlier write is in flight. Failures are
    // ignored: a lost timestamp only hides a hint.
    let typingTimer: number | null = null;
    let lastTypingPing = 0;
    const markTyping = (ts: number | null): void => {
      if (!typingOn) return;
      api.update({ [TYPING_KEY]: ts }).catch(() => {});
    };
    const typingLabel = (): string => {
      const custom = trial.typing_label as string | null;
      if (typeof custom === "string" && custom !== "") return custom;
      const partnerRole = role === "director" ? "matcher" : "director";
      return `${roleLabels[partnerRole] ?? "Partner"} is typing…`;
    };
    function setTypingHint(show: boolean) {
      if (!typingOn) return;
      let hint = display_element.querySelector(`.${P}-typing-hint`) as HTMLElement | null;
      if (show) {
        if (!hint) {
          hint = document.createElement("div");
          hint.className = `${P}-typing-hint`;
          hint.setAttribute("role", "status");
          hint.setAttribute("aria-live", "polite");
          // Above the input, below the log: where study bolt-ons rendered the same hint.
          (chatForm ?? status).before(hint);
        }
        hint.textContent = typingLabel();
        hint.hidden = false;
      } else if (hint) {
        hint.hidden = true;
      }
    }
    function updateTypingHint(group: GroupSessionData, presence: PresenceData) {
      if (!typingOn || ended) return;
      const at = partner != null ? group[partner]?.[TYPING_KEY] : null;
      // A partner who is away or has left isn't typing, whatever their last timestamp says
      const fresh =
        partner != null &&
        presence[partner] === "connected" &&
        typeof at === "number" &&
        Date.now() - at < typingTtl;
      setTypingHint(fresh);
      // Subscribers are only called on changes, so a partner who stops typing sends nothing
      // further. Re-check when the TTL lapses instead of leaving a stale hint up.
      if (typingTimer != null) clearTimeout(typingTimer);
      typingTimer = fresh
        ? pluginAPI.setTimeout(() => updateTypingHint(api.getAll(), api.presence()), typingTtl)
        : null;
    }
    const onTypingInput = () => {
      if (!canInteract()) return;
      if (!typingOn || ended || !chatInput) return;
      if (chatInput.value === "") {
        // Emptied (sending clears the field too, and onChatSubmit withdraws explicitly): withdraw
        // the hint immediately rather than letting it linger for a TTL.
        lastTypingPing = 0;
        markTyping(null);
        return;
      }
      const nowMs = Date.now();
      if (nowMs - lastTypingPing < typingThrottle) return;
      lastTypingPing = nowMs;
      markTyping(nowMs);
    };

    // Show/clear the "wait for your partner's message" hint shown when a click is gated by
    // require_message_before_response. A dedicated element, so it never collides with chat send errors.
    // A function declaration (not a const arrow) so renderChat, which is hoisted, can call it safely.
    // role="status" + aria-live so a screen-reader user hears why their click was ignored.
    function setGateHint(show: boolean) {
      let hint = display_element.querySelector(`.${P}-gate-hint`) as HTMLElement | null;
      if (show) {
        if (!hint) {
          hint = document.createElement("div");
          hint.className = `${P}-gate-hint`;
          hint.setAttribute("role", "status");
          hint.setAttribute("aria-live", "polite");
          grid.before(hint);
        }
        hint.textContent = "Wait for your partner's description before choosing.";
      } else {
        hint?.remove();
      }
    }

    // --- Matcher interaction ---------------------------------------------------------------------
    const updateMatcherUi = () => {
      for (const [id, cell] of cellById) {
        const slot = Object.entries(assignment).find(([, oid]) => oid === id)?.[0];
        cell.classList.toggle("is-assigned", slot != null);
        // The matcher's live slot number goes on the top-left MARK, keeping the top-right badge free
        // for the (later revealed) target order — so the two never overwrite each other.
        const mark = markOf(cell);
        if (slot != null && k > 1) {
          mark.textContent = slot;
          mark.hidden = false;
        } else {
          mark.hidden = true;
        }
      }
      slotsRow.querySelectorAll(`.${P}-slot`).forEach((el) => {
        const button = el as HTMLButtonElement;
        const s = Number(button.dataset.slot);
        button.classList.toggle("is-active", s === activeSlot);
        button.classList.toggle("is-filled", typeof assignment[s] === "string");
      });
      submitButton.disabled = !canInteract() || !isComplete(assignment, k);
    };

    const now = () => Math.round(performance.now() - start);

    const applyChange = (slot: number, objectId: string | null) => {
      const { next, events } = assignObject(assignment, slot, objectId, now());
      assignment = next;
      history.push(...events);
    };

    const submit = (reason: "submit" | "timeout") => {
      if (submitted || ended || !isMatcher || !canInteract()) return;
      submitted = true;
      const rt = now();
      const score = scoreAssignment(assignment, targets, { ordered, scoring });
      // Only the FINAL assignment is written — the pre-submit action log stays local (it lands in the
      // trial data via save_interaction_history, never on the network). Both clients score the
      // submission themselves; n_correct rides along for anyone reading the shared data.
      const payload: Record<string, unknown> = {
        assignment,
        rt,
        n_correct: score.nCorrect,
        n_targets: k,
        ...(reason === "timeout" ? { timed_out: true } : {}),
      };
      if (coordinator) {
        localSubmission = JSON.parse(JSON.stringify(payload));
        if (!coordinator.submit(payload as unknown as Submission)) submitted = false;
        return;
      }
      // `update` merges ONLY the submission into our data for the round, leaving the chat alone.
      // The write notifies the subscriber synchronously, which reads our own submission and enters
      // feedback. A write only rejects once the session has closed, which ends the trial.
      api.update({ [SUBMISSION_KEY]: payload }).catch(() => {});
    };

    const onGridClick = (e: Event) => {
      const cell = (e.target as HTMLElement).closest?.(`.${P}-cell`) as HTMLElement | null;
      if (!cell || !grid.contains(cell) || ended || feedbackShown || !canInteract()) return;
      const objectId = cell.dataset.objectId!;

      if (!isMatcher) {
        // Director clicks are a no-op (or a local, unscored highlight when director_can_select).
        if (trial.director_can_select) cell.classList.toggle("is-selected");
        return;
      }
      if (submitted) return;

      // Faithful to Hawkins Exp. 2: the matcher cannot respond until the director has spoken. Inert
      // without a chat channel (would otherwise deadlock — see the setup warning). The blocked click
      // is logged as a `gated_click` (matcher trying to jump the gun — a behavioral signal for the
      // replication) but never mutates the assignment.
      if (trial.require_message_before_response && chatOn && !partnerHasMessaged) {
        history.push({
          t: now(),
          action: "gated_click",
          slot: responseMode === "click" ? 1 : activeSlot,
          object_id: objectId,
        });
        setGateHint(true);
        return;
      }

      if (responseMode === "click") {
        if (!trial.allow_change && assignment[1] != null) return;
        applyChange(1, assignment[1] === objectId ? null : objectId);
      } else {
        if (assignment[activeSlot] === objectId) {
          // Toggle: clicking the object already in the active slot clears it.
          if (!trial.allow_change) return;
          applyChange(activeSlot, null);
        } else {
          const occupied =
            assignment[activeSlot] != null || Object.values(assignment).includes(objectId);
          if (!trial.allow_change && occupied) return;
          applyChange(activeSlot, objectId);
          const next = nextUnfilledSlot(assignment, k, activeSlot);
          if (next != null) activeSlot = next;
        }
      }
      updateMatcherUi();
      if (autoSubmit && isComplete(assignment, k)) submit("submit");
    };

    const onGridKeydown = (e: Event) => {
      const key = (e as KeyboardEvent).key;
      if (key !== "Enter" && key !== " ") return;
      // Left unprevented while type-to-focus can take it: a Director's Space between words.
      if (directorCellsInert && trial.chat_type_to_focus && chatInput && !chatInput.disabled) {
        return;
      }
      const cell = (e.target as HTMLElement).closest?.(`.${P}-cell`);
      if (!cell) return;
      e.preventDefault();
      onGridClick(e);
    };

    const onSlotsClick = (e: Event) => {
      const button = (e.target as HTMLElement).closest?.(`.${P}-slot`) as HTMLButtonElement | null;
      if (!button || ended || feedbackShown || submitted || !canInteract()) return;
      activeSlot = Number(button.dataset.slot);
      updateMatcherUi();
    };

    const onSubmitClick = () => {
      if (!isComplete(assignment, k)) return;
      submit("submit");
    };

    // --- Feedback & ending -----------------------------------------------------------------------
    function renderFeedback(sub: Submission, score: ScoreResult) {
      // Clear any live assignment marks so the two feedback channels — the correct target ORDER
      // (top-right badge) and the matcher's CHOICE (top-left mark) — never overwrite each other.
      for (const cell of cellById.values()) {
        const badge = badgeOf(cell);
        badge.hidden = true;
        badge.textContent = "";
        const mark = markOf(cell);
        mark.hidden = true;
        mark.textContent = "";
        mark.classList.remove("is-correct", "is-wrong");
      }
      // Reveal the true answer: target highlights (now on BOTH sides), with the correct order on the
      // badge…
      if (feedbackContent.reveal_target) {
        targets.forEach((id, i) => {
          const cell = cellById.get(id)!;
          cell.classList.add("is-target");
          if (k > 1) {
            const badge = badgeOf(cell);
            badge.textContent = String(i + 1);
            badge.hidden = false;
          }
        });
      }
      // …and the matcher's choices on the mark (its slot number), correct slots green, wrong red — so
      // a cell that is both a target and a (mis)placed pick shows BOTH the correct order and where the
      // matcher put it.
      if (feedbackContent.show_partner_choice) {
        for (const [slotStr, id] of Object.entries(sub.assignment)) {
          const cell = cellById.get(id);
          if (!cell) continue;
          const slot = Number(slotStr);
          const right = ordered ? targets[slot - 1] === id : targets.includes(id);
          cell.classList.add(right ? "is-correct" : "is-wrong");
          if (k > 1) {
            const mark = markOf(cell);
            mark.textContent = String(slot);
            mark.classList.add(right ? "is-correct" : "is-wrong");
            mark.hidden = false;
          }
        }
      }
      if (feedbackContent.show_score) {
        const summary =
          k === 1
            ? score.correct
              ? "Correct!"
              : "Incorrect."
            : `Score: ${score.nCorrect} / ${score.nTargets}`;
        const timedOut = sub.timed_out ? " (time ran out)" : "";
        let running = "";
        if (trial.show_running_score) {
          const earlier = jsPsychData.get().filter({ trial_type: info.name }).values();
          running = ` — total so far: ${runningScore(earlier) + score.nCorrect}`;
        }
        feedbackEl.textContent = `${summary}${timedOut}${running}`;
        feedbackEl.classList.add(score.correct ? "is-correct" : "is-wrong");
      }
      status.textContent = "";
    }

    function enterFeedback(sub: Submission) {
      if (feedbackShown || ended) return;
      feedbackShown = true;
      finalAssignment = sub.assignment;
      finalScore = scoreAssignment(sub.assignment, targets, { ordered, scoring });
      finalOutcome = sub.timed_out ? "timeout" : "completed";
      diagnostic("feedback_entered", { outcome: finalOutcome, showFeedback });
      if (isMatcher) finalRt = typeof sub.rt === "number" ? sub.rt : null;
      if (selectionTimer != null) clearTimeout(selectionTimer);
      if (roundTimer != null) clearTimeout(roundTimer);
      submitButton.disabled = true;
      updateChatAvailability();

      if (!showFeedback) {
        diagnostic("feedback_skipped");
        end(finalOutcome);
        return;
      }
      renderFeedback(sub, finalScore);
      const duration = trial.feedback_duration as number | null;
      if (typeof duration === "number" && duration > 0) {
        feedbackScheduledAt = performance.now();
        feedbackScheduledWall = Date.now();
        diagnostic("feedback_timer_scheduled", { duration, dueAt: feedbackScheduledAt + duration });
        feedbackTimer = pluginAPI.setTimeout(() => {
          feedbackFiredAt = performance.now();
          diagnostic("feedback_timer_fired", {
            duration,
            elapsed: feedbackFiredAt - feedbackScheduledAt!,
            lateBy: feedbackFiredAt - feedbackScheduledAt! - duration,
            wallElapsed: Date.now() - feedbackScheduledWall!,
          });
          end(finalOutcome);
        }, duration);
      } else {
        const cont = document.createElement("button");
        cont.type = "button";
        cont.className = `${P}-continue`;
        cont.textContent = "Continue";
        // Continue only ADVANCES past feedback; it does not change HOW the round ended. Preserve the
        // underlying outcome ("completed"/"timeout") so a played round is never mislabelled.
        cont.addEventListener("click", () => {
          diagnostic("feedback_continue_clicked");
          end(finalOutcome);
        });
        feedbackEl.after(cont);
      }
    }

    const end = (outcome: MultiplayerOutcome, leftParticipant: string | null = null) => {
      if (ended) return; // guard against a second trigger (e.g. a timer racing the Continue button)
      if (coordinator && !coordinator.state.failure && coordinator.state.result) {
        if (!feedbackFinished) {
          feedbackFinished = true;
          diagnostic("feedback_ack_requested", { resultId: coordinator.state.result.id });
          coordinator.ack("feedback", coordinator.state.result.id);
          if (ended) return; // acknowledgment can synchronously release the round
        }
        if (coordinator.state.phase !== "complete" || coordinator.state.pendingWrites > 0) {
          display_element.inert = true;
          return;
        }
      }
      if (feedbackTimer !== null && feedbackFiredAt === null)
        diagnostic("feedback_timer_cleared", {
          scheduledAt: feedbackScheduledAt,
          elapsed: performance.now() - feedbackScheduledAt!,
        });
      diagnostic("trial_finish", { outcome, feedbackShown, feedbackFinished, feedbackFiredAt });
      ended = true;
      controller.abort();
      display_element.inert = false;
      if (feedbackTimer != null) clearTimeout(feedbackTimer);
      if (selectionTimer != null) clearTimeout(selectionTimer);
      if (roundTimer != null) clearTimeout(roundTimer);
      if (typingTimer != null) clearTimeout(typingTimer);
      grid.removeEventListener("click", onGridClick);
      grid.removeEventListener("keydown", onGridKeydown);
      slotsRow.removeEventListener("click", onSlotsClick);
      submitButton.removeEventListener("click", onSubmitClick);
      chatForm?.removeEventListener("submit", onChatSubmit);
      chatInput?.removeEventListener("input", onTypingInput);

      // Reads keep returning the last state after the session closes
      const transcript = mergeMessages(chatGroup(), chatKey);
      const data: Record<string, unknown> = {
        role,
        round,
        targets: [...targets],
        assignment:
          finalAssignment == null ? null : k === 1 ? (finalAssignment[1] ?? null) : finalAssignment,
        n_correct: finalScore?.nCorrect ?? null,
        n_targets: k,
        accuracy: finalScore?.accuracy ?? null,
        correct: finalScore?.correct ?? null,
        rt: finalRt,
        message_count: transcript.length,
        messages_sent: transcript.filter((m) => m.senderId === me).length,
        multiplayer_outcome: outcome,
        left_participant: leftParticipant,
      };
      if (trial.save_transcript) data.chat_transcript = transcript;
      if (trial.save_orders) {
        data.my_order = myOrder;
        data.partner_order = partner
          ? displayOrder(
              ids,
              role === "director" ? "matcher" : "director",
              scrambleMode,
              round,
              partner,
              seedBase,
              me,
              sessionShuffle,
            )
          : null;
      }
      if (trial.save_interaction_history && isMatcher) data.interaction_history = history;
      // Copied so trial data doesn't hold the multiplayer API's frozen snapshot
      if (trial.save_group) data.group = JSON.parse(JSON.stringify(api.getAll()));
      if (coordinator) {
        const snapshot = coordinator.state;
        data.coordination_round_id = snapshot.roundId;
        data.coordination_result = snapshot.result;
        data.coordination_failure = snapshot.failure;
        data.coordination_local_submission = localSubmission;
        if (diagnosticsEnabled)
          data.coordination_diagnostics = {
            schemaVersion: 1,
            timeOrigin: performance.timeOrigin,
            constructedAt: start,
            feedbackDuration: trial.feedback_duration,
            feedbackShown,
            feedbackFinished,
            feedbackScheduledAt,
            feedbackFiredAt,
            droppedEvents: droppedDiagnosticEvents,
            events: JSON.parse(JSON.stringify(diagnosticEvents)),
            coordinator: snapshot.diagnostics ?? null,
          };
        data.coordination_raw_plugin_result = Object.fromEntries(
          ["multiplayer_outcome", "assignment", "correct", "n_correct", "accuracy", "rt"].map(
            (field) => [field, data[field]],
          ),
        );
        // Preserve a behavioral result if transport/acknowledgment fails during feedback.
        if (snapshot.result) data.multiplayer_outcome = finalOutcome;
        coordinator.dispose();
      }
      this.jsPsych.finishTrial(data);
    };

    if (coordinated) {
      const matcher = isMatcher ? me : partner!;
      const validate = (value: unknown): value is Submission => {
        if (!value || typeof value !== "object") return false;
        const sub = value as Submission;
        if (
          !sub.assignment ||
          typeof sub.assignment !== "object" ||
          Array.isArray(sub.assignment) ||
          sub.timed_out
        )
          return false;
        const entries = Object.entries(sub.assignment);
        return (
          entries.length === k &&
          entries.every(
            ([slot, id]) =>
              Number.isInteger(Number(slot)) &&
              String(Number(slot)) === slot &&
              Number(slot) >= 1 &&
              Number(slot) <= k &&
              idSet.has(id),
          ) &&
          new Set(entries.map(([, id]) => id)).size === k
        );
      };
      const factory = trial.round_coordinator as unknown as ReferenceGameRoundFactory;
      coordinator = factory({
        multiplayer: api,
        authorityId: matcher,
        members: [matcher, isMatcher ? partner! : me],
        roundIndex: round,
        validate,
      });
      if (
        coordinator.authorityId !== matcher ||
        coordinator.members.length !== 2 ||
        !coordinator.members.includes(me) ||
        !coordinator.members.includes(partner!) ||
        coordinator.state.roundId !== JSON.stringify([api.sessionId, matcher, round])
      ) {
        coordinator.dispose();
        throw new Error(
          "multiplayer-reference-game: round coordinator must use this session, round and fixed matcher dyad.",
        );
      }
    }

    // --- Wire up ---------------------------------------------------------------------------------
    grid.addEventListener("click", onGridClick);
    grid.addEventListener("keydown", onGridKeydown);
    slotsRow.addEventListener("click", onSlotsClick);
    submitButton.addEventListener("click", onSubmitClick);
    chatForm?.addEventListener("submit", onChatSubmit);
    chatInput?.addEventListener("input", onTypingInput);
    if (isMatcher) updateMatcherUi();
    updateChatAvailability();

    // subscribe() calls back at once with the current state, which renders the existing chat and
    // opens the gate if the partner described this round before this trial was constructed. This
    // subscription ends with the trial; `ended` covers the moment between finishTrial() and then.
    api.subscribe((group, presence) => {
      if (ended) return;
      // Resolve the partner once it propagates (only when auto-detecting and still unknown, and
      // only to the SINGLE other participant — never guess among several).
      if (partner == null && explicitPartner == null) {
        const others = remainingParticipants(api);
        if (others.length === 1) partner = others[0];
      }
      onChatUpdate();
      try {
        if (!coordinated && !feedbackShown) {
          const matcherId = isMatcher ? me : partner;
          const sub = matcherId ? readSubmission(group, matcherId) : undefined;
          if (sub) enterFeedback(sub);
        }
      } catch {
        // A malformed frame must not propagate into the session's notify loop.
      }
      try {
        updateTypingHint(group, presence);
      } catch {
        // A malformed typing frame must not tear down the subscription — worst case the hint hides.
      }
      // A partner who leaves before feedback can never finish the round. Checked after the
      // update, so a submission that arrived with the departure still counts; once feedback is
      // showing the round is complete, so a departure then changes nothing.
      if (
        trial.end_on_participant_left &&
        !coordinated &&
        !ended &&
        !feedbackShown &&
        partner != null &&
        presence[partner] === "left"
      ) {
        end("participant_left", partner);
      }
    });

    // The persistent chat log is in the session scope, which the subscription above doesn't cover
    if (trial.chat_persists && chatOn && !ended) {
      api.subscribe(
        () => {
          if (!ended) onChatUpdate();
        },
        { scope: "session", signal: controller.signal },
      );
    }

    // A wait that never succeeds, for the session closing: it then fails with why. The trial
    // ending cancels it too (and aborting the experiment does), which must not end anything, but
    // must end the session-scope subscription above.
    if (!ended && !coordinated) {
      api
        .wait(() => false)
        .catch((error) => {
          const outcome = outcomeOf(error);
          if (ended || outcome === null) return;
          if (outcome === "cancelled" && api.status !== "closed") {
            controller.abort();
            return;
          }
          end(outcome);
        });
    }

    function onChatUpdate() {
      try {
        // Before renderChat: the gate governs whether clicks are honoured, so it must not be
        // downstream of a chat-panel render failure.
        updateGate();
      } catch {
        // A malformed frame must not leave the matcher permanently gated.
      }
      try {
        renderChat();
      } catch {
        // A bad render frame must not tear down the subscription or the trial.
      }
    }

    // Only now: the initial subscriptions have checked for feedback or a departed partner, and
    // the input's disabled state reflects them.
    if (trial.chat_autofocus && chatInput && !chatInput.disabled && !ended) {
      chatInput.focus({ preventScroll: true });
    }
    // The trial's controller removes it when the trial ends or the experiment is aborted.
    if (trial.chat_type_to_focus && chatInput && !ended) {
      document.addEventListener("keydown", onTypeToFocus, { signal: controller.signal });
    }

    if (
      !ended &&
      !coordinated &&
      isMatcher &&
      typeof trial.selection_timeout === "number" &&
      trial.selection_timeout > 0
    ) {
      selectionTimer = pluginAPI.setTimeout(() => {
        if (!submitted && !feedbackShown && !ended) submit("timeout");
      }, trial.selection_timeout);
    }
    if (!ended && !coordinated && hasRoundTimeout) {
      roundTimer = pluginAPI.setTimeout(() => {
        if (!feedbackShown && !ended) end("timeout");
      }, trial.round_timeout as number);
    }
    if (coordinator) {
      display_element.inert = true;
      coordinator.subscribe((snapshot) => {
        if (ended) return;
        if (typeof trial.on_round_state === "function") {
          try {
            (trial.on_round_state as (state: RoundState<Submission>) => void)(snapshot);
          } catch (error) {
            console.error("multiplayer-reference-game: on_round_state failed", error);
          }
          if (ended) return;
        }
        display_element.dataset.coordinationPhase = snapshot.phase;
        display_element.inert = snapshot.phase === "preparing" || feedbackFinished;
        updateChatAvailability();
        if (isMatcher) updateMatcherUi();
        if (snapshot.result && acceptedResult === null) {
          acceptedResult = snapshot.result.id;
          diagnostic("result_accepted", {
            resultId: snapshot.result.id,
            kind: snapshot.result.kind,
          });
          // Receipt precedes feedback completion even when feedback is disabled.
          diagnostic("result_ack_requested", { resultId: snapshot.result.id });
          coordinator!.ack("result", snapshot.result.id);
          enterFeedback(
            snapshot.result.kind === "timeout"
              ? { assignment: {}, rt: snapshot.result.rt, timed_out: true }
              : { ...snapshot.result.value!, rt: snapshot.result.rt, timed_out: false },
          );
        }
        if (snapshot.failure) {
          end(
            snapshot.result
              ? finalOutcome
              : snapshot.failure.reason === "cancelled"
                ? "cancelled"
                : "connection_lost",
          );
        } else if (
          snapshot.phase === "complete" &&
          snapshot.pendingWrites === 0 &&
          feedbackFinished
        )
          end(finalOutcome);
      });
      coordinator.ready();
    }
  }
}

/** Escape a string for safe interpolation into a double-quoted HTML attribute. */
function escapeAttr(value: string): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export default MultiplayerReferenceGamePlugin;
