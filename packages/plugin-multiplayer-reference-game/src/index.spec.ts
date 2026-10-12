import { startTimeline } from "@jspsych/test-utils";
import { ConnectOptions, initJsPsych } from "jspsych";
import { createRoundCoordinator, RoundCoordinator } from "@jspsych-multiplayer/utils";

import { deferred, MemoryHub, scopeData } from "../../../test-utils/memory-backend";
import MultiplayerReferenceGamePlugin from ".";

// ---------------------------------------------------------------------------------------------------
// Every test runs the real jsPsych multiplayer session over the in-memory backend in test-utils, so
// reads are frozen snapshots, own writes show up at once (and notify subscribers synchronously),
// and presence is real. No trial is running in the core, so the plugin's reads and writes use the
// session scope; the startTimeline tests cover the trial scope. `makeApi` wraps that session with a
// test convenience:
//   - `pushAs(id, data)` writes another participant's slot, as if that connected participant had
//     written it. For this participant's own id it writes through the session instead, since the
//     session owns its own slot.
// ---------------------------------------------------------------------------------------------------

async function makeApi(participantId: string, connect?: ConnectOptions) {
  const hub = new MemoryHub();
  const joined = await hub.join(participantId, { connect });
  const multiplayer = joined.jsPsych.multiplayer;
  return {
    hub,
    connection: joined.connection,
    multiplayer,
    participantId,
    get: (id: string) => multiplayer.get(id),
    getAll: () => multiplayer.getAll(),
    pushAs(id: string, data: Record<string, unknown>) {
      if (id === participantId) {
        void multiplayer.update(data);
        return;
      }
      if (![...hub.connections].some((c) => c.participantId === id)) {
        // A connected peer with no jsPsych instance of its own
        hub.connections.add({
          participantId: id,
          online: true,
          options: { onChange() {}, onStatus() {} },
        } as never);
      }
      hub.seed(id, data);
    },
  };
}

type Api = Awaited<ReturnType<typeof makeApi>>;

function makeJsPsych(api: Api) {
  const finished: Array<Record<string, any>> = [];
  const jsPsych = {
    multiplayer: api.multiplayer,
    finishTrial: (data: Record<string, any>) => finished.push(data),
    // Passthrough double for the pluginAPI timer registry the plugin now schedules through.
    pluginAPI: {
      setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms),
    },
  };
  return { jsPsych, finished };
}

const display = () => document.createElement("div");
const flush = () => new Promise((r) => setTimeout(r, 0));

const STIMULI4 = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

/** Full default params so each test overrides only what it cares about (no jsPsych pipeline here). */
const base = {
  stimuli: STIMULI4,
  targets: ["b"],
  columns: 6,
  rows: null,
  cell_size: null,
  scramble_mode: "independent",
  seed: null,
  show_labels: false,
  ordered: null,
  scoring: "per_slot",
  role: "matcher",
  role_labels: { director: "Director", matcher: "Matcher" },
  director_can_select: false,
  reveal_target_to: "director",
  chat_enabled: true,
  chat_autofocus: false,
  chat_type_to_focus: false,
  chat_role: "both",
  max_messages: null,
  max_length: null,
  require_message_before_response: false,
  placeholder: "Type…",
  chat_persists: false,
  chat_position: "below",
  typing_indicator: false,
  typing_ttl: 2500,
  typing_throttle: 800,
  typing_label: null,
  response_mode: null,
  auto_submit: null,
  submit_label: "Submit",
  allow_change: true,
  selection_timeout: null,
  feedback: false,
  feedback_content: { reveal_target: true, show_score: true, show_partner_choice: true },
  feedback_to: "both",
  feedback_duration: 3000,
  show_running_score: false,
  prompt: "",
  round: 0,
  partner_id: null,
  save_orders: true,
  save_transcript: true,
  save_group: false,
  save_interaction_history: false,
  round_timeout: null,
  end_on_participant_left: true,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const P = "jspsych-multiplayer-reference-game";
const cell = (el: HTMLElement, id: string) =>
  el.querySelector(`.${P}-cell[data-object-id="${id}"]`) as HTMLElement;
const clickCell = (el: HTMLElement, id: string) =>
  cell(el, id).dispatchEvent(new MouseEvent("click", { bubbles: true }));
const clickSlot = (el: HTMLElement, n: number) =>
  (el.querySelector(`.${P}-slot[data-slot="${n}"]`) as HTMLButtonElement).dispatchEvent(
    new MouseEvent("click", { bubbles: true }),
  );
const submitBtn = (el: HTMLElement) => el.querySelector(`.${P}-submit`) as HTMLButtonElement;
const feedbackText = (el: HTMLElement) =>
  (el.querySelector(`.${P}-feedback`) as HTMLElement).textContent ?? "";
/** Fill the chat input and submit the chat form. */
const sendChat = (el: HTMLElement, text: string) => {
  (el.querySelector(`.${P}-chat-input`) as HTMLInputElement).value = text;
  (el.querySelector(`.${P}-chat-form`) as HTMLFormElement).dispatchEvent(
    new Event("submit", { cancelable: true }),
  );
};
const run = (jsPsych: any, el: HTMLElement, params: Record<string, unknown>) =>
  new MultiplayerReferenceGamePlugin(jsPsych).trial(el, params as never);

describe("multiplayer-reference-game: chat autofocus", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("focuses the enabled input each round, without reclaiming focus on messages", async () => {
    for (let round = 0; round < 3; round++) {
      const api = await makeApi("director");
      api.pushAs("matcher", {});
      const { jsPsych } = makeJsPsych(api);
      const el = display();
      document.body.append(el);
      const focus = jest.spyOn(HTMLInputElement.prototype, "focus");
      try {
        run(jsPsych, el, { ...base, role: "director", round, chat_autofocus: true });
        expect(focus).toHaveBeenCalledTimes(1);
        expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      } finally {
        focus.mockRestore();
      }
      const input = el.querySelector(`.${P}-chat-input`) as HTMLInputElement;
      expect(input.disabled).toBe(false);
      expect(document.activeElement).toBe(input);
      const other = document.createElement("button");
      document.body.append(other);
      other.focus();
      sendChat(el, "description");
      api.pushAs("matcher", { chat: [] });
      expect(document.activeElement).toBe(other);
      await api.multiplayer.disconnect();
      el.remove();
      other.remove();
    }
  });

  it.each([{ chat_autofocus: false }, { chat_enabled: false }, { chat_role: "matcher" }])(
    "does not focus absent, read-only or opted-out chat: %j",
    async (params) => {
      const api = await makeApi("director");
      const { jsPsych } = makeJsPsych(api);
      const el = display();
      const other = document.createElement("button");
      document.body.append(other, el);
      other.focus();
      run(jsPsych, el, { ...base, role: "director", chat_autofocus: true, ...params });
      expect(document.activeElement).toBe(other);
      await api.multiplayer.disconnect();
    },
  );

  it("does not focus when the initial subscription enters feedback", async () => {
    const api = await makeApi("director");
    api.pushAs("matcher", { submission: { assignment: { 1: "b" } } });
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    const other = document.createElement("button");
    document.body.append(other, el);
    other.focus();
    run(jsPsych, el, {
      ...base,
      role: "director",
      chat_autofocus: true,
      feedback: true,
      feedback_duration: null,
    });
    expect(document.activeElement).toBe(other);
    expect((el.querySelector(`.${P}-chat-input`) as HTMLInputElement).disabled).toBe(true);
    await api.multiplayer.disconnect();
  });

  it("does not focus when the initial subscription ends for a departed partner", async () => {
    const api = await makeApi("director", { dropoutTimeout: 1 });
    const matcher = await api.hub.join("matcher");
    await matcher.jsPsych.multiplayer.disconnect();
    await sleep(5);
    expect(api.multiplayer.presence().matcher).toBe("left");
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();
    const other = document.createElement("button");
    document.body.append(other, el);
    other.focus();
    run(jsPsych, el, {
      ...base,
      role: "director",
      partner_id: "matcher",
      chat_autofocus: true,
    });
    expect(finished).toHaveLength(1);
    expect(finished[0].multiplayer_outcome).toBe("participant_left");
    expect(document.activeElement).toBe(other);
    await api.multiplayer.disconnect();
  });

  it("reevaluates dynamic autofocus on successive real timeline trials", async () => {
    const hub = new MemoryHub();
    const { jsPsych } = await hub.join("me");
    const enabled = [true, false, true];
    const autofocus = jest.fn(() => jsPsych.evaluateTimelineVariable("autofocus"));
    const { displayElement, expectFinished, getData } = await startTimeline(
      [
        {
          timeline: [
            {
              type: MultiplayerReferenceGamePlugin,
              stimuli: STIMULI4,
              targets: ["c"],
              role: "matcher",
              round: jsPsych.timelineVariable("round"),
              chat_autofocus: autofocus,
              feedback: false,
            },
          ],
          timeline_variables: enabled.map((autofocus, round) => ({ autofocus, round })),
        },
      ],
      jsPsych,
    );
    for (const autofocusEnabled of enabled) {
      const input = displayElement.querySelector(`.${P}-chat-input`);
      expect(input).not.toBeNull();
      expect(document.activeElement === input).toBe(autofocusEnabled);
      clickCell(displayElement, "c");
      await flush();
    }
    await expectFinished();
    expect(autofocus).toHaveBeenCalledTimes(enabled.length);
    expect(
      getData()
        .values()
        .map((data: any) => data.round),
    ).toEqual([0, 1, 2]);
  });

  it("does not focus when the participant has already reached the message cap", async () => {
    const api = await makeApi("director");
    await api.multiplayer.update({
      chat: [{ id: "director:0", senderId: "director", seq: 0, text: "already sent", ts: 1 }],
    });
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    const other = document.createElement("button");
    document.body.append(other, el);
    other.focus();
    run(jsPsych, el, { ...base, role: "director", chat_autofocus: true, max_messages: 1 });
    expect(document.activeElement).toBe(other);
    expect((el.querySelector(`.${P}-chat-input`) as HTMLInputElement).disabled).toBe(true);
    await api.multiplayer.disconnect();
  });
});

/**
 * A keydown the browser would mark trusted. jsdom's dispatchEvent() resets the flag on its internal
 * event object, so pin it there. That object is a jsdom internal, so fail loudly if it moves rather
 * than let every redirect test fail for an unclear reason.
 */
const trustedKeydown = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  const impl = Object.getOwnPropertySymbols(event).find((s) => s.description === "impl");
  if (impl) Object.defineProperty((event as any)[impl], "isTrusted", { get: () => true, set() {} });
  if (!event.isTrusted) throw new Error("trustedKeydown: jsdom's internal event object changed");
  return event;
};
/**
 * Press a key at the focused element. jsdom has no default actions, so this stands in for the
 * browser's: unless keydown was prevented, the character goes to whatever has focus afterwards.
 */
const press = (key: string, init: KeyboardEventInit = {}, trusted = true) => {
  const event = trusted
    ? trustedKeydown({ key, ...init })
    : new KeyboardEvent("keydown", { bubbles: true, cancelable: true, key, ...init });
  (document.activeElement ?? document.body).dispatchEvent(event);
  const focused = document.activeElement;
  const modified = init.ctrlKey || init.metaKey || init.altKey;
  if (!event.defaultPrevented && [...key].length === 1 && !modified) {
    if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) {
      focused.value += key;
    }
  }
  return event;
};

describe("multiplayer-reference-game: chat type-to-focus", () => {
  afterEach(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.body.innerHTML = "";
  });

  const start = async (params: Record<string, unknown> = {}, role = "director") => {
    const api = await makeApi(role);
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();
    document.body.append(el);
    run(jsPsych, el, { ...base, role, chat_type_to_focus: true, ...params });
    const input = el.querySelector(`.${P}-chat-input`) as HTMLInputElement | null;
    return { api, el, input, finished };
  };

  it("does nothing by default", async () => {
    const { api, input } = await start({ chat_type_to_focus: false });
    const event = press("h");
    expect(document.activeElement).toBe(document.body);
    expect(input!.value).toBe("");
    expect(event.defaultPrevented).toBe(false);
    await api.multiplayer.disconnect();
  });

  it("moves a printable key from the page body into chat without preventing it", async () => {
    const { api, input } = await start();
    expect(document.activeElement).toBe(document.body);
    const focus = jest.spyOn(HTMLInputElement.prototype, "focus");
    try {
      const event = press("H", { shiftKey: true });
      expect(event.defaultPrevented).toBe(false);
      expect(focus).toHaveBeenCalledTimes(1);
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    } finally {
      focus.mockRestore();
    }
    expect(document.activeElement).toBe(input);
    press("i");
    expect(input!.value).toBe("Hi");
    await api.multiplayer.disconnect();
  });

  it("moves a printable key from a focused tangram or button into chat", async () => {
    const { api, el, input } = await start({}, "matcher");
    cell(el, "a").focus();
    press("x");
    expect(document.activeElement).toBe(input);
    submitBtn(el).disabled = false;
    submitBtn(el).focus();
    expect(document.activeElement).toBe(submitBtn(el));
    press("y");
    expect(document.activeElement).toBe(input);
    expect(input!.value).toBe("xy");
    await api.multiplayer.disconnect();
  });

  it("redirects AltGr characters, which report Ctrl+Alt on Windows", async () => {
    const { api, input } = await start();
    press("@", { ctrlKey: true, altKey: true, modifierAltGraph: true } as KeyboardEventInit);
    expect(document.activeElement).toBe(input);
    await api.multiplayer.disconnect();
  });

  it("redirects Option characters on a Mac, where Alt+key types", async () => {
    const platform = jest.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    try {
      const { api, input } = await start();
      press("@", { altKey: true });
      expect(document.activeElement).toBe(input);
      await api.multiplayer.disconnect();
    } finally {
      platform.mockRestore();
    }
  });

  it("redirects a character outside the Basic Multilingual Plane", async () => {
    const { api, input } = await start();
    press("😀");
    expect(document.activeElement).toBe(input);
    expect(input!.value).toBe("😀");
    await api.multiplayer.disconnect();
  });

  it("redirects Space from the page body and from a Director's tangram", async () => {
    const { api, el, input } = await start();
    press("a");
    cell(el, "a").focus();
    const space = press(" ");
    expect(space.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
    input!.blur();
    expect(document.activeElement).toBe(document.body);
    press(" ");
    press("b");
    expect(input!.value).toBe("a  b");
    await api.multiplayer.disconnect();
  });

  it("leaves Space to a Director's tangram when it selects, and to a Matcher's", async () => {
    for (const [role, params] of [
      ["director", { director_can_select: true }],
      ["matcher", {}],
    ] as const) {
      const { api, el, input } = await start(params, role);
      cell(el, "a").focus();
      const space = press(" ");
      expect(space.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(cell(el, "a"));
      expect(input!.value).toBe("");
      await api.multiplayer.disconnect();
      document.body.innerHTML = "";
    }
  });

  it("leaves keys alone while a modal is open, even with focus on the body behind it", async () => {
    const { api, input } = await start();
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    expect(document.activeElement).toBe(document.body);
    press("q");
    expect(document.activeElement).toBe(document.body);
    modal.hidden = true;
    press("q");
    expect(document.activeElement).toBe(input);
    await api.multiplayer.disconnect();
  });

  it("leaves a key that another handler prevented", async () => {
    const { api, el } = await start();
    el.addEventListener("keydown", (e) => {
      if (e.key === "n") e.preventDefault();
    });
    cell(el, "a").focus();
    press("n");
    expect(document.activeElement).toBe(cell(el, "a"));
    await api.multiplayer.disconnect();
  });

  it.each<[string, KeyboardEventInit]>([
    ["c", { ctrlKey: true }],
    ["v", { metaKey: true }],
    ["f", { altKey: true }],
    ["Enter", {}],
    ["Tab", {}],
    ["Escape", {}],
    ["ArrowDown", {}],
    ["Shift", { shiftKey: true }],
    [" ", {}],
    ["a", { isComposing: true }],
  ])("does not redirect %j %j", async (key, init) => {
    const { api, el, input } = await start({}, "matcher");
    submitBtn(el).disabled = false;
    submitBtn(el).focus();
    const event = press(key, init);
    expect(document.activeElement).toBe(submitBtn(el));
    expect(input!.value).toBe("");
    expect(event.defaultPrevented).toBe(false);
    await api.multiplayer.disconnect();
  });

  it.each([
    ["input", () => document.createElement("input")],
    ["textarea", () => document.createElement("textarea")],
    ["select", () => document.createElement("select")],
    [
      "contenteditable",
      () => {
        const div = document.createElement("div");
        div.setAttribute("contenteditable", "true");
        div.tabIndex = 0;
        return div;
      },
    ],
    [
      "dialog control",
      () => {
        const dialog = document.createElement("div");
        dialog.setAttribute("role", "alertdialog");
        dialog.append(document.createElement("button"));
        return dialog;
      },
    ],
  ])("leaves keys alone while a %s is focused", async (_label, make) => {
    const { api, input } = await start();
    const other = make();
    document.body.append(other);
    const target = (other.querySelector("button") as HTMLElement | null) ?? other;
    target.focus();
    expect(document.activeElement).toBe(target);
    press("q");
    expect(document.activeElement).toBe(target);
    expect(input!.value).toBe("");
    await api.multiplayer.disconnect();
  });

  it("ignores untrusted (script-dispatched) keys", async () => {
    const { api, input } = await start();
    press("h", {}, false);
    expect(document.activeElement).toBe(document.body);
    expect(input!.value).toBe("");
    await api.multiplayer.disconnect();
  });

  it.each([{ chat_enabled: false }, { chat_role: "matcher" }])(
    "does not redirect to absent or read-only chat: %j",
    async (params) => {
      const { api } = await start(params);
      press("h");
      expect(document.activeElement).toBe(document.body);
      await api.multiplayer.disconnect();
    },
  );

  it("does not redirect once this participant is at the message cap", async () => {
    const { api, el, input } = await start({ max_messages: 1 });
    press("h");
    expect(document.activeElement).toBe(input);
    sendChat(el, "the one message");
    expect(input!.disabled).toBe(true);
    const other = document.createElement("button");
    document.body.append(other);
    other.focus();
    press("x");
    expect(document.activeElement).toBe(other);
    await api.multiplayer.disconnect();
  });

  it("does not redirect while chat is disabled for feedback", async () => {
    const { api, input } = await start({ feedback: true, feedback_duration: null });
    api.pushAs("matcher", { submission: { assignment: { 1: "b" } } });
    expect(input!.disabled).toBe(true);
    press("h");
    expect(document.activeElement).toBe(document.body);
    await api.multiplayer.disconnect();
  });

  it("removes the listener when each round ends, so rounds do not stack listeners", async () => {
    const focus = jest.spyOn(HTMLInputElement.prototype, "focus");
    try {
      for (let round = 0; round < 3; round++) {
        const { api, input, finished } = await start({ round });
        focus.mockClear();
        press("a");
        expect(focus).toHaveBeenCalledTimes(1);
        expect(document.activeElement).toBe(input);
        input!.blur();
        api.pushAs("matcher", { submission: { assignment: { 1: "b" } } });
        expect(finished).toHaveLength(1);
        focus.mockClear();
        press("b");
        expect(focus).not.toHaveBeenCalled();
        await api.multiplayer.disconnect();
        document.body.innerHTML = "";
      }
    } finally {
      focus.mockRestore();
    }
  });

  it("reevaluates a Director-only dynamic value on successive real timeline trials", async () => {
    const hub = new MemoryHub();
    const { jsPsych } = await hub.join("me");
    hub.addPeer("partner");
    const roles = ["director", "matcher", "director"];
    const loaded = roles.map(() => deferred());
    const { displayElement, expectFinished } = await startTimeline(
      [
        {
          timeline: [
            {
              type: MultiplayerReferenceGamePlugin,
              stimuli: STIMULI4,
              targets: ["c"],
              role: jsPsych.timelineVariable("role"),
              round: jsPsych.timelineVariable("round"),
              chat_type_to_focus: () => jsPsych.evaluateTimelineVariable("role") === "director",
              partner_id: "partner",
              multiplayer_scope: () => `focus-${jsPsych.evaluateTimelineVariable("round")}`,
              on_load: () => loaded[jsPsych.evaluateTimelineVariable("round")].resolve(),
              feedback: false,
            },
          ],
          timeline_variables: roles.map((role, round) => ({ role, round })),
        },
      ],
      jsPsych,
    );
    for (const [round, role] of roles.entries()) {
      await loaded[round].promise;
      const input = displayElement.querySelector(`.${P}-chat-input`) as HTMLInputElement;
      (document.activeElement as HTMLElement | null)?.blur?.();
      press("z");
      expect(document.activeElement === input).toBe(role === "director");
      // Complete through the plugin so its listener is removed before the next round loads.
      if (role === "matcher") clickCell(displayElement, "c");
      else {
        hub.seed(
          "partner",
          { submission: { assignment: { 1: "c" } } },
          { scope: `focus-${round}` },
        );
      }
    }
    await expectFinished();
  });
});

describe("fixed matcher coordination through public plugin boundaries", () => {
  const handles: RoundCoordinator<any>[] = [];
  const clients: Awaited<ReturnType<MemoryHub["join"]>>[] = [];
  const drain = async () => {
    for (let i = 0; i < 40; i++) await Promise.resolve();
  };
  const deadlines = { response: 1000, preparation: 300, receipt: 200, feedback: 400, write: 200 };
  afterEach(async () => {
    handles.splice(0).forEach((h) => h.dispose());
    await Promise.all(clients.splice(0).map((c) => c.jsPsych.multiplayer.disconnect()));
    jest.useRealTimers();
  });
  async function paired(overrides: Record<string, any> = {}, feedbackTimerDelay = 0) {
    const hub = new MemoryHub();
    const m = await hub.join("m"),
      d = await hub.join("d");
    clients.push(m, d);
    jest.useFakeTimers();
    const me = display(),
      de = display();
    const mr: Record<string, any>[] = [],
      dr: Record<string, any>[] = [];
    const factory = (context: any) => {
      const handle = createRoundCoordinator(context.multiplayer, {
        ...context,
        deadlines,
        diagnostics: overrides.coordination_diagnostics === true,
      });
      handles.push(handle);
      return handle;
    };
    const start = (
      client: typeof m,
      el: HTMLElement,
      rows: typeof mr,
      role: string,
      extra: any = {},
    ) =>
      run(
        {
          multiplayer: client.jsPsych.multiplayer,
          finishTrial: (row: any) => rows.push(row),
          pluginAPI: {
            setTimeout: (fn: any, ms: number) => setTimeout(fn, ms + feedbackTimerDelay),
          },
        },
        el,
        {
          ...base,
          round_coordinator: factory,
          role,
          partner_id: role === "matcher" ? "d" : "m",
          ...overrides,
          ...extra,
        },
      );
    start(m, me, mr, "matcher");
    return {
      hub,
      m,
      d,
      me,
      de,
      mr,
      dr,
      startDirector: (extra = {}) => start(d, de, dr, "director", extra),
      advance: async (ms: number) => {
        await drain();
        await jest.advanceTimersByTimeAsync(ms);
        await drain();
      },
      drain,
    };
  }
  test("preparation gates synthetic clicks/chat; native scoring and message gate remain", async () => {
    const p = await paired({
      require_message_before_response: true,
      selection_timeout: 10,
      round_timeout: 20,
    });
    clickCell(p.me, "b");
    sendChat(p.me, "too early");
    await p.advance(100);
    expect(p.mr).toHaveLength(0);
    expect(p.m.jsPsych.multiplayer.get("m")?.chat).toBeUndefined();
    p.startDirector();
    await p.drain();
    clickCell(p.me, "b");
    await p.drain();
    expect(p.mr).toHaveLength(0);
    sendChat(p.de, "choose b");
    await p.drain();
    clickCell(p.me, "b");
    await p.drain();
    expect(p.mr).toHaveLength(1);
    expect(p.dr).toHaveLength(1);
    expect(p.mr[0]).toMatchObject({
      correct: true,
      assignment: "b",
      multiplayer_outcome: "completed",
      coordination_failure: null,
    });
    expect(p.dr[0].coordination_result).toEqual(p.mr[0].coordination_result);
    expect(p.mr[0].coordination_local_submission.assignment).toEqual({ 1: "b" });
    expect(p.m.jsPsych.multiplayer.get("m")?.submission).toBeUndefined();
  });
  test.each(["b", "a"])(
    "scores %s through the normal feedback implementation and holds finishTrial",
    async (choice) => {
      const p = await paired({ feedback: true, feedback_duration: 100 });
      p.startDirector({ feedback_duration: 300 });
      await p.drain();
      clickCell(p.me, choice);
      await p.drain();
      expect(feedbackText(p.me)).toContain(choice === "b" ? "Correct" : "Incorrect");
      await p.advance(100);
      expect(p.mr).toHaveLength(0);
      expect(p.dr).toHaveLength(0);
      await p.advance(200);
      expect(p.mr).toHaveLength(1);
      expect(p.dr).toHaveLength(1);
      expect(p.mr[0].correct).toBe(choice === "b");
      expect(p.dr[0].correct).toBe(choice === "b");
      expect(p.mr[0].coordination_result).toEqual(p.dr[0].coordination_result);
    },
  );
  test("ordinary timeout enters normal feedback; next index creates a distinct round", async () => {
    const p = await paired({
      feedback: true,
      feedback_duration: 100,
      selection_timeout: 10,
      round_timeout: 20,
    });
    p.startDirector();
    await p.drain();
    await p.advance(1000);
    expect(feedbackText(p.me)).toContain("time ran out");
    expect(p.mr).toHaveLength(0);
    await p.advance(100);
    expect(p.mr[0].multiplayer_outcome).toBe("timeout");
    expect(p.mr[0].coordination_result).toEqual(p.dr[0].coordination_result);
    p.startDirector({ round: 1 });
    await p.drain();
    expect(handles.at(-1)!.state.phase).toBe("preparing");
  });
  test("missing readiness saves an interrupted row without behavioral timeout", async () => {
    const p = await paired();
    await p.advance(300);
    expect(p.mr[0]).toMatchObject({
      multiplayer_outcome: "connection_lost",
      assignment: null,
      coordination_result: null,
      coordination_failure: { reason: "readiness_timeout" },
    });
    expect(p.me.inert).toBe(false);
  });
  test("cancellation retains its cause and runs cleanup immediately", async () => {
    const p = await paired();
    p.startDirector();
    await p.drain();
    handles[0].abort();
    await p.drain();
    expect(p.mr[0]).toMatchObject({
      multiplayer_outcome: "cancelled",
      coordination_failure: { reason: "cancelled" },
    });
    clickCell(p.me, "b");
    await p.advance(2000);
    expect(p.mr).toHaveLength(1);
  });
  test("feedback acknowledgment failure preserves the accepted choice and scoring", async () => {
    const p = await paired({ feedback: true, feedback_duration: 100 });
    p.startDirector({ feedback_duration: 2000 });
    await p.drain();
    clickCell(p.me, "b");
    await p.drain();
    await p.advance(600);
    expect(p.mr[0]).toMatchObject({
      correct: true,
      assignment: "b",
      multiplayer_outcome: "completed",
      coordination_result: { kind: "selection" },
      coordination_failure: { reason: "feedback_ack_timeout" },
    });
    expect(p.dr[0].coordination_result).toEqual(p.mr[0].coordination_result);
  });
  test("real jsPsych parameter pipeline preserves factory and callback functions", async () => {
    const hub = new MemoryHub();
    const joined = await hub.join("m");
    clients.push(joined);
    const observed = jest.fn();
    const factory = jest.fn((context: any) => {
      const handle = createRoundCoordinator(context.multiplayer, { ...context, deadlines });
      handles.push(handle);
      return handle;
    });
    const timeline = await startTimeline(
      [
        {
          type: MultiplayerReferenceGamePlugin,
          stimuli: STIMULI4,
          targets: ["b"],
          role: "matcher",
          partner_id: "d",
          round: 0,
          round_coordinator: factory,
          on_round_state: observed,
          feedback: false,
        },
      ],
      joined.jsPsych,
    );
    expect(factory).toHaveBeenCalledTimes(1);
    expect(observed).toHaveBeenCalled();
    handles[0].abort();
    await timeline.expectFinished();
    expect(timeline.getData().values()[0].multiplayer_outcome).toBe("cancelled");
  });
  test("timeout diagnostics capture visibility, timer firing and both local acknowledgment requests", async () => {
    const p = await paired({
      feedback: true,
      feedback_duration: 100,
      coordination_diagnostics: true,
    });
    p.startDirector();
    await p.drain();
    const visibility = jest.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await p.advance(1100);
    for (const row of [p.mr[0], p.dr[0]]) {
      expect(row.coordination_failure).toBeNull();
      const diag = row.coordination_diagnostics;
      expect(diag.events.find((e: any) => e.event === "visibilitychange").detail.visibility).toBe(
        "hidden",
      );
      expect(diag.events.find((e: any) => e.event === "feedback_timer_fired").detail).toMatchObject(
        { elapsed: 100, lateBy: 0 },
      );
      expect(diag.events.some((e: any) => e.event === "result_ack_requested")).toBe(true);
      expect(diag.events.some((e: any) => e.event === "feedback_ack_requested")).toBe(true);
      expect(diag.feedbackFinished).toBe(true);
      expect(
        diag.coordinator.events.some(
          (e: any) => e.event === "ack_accepted" && e.detail.stage === "feedback",
        ),
      ).toBe(true);
    }
    visibility.mockRestore();
  });
  test("delayed feedback callback leaves a scheduled-but-unfired diagnostic and preserves timeout", async () => {
    const p = await paired(
      { feedback: true, feedback_duration: 100, coordination_diagnostics: true },
      1000,
    );
    p.startDirector();
    await p.drain();
    await p.advance(1600);
    const diag = p.mr[0].coordination_diagnostics;
    expect(p.mr[0].coordination_result.kind).toBe("timeout");
    expect(p.mr[0].coordination_failure.reason).toBe("feedback_ack_timeout");
    expect(diag.feedbackScheduledAt).toBe(1000);
    expect(diag.feedbackFiredAt).toBeNull();
    expect(diag.feedbackFinished).toBe(false);
    expect(diag.events.some((e: any) => e.event === "feedback_timer_scheduled")).toBe(true);
    expect(diag.events.some((e: any) => e.event === "feedback_timer_fired")).toBe(false);
    expect(diag.events.find((e: any) => e.event === "feedback_timer_cleared").detail.elapsed).toBe(
      600,
    );
    await p.advance(1000);
    expect(p.mr).toHaveLength(1);
    expect(p.dr).toHaveLength(1);
  });
  test("plugin diagnostics remain bounded and are absent by default", async () => {
    const p = await paired({ coordination_diagnostics: true });
    p.startDirector();
    await p.drain();
    for (let i = 0; i < 150; i++) document.dispatchEvent(new Event("visibilitychange"));
    clickCell(p.me, "b");
    await p.drain();
    expect(p.mr[0].coordination_diagnostics.events).toHaveLength(128);
    expect(p.mr[0].coordination_diagnostics.droppedEvents).toBeGreaterThan(0);
    const q = await paired();
    q.startDirector();
    await q.drain();
    clickCell(q.me, "b");
    await q.drain();
    expect(q.mr[0]).not.toHaveProperty("coordination_diagnostics");
  });
});

describe("multiplayer-reference-game: single-target (sequential) click task", () => {
  it("trial() is synchronous (returns undefined) so jsPsych waits for finishTrial", async () => {
    const { jsPsych } = makeJsPsych(await makeApi("matcher"));
    expect(run(jsPsych, display(), { ...base })).toBeUndefined();
  });

  it("the matcher clicking the target records a correct submission and ends", async () => {
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, { ...base, partner_id: "director" });
    clickCell(el, "b"); // auto-submits (k=1)

    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({
      role: "matcher",
      assignment: "b",
      n_correct: 1,
      n_targets: 1,
      accuracy: 1,
      correct: true,
      multiplayer_outcome: "completed",
    });
    expect(finished[0].rt).toEqual(expect.any(Number));
  });

  it("require_message_before_response blocks the matcher until the DIRECTOR has messaged", async () => {
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      partner_id: "director",
      require_message_before_response: true,
      save_interaction_history: true,
    });

    // No director message yet: the click is ignored (no submission) and a hint is shown.
    clickCell(el, "b");
    expect(finished).toHaveLength(0);
    expect(el.querySelector(`.${P}-gate-hint`)).not.toBeNull();

    // The matcher's OWN message must not open the gate — only the director's counts.
    api.pushAs("matcher", {
      chat: [{ senderId: "matcher", seq: 0, text: "which one?", ts: 1 }],
    });
    clickCell(el, "b");
    expect(finished).toHaveLength(0);

    // Director speaks → gate opens, hint clears, and the next click submits normally.
    api.pushAs("director", {
      joinedAt: 1,
      chat: [{ senderId: "director", seq: 0, text: "the star shape", ts: 5 }],
    });
    expect(el.querySelector(`.${P}-gate-hint`)).toBeNull();
    clickCell(el, "b");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ correct: true, multiplayer_outcome: "completed" });
    // The two blocked clicks are logged as gated_click events before the final assign.
    const actions = finished[0].interaction_history.map((e: any) => e.action);
    expect(actions).toEqual(["gated_click", "gated_click", "assign"]);
  });

  it("with chat_persists, a prior round's message does NOT pre-open the gate", async () => {
    const api = await makeApi("matcher");
    // chat_persists shares one log across rounds; seed it with the previous round's director message.
    api.pushAs("director", {
      joinedAt: 1,
      reference_game_chat: [
        { senderId: "director", seq: 0, text: "round-0 desc", ts: 1, round: 0 },
      ],
    });
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      partner_id: "director",
      require_message_before_response: true,
      chat_persists: true,
      round: 1,
    });

    // The carried-over message must not count for this new round — the click is still gated.
    clickCell(el, "b");
    expect(finished).toHaveLength(0);

    // A fresh director message THIS round opens the gate.
    api.pushAs("director", {
      joinedAt: 1,
      reference_game_chat: [
        { senderId: "director", seq: 0, text: "round-0 desc", ts: 1, round: 0 },
        { senderId: "director", seq: 1, text: "this round's target", ts: 9, round: 1 },
      ],
    });
    clickCell(el, "b");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ multiplayer_outcome: "completed" });
  });

  it("with chat_persists, THIS round's message already in the log DOES open the gate", async () => {
    const api = await makeApi("matcher");
    // The two clients do not enter a round together (e.g. a Continue button advances each side
    // independently), so the director can describe round 1 before the matcher's round-1 trial is
    // even constructed. That message must still count — keying off "what was already in the log"
    // instead of the stamped round left the matcher gated until the director spoke a second time.
    api.pushAs("director", {
      joinedAt: 1,
      reference_game_chat: [
        { senderId: "director", seq: 0, text: "round-0 desc", ts: 1, round: 0 },
        { senderId: "director", seq: 1, text: "round-1 desc", ts: 9, round: 1 },
      ],
    });
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      partner_id: "director",
      require_message_before_response: true,
      chat_persists: true,
      round: 1,
    });

    clickCell(el, "b");
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ multiplayer_outcome: "completed" });
  });

  it("a NON-partner participant's message does not open the gate", async () => {
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      partner_id: "director",
      require_message_before_response: true,
    });

    // A third slot (spectator, or a leftover session) chatting must not count as the director's
    // referring expression.
    api.pushAs("spectator", {
      chat: [{ senderId: "spectator", seq: 0, text: "hello?", ts: 2 }],
    });
    clickCell(el, "b");
    expect(finished).toHaveLength(0);

    api.pushAs("director", {
      joinedAt: 1,
      chat: [{ senderId: "director", seq: 0, text: "the star shape", ts: 5 }],
    });
    clickCell(el, "b");
    expect(finished).toHaveLength(1);
  });

  it("require_message_before_response is inert when chat_enabled is false", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      partner_id: "director",
      require_message_before_response: true,
      chat_enabled: false,
    });

    // Gating with no channel to message on would deadlock the matcher, so the flag is skipped.
    clickCell(el, "b");
    expect(finished).toHaveLength(1);
    expect(el.querySelector(`.${P}-gate-hint`)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("require_message_before_response"));
    warn.mockRestore();
  });

  it("clicking a distractor records an incorrect submission", async () => {
    const api = await makeApi("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, { ...base, partner_id: "director" });
    clickCell(el, "a");

    expect(finished[0]).toMatchObject({ correct: false, n_correct: 0, assignment: "a" });
  });

  it("only the director sees the target highlighted before feedback", async () => {
    const dirApi = await makeApi("director");
    const dirEl = display();
    run(makeJsPsych(dirApi).jsPsych, dirEl, { ...base, role: "director", partner_id: "matcher" });
    expect(cell(dirEl, "b").classList.contains("is-target")).toBe(true);

    const matApi = await makeApi("matcher");
    const matEl = display();
    run(makeJsPsych(matApi).jsPsych, matEl, { ...base, role: "matcher", partner_id: "director" });
    expect(cell(matEl, "b").classList.contains("is-target")).toBe(false);
  });

  it("the director reaches feedback when the matcher's submission arrives", async () => {
    const api = await makeApi("director");
    const { jsPsych } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      role: "director",
      partner_id: "matcher",
      feedback: true,
      feedback_duration: null, // Continue button, so it stays up for inspection
    });
    api.pushAs("matcher", {
      submission: { assignment: { 1: "b" }, rt: 300, n_correct: 1, n_targets: 1 },
    });

    expect(feedbackText(el)).toMatch(/correct/i);
    expect(cell(el, "b").classList.contains("is-correct")).toBe(true);
  });

  it("preserves unrelated keys in the matcher's own slot when submitting", async () => {
    const api = await makeApi("matcher");
    api.pushAs("matcher", { joinedAt: 42 }); // pre-existing data
    const { jsPsych } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, { ...base, partner_id: "director" });
    clickCell(el, "b");

    expect(api.getAll().matcher.joinedAt).toBe(42);
    expect((api.getAll().matcher.submission as any).assignment).toEqual({ 1: "b" });
  });

  it("tears down the subscription on finish (no leak)", async () => {
    const api = await makeApi("matcher");
    const { jsPsych } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, { ...base, partner_id: "director" });
    clickCell(el, "b");
    const rendered = el.innerHTML;

    // Nothing reacts to later updates: no re-render, and no second finish
    api.pushAs("director", {
      chat: [{ senderId: "director", seq: 0, text: "late", ts: 5 }],
    });
    expect(el.innerHTML).toBe(rendered);
  });
});

describe("multiplayer-reference-game: multi-target (full-board) assign task", () => {
  const stim = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("shows numbered slots, enables Submit only when complete, and scores an ordered match", async () => {
    const api = await makeApi("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      stimuli: stim,
      targets: ["c", "a", "b"],
      partner_id: "director",
    });

    // Three slots exist; Submit starts disabled.
    expect(el.querySelectorAll(`.${P}-slot`)).toHaveLength(3);
    expect(submitBtn(el).disabled).toBe(true);

    clickCell(el, "c"); // slot 1 (active), auto-advances
    clickCell(el, "a"); // slot 2
    expect(submitBtn(el).disabled).toBe(true); // still one empty slot
    clickCell(el, "b"); // slot 3
    expect(submitBtn(el).disabled).toBe(false);

    submitBtn(el).dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(finished[0]).toMatchObject({
      assignment: { 1: "c", 2: "a", 3: "b" },
      n_correct: 3,
      n_targets: 3,
      correct: true,
    });
  });

  it("scores a partial ordered match", async () => {
    const api = await makeApi("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, { ...base, stimuli: stim, targets: ["c", "a", "b"], partner_id: "director" });
    clickSlot(el, 1);
    clickCell(el, "c"); // slot 1 correct
    clickSlot(el, 2);
    clickCell(el, "b"); // slot 2 should be "a" — wrong
    clickSlot(el, 3);
    clickCell(el, "a"); // slot 3 should be "b" — wrong
    submitBtn(el).dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(finished[0]).toMatchObject({ n_correct: 1, correct: false });
  });

  it("unordered scoring counts set membership regardless of slot order", async () => {
    const api = await makeApi("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      stimuli: STIMULI4,
      targets: ["a", "b"],
      ordered: false,
      partner_id: "director",
    });
    clickCell(el, "b"); // slot 1
    clickCell(el, "a"); // slot 2
    submitBtn(el).dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(finished[0]).toMatchObject({ n_correct: 2, correct: true });
  });

  it("score_function replaces the scoring preset", async () => {
    const api = await makeApi("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      stimuli: STIMULI4,
      targets: ["a", "b"],
      ordered: false,
      partner_id: "director",
      score_function: (assignment: Record<string, string>) => Object.keys(assignment).length - 1,
    });
    clickCell(el, "b");
    clickCell(el, "a");
    submitBtn(el).dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(finished[0]).toMatchObject({ n_correct: 1 });
  });

  it("a scoring value that isn't a preset points to score_function", async () => {
    const { jsPsych } = makeJsPsych(await makeApi("matcher"));
    expect(() => run(jsPsych, display(), { ...base, scoring: "per_target" })).toThrow(
      /score_function/,
    );
  });

  it("prompt can give each role its own instructions", async () => {
    const { jsPsych } = makeJsPsych(await makeApi("matcher"));
    const el = display();
    run(jsPsych, el, {
      ...base,
      partner_id: "director",
      prompt: { director: "Describe the target.", matcher: "Pick the target." },
    });
    expect(el.textContent).toContain("Pick the target.");
    expect(el.textContent).not.toContain("Describe the target.");
  });

  it("records the pre-submit interaction history when enabled", async () => {
    const api = await makeApi("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, {
      ...base,
      stimuli: stim,
      targets: ["c", "a", "b"],
      partner_id: "director",
      save_interaction_history: true,
    });
    clickCell(el, "c");
    clickCell(el, "a");
    clickCell(el, "b");
    submitBtn(el).dispatchEvent(new MouseEvent("click", { bubbles: true }));

    const hist = finished[0].interaction_history as any[];
    expect(hist.length).toBeGreaterThanOrEqual(3);
    expect(hist[0]).toMatchObject({ action: "assign", slot: 1, object_id: "c" });
    expect(hist[0].t).toEqual(expect.any(Number));
  });
});

describe("multiplayer-reference-game: chat, timeout, and the real pipeline", () => {
  it("renders and merges the partner's chat messages", async () => {
    const api = await makeApi("matcher");
    const { jsPsych } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, { ...base, partner_id: "director" });
    api.pushAs("director", {
      chat: [{ senderId: "director", seq: 0, text: "the star shape", ts: 5 }],
    });

    const rows = [...el.querySelectorAll(`.${P}-chat-message`)].map((r) => [
      (r.querySelector(`.${P}-chat-sender`) as HTMLElement).textContent,
      (r.querySelector(`.${P}-chat-text`) as HTMLElement).textContent,
    ]);
    expect(rows).toEqual([["Director", "the star shape"]]);
  });

  it("escapes chat text (never parses it as HTML)", async () => {
    const api = await makeApi("matcher");
    const { jsPsych } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, { ...base, partner_id: "director" });
    const input = el.querySelector(`.${P}-chat-input`) as HTMLInputElement;
    input.value = "<img src=x onerror=alert(1)>";
    (el.querySelector(`.${P}-chat-form`) as HTMLFormElement).dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await flush();

    expect(el.querySelector(`.${P}-chat-log img`)).toBeNull();
  });

  it("does not lose a chat message when two sends happen back to back", async () => {
    const api = await makeApi("matcher");
    const { jsPsych } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, { ...base, partner_id: "director" });
    sendChat(el, "first");
    sendChat(el, "second");

    const mine = api.getAll().matcher.chat as any[];
    expect(mine.map((m) => m.text)).toEqual(["first", "second"]);
  });

  it("submitting keeps a just-sent chat message (update merges, push would have replaced)", async () => {
    // Submitting writes only the submission key with `update`, so the chat key written just before
    // it survives.
    const api = await makeApi("matcher");
    const { jsPsych } = makeJsPsych(api);
    const el = display();

    run(jsPsych, el, { ...base, partner_id: "director" });
    sendChat(el, "is it the star?");
    clickCell(el, "b"); // single target → submits immediately

    const slot = api.getAll().matcher;
    expect((slot.chat as any[]).map((m) => m.text)).toEqual(["is it the star?"]);
    expect((slot.submission as any).assignment).toEqual({ 1: "b" });
  });

  it("throws a clear error when participantId is null (adapter not connected yet)", () => {
    expect(() => run(initJsPsych(), display(), { ...base })).toThrow(/participantId/);
  });

  it("throws a clear error on a jsPsych without the multiplayer module", () => {
    expect(() => run({}, display(), { ...base })).toThrow(
      /needs a version of jsPsych with the multiplayer API/,
    );
  });

  it("submits the current (partial) assignment on selection_timeout", async () => {
    jest.useFakeTimers();
    try {
      const api = await makeApi("matcher");
      const { jsPsych, finished } = makeJsPsych(api);
      const el = display();

      run(jsPsych, el, { ...base, partner_id: "director", selection_timeout: 40 });
      expect(finished).toHaveLength(0);
      jest.advanceTimersByTime(40);

      expect(finished).toHaveLength(1);
      expect(finished[0]).toMatchObject({
        multiplayer_outcome: "timeout",
        assignment: null,
        correct: false,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("throws a clear error when role is not director/matcher", async () => {
    const { jsPsych } = makeJsPsych(await makeApi("x"));
    expect(() => run(jsPsych, display(), { ...base, role: "spectator" })).toThrow(/role/i);
  });

  it("runs through the real jsPsych parameter pipeline (startTimeline smoke test)", async () => {
    const hub = new MemoryHub();
    const { jsPsych } = await hub.join("me");

    const { displayElement, expectFinished, getData } = await startTimeline(
      [
        {
          type: MultiplayerReferenceGamePlugin,
          stimuli: STIMULI4,
          targets: ["c"],
          role: "matcher",
          round: 0,
          chat_autofocus: () => true,
          feedback: false,
        },
      ],
      jsPsych,
    );

    expect(document.activeElement).toBe(displayElement.querySelector(`.${P}-chat-input`));
    clickCell(displayElement, "c");
    await expectFinished();

    const data = getData().values()[0];
    expect(data).toMatchObject({ role: "matcher", assignment: "c", correct: true, n_targets: 1 });
    expect(data.multiplayer_outcome).toBe("completed");
  });

  it("keeps each round's submission in its own trial, and sums the running score from the data", async () => {
    const hub = new MemoryHub();
    const { jsPsych } = await hub.join("me");
    const round = {
      type: MultiplayerReferenceGamePlugin,
      stimuli: STIMULI4,
      targets: ["c"],
      role: "matcher",
      round: jsPsych.timelineVariable("round"),
      feedback: true,
      feedback_duration: null,
      show_running_score: true,
    };

    const { displayElement, expectFinished, getData } = await startTimeline(
      [{ timeline: [round], timeline_variables: [{ round: 0 }, { round: 1 }, { round: 2 }] }],
      jsPsych,
    );
    const texts: string[] = [];
    for (const pick of ["c", "a", "c"]) {
      // A new round starts with no submission, so it doesn't jump straight to feedback
      expect(displayElement.querySelector(`.${P}-continue`)).toBeNull();
      clickCell(displayElement, pick);
      texts.push(feedbackText(displayElement));
      (displayElement.querySelector(`.${P}-continue`) as HTMLButtonElement).click();
      await flush();
    }
    await expectFinished();

    expect(texts.map((t) => t.match(/total so far: (\d+)/)![1])).toEqual(["1", "1", "2"]);
    expect(
      getData()
        .values()
        .map((d: any) => d.correct),
    ).toEqual([true, false, true]);
  });

  it("keeps the chat log across rounds only with chat_persists", async () => {
    const hub = new MemoryHub();
    const { jsPsych } = await hub.join("me");
    const rounds = (chat_persists: boolean) => ({
      timeline: [
        {
          type: MultiplayerReferenceGamePlugin,
          stimuli: STIMULI4,
          targets: ["c"],
          role: "matcher",
          round: jsPsych.timelineVariable("round"),
          feedback: false,
          chat_persists,
        },
      ],
      timeline_variables: [{ round: 0 }, { round: 1 }],
    });

    const { displayElement, expectFinished, getData } = await startTimeline(
      [rounds(false), rounds(true)],
      jsPsych,
    );
    for (let i = 0; i < 4; i++) {
      sendChat(displayElement, `message ${i}`);
      clickCell(displayElement, "c");
      await flush();
    }
    await expectFinished();

    expect(
      getData()
        .values()
        .map((d: any) => d.message_count),
    ).toEqual([1, 1, 1, 2]);
  });
});

describe("multiplayer-reference-game: review-fix regressions", () => {
  it("throws a clear error for disjoint scramble mode with a single stimulus", async () => {
    const { jsPsych } = makeJsPsych(await makeApi("x"));
    expect(() =>
      run(jsPsych, display(), {
        ...base,
        stimuli: [{ id: "a" }],
        targets: ["a"],
        scramble_mode: "disjoint",
      }),
    ).toThrow(/disjoint.*at least 2 stimuli/i);
  });

  it("fails loudly when this round already holds a submitted assignment (stale-replay guard)", async () => {
    // Rounds that share a multiplayer_scope see the previous round's submission; running again must
    // throw rather than silently replay it into feedback.
    const api = await makeApi("matcher");
    api.pushAs("matcher", {
      submission: { assignment: { 1: "b" }, rt: 100, n_correct: 1, n_targets: 1 },
    });
    const { jsPsych } = makeJsPsych(api);
    expect(() => run(jsPsych, display(), { ...base, partner_id: "director" })).toThrow(
      /multiplayer_scope/i,
    );
  });

  it("throws when `round` is missing (round is required)", async () => {
    const { round, ...noRound } = base;
    const { jsPsych } = makeJsPsych(await makeApi("matcher"));
    expect(() => run(jsPsych, display(), { ...noRound, partner_id: "director" })).toThrow(/round/i);
  });

  it("warns when there is no bounded end path (no round_timeout or selection_timeout)", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      run(makeJsPsych(await makeApi("director")).jsPsych, display(), {
        ...base,
        role: "director",
        partner_id: "matcher",
      });
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/round_timeout/));
    } finally {
      warn.mockRestore();
    }
  });

  it("does NOT warn about the end path once round_timeout is set", async () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
    try {
      run(makeJsPsych(await makeApi("director")).jsPsych, display(), {
        ...base,
        role: "director",
        partner_id: "matcher",
        round_timeout: 5000,
      });
      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/no .round_timeout/));
    } finally {
      warn.mockRestore();
    }
  });

  it("throws instead of guessing when partner auto-detect is ambiguous (>1 other participant)", async () => {
    const api = await makeApi("director");
    api.pushAs("matcherA", { joinedAt: 1 });
    api.pushAs("matcherB", { joinedAt: 2 });
    const { jsPsych } = makeJsPsych(api);
    // base.partner_id is null → auto-detect, which must fail clearly rather than pick one.
    expect(() => run(jsPsych, display(), { ...base, role: "director" })).toThrow(/partner_id/i);
  });

  it("auto-detects the partner when exactly one other participant is present", async () => {
    const api = await makeApi("director");
    api.pushAs("matcher", { joinedAt: 1 });
    const { jsPsych } = makeJsPsych(api);
    // Exactly one other participant → no throw; the single peer is taken as the partner.
    expect(() => run(jsPsych, display(), { ...base, role: "director" })).not.toThrow();
  });

  it("keeps the outcome 'completed' when a Continue button only advances feedback", async () => {
    const api = await makeApi("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      partner_id: "director",
      feedback: true,
      feedback_duration: null, // Continue button
    });
    clickCell(el, "b"); // submit
    (el.querySelector(`.${P}-continue`) as HTMLButtonElement).dispatchEvent(
      new MouseEvent("click", { bubbles: true }),
    );
    expect(finished[0].multiplayer_outcome).toBe("completed");
  });

  it("shows both the correct target order and the matcher's slot at feedback without clobbering", async () => {
    const api = await makeApi("director");
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    const stim = [{ id: "a" }, { id: "b" }, { id: "c" }];
    run(jsPsych, el, {
      ...base,
      stimuli: stim,
      targets: ["c", "a", "b"], // "c" belongs in order-slot 1
      role: "director",
      partner_id: "matcher",
      feedback: true,
      feedback_duration: null,
    });
    // Matcher mis-placed "c" into slot 2.
    api.pushAs("matcher", {
      submission: { assignment: { 2: "c" }, rt: 100, n_correct: 0, n_targets: 3 },
    });
    const c = cell(el, "c");
    const badge = c.querySelector(`.${P}-badge`) as HTMLElement;
    const mark = c.querySelector(`.${P}-mark`) as HTMLElement;
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("1"); // correct target order still shown
    expect(mark.hidden).toBe(false);
    expect(mark.textContent).toBe("2"); // matcher's (wrong) slot also shown
    expect(mark.classList.contains("is-wrong")).toBe(true);
  });
});

describe("multiplayer-reference-game: presence and the session closing", () => {
  it("ends with outcome 'participant_left' when the partner leaves before feedback", async () => {
    const api = await makeApi("director", { dropoutTimeout: 1 });
    const matcher = await api.hub.join("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    run(jsPsych, display(), { ...base, role: "director" });

    await matcher.jsPsych.multiplayer.disconnect();
    await sleep(5);

    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({
      multiplayer_outcome: "participant_left",
      left_participant: "matcher",
      assignment: null,
    });
    expect(finished[0]).not.toHaveProperty("ended_by");
    expect(finished[0]).not.toHaveProperty("partner_left");
  });

  it("doesn't end when end_on_participant_left is false", async () => {
    const api = await makeApi("director", { dropoutTimeout: 1 });
    const matcher = await api.hub.join("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    run(jsPsych, display(), { ...base, role: "director", end_on_participant_left: false });

    await matcher.jsPsych.multiplayer.disconnect();
    await sleep(5);
    expect(finished).toHaveLength(0);
  });

  it("scores a submission that arrived before the partner left", async () => {
    const api = await makeApi("director", { dropoutTimeout: 1 });
    const matcher = await api.hub.join("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    run(jsPsych, display(), { ...base, role: "director", partner_id: "matcher" });

    await matcher.jsPsych.multiplayer.update({
      submission: { assignment: { 1: "b" }, rt: 10, n_correct: 1, n_targets: 1 },
    });
    await matcher.jsPsych.multiplayer.disconnect();
    await sleep(5);

    expect(finished[0]).toMatchObject({
      multiplayer_outcome: "completed",
      correct: true,
      left_participant: null,
    });
  });

  it("finishes feedback normally if the partner leaves during it", async () => {
    const api = await makeApi("matcher", { dropoutTimeout: 1 });
    const director = await api.hub.join("director");
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, { ...base, feedback: true, feedback_duration: null });

    clickCell(el, "b");
    await director.jsPsych.multiplayer.disconnect();
    await sleep(5);
    expect(finished).toHaveLength(0);

    (el.querySelector(`.${P}-continue`) as HTMLButtonElement).click();
    expect(finished[0]).toMatchObject({ multiplayer_outcome: "completed", left_participant: null });
  });

  it("auto-detect ignores participants who left", async () => {
    const api = await makeApi("matcher", { dropoutTimeout: 1 });
    const old = await api.hub.join("old-partner");
    await old.jsPsych.multiplayer.update({ joinedAt: 1 });
    await old.jsPsych.multiplayer.disconnect();
    await sleep(5);
    await api.hub.join("director");

    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, { ...base, feedback: false, save_orders: true });
    clickCell(el, "b");

    expect(finished[0].partner_order).not.toBeNull();
  });

  it("ends with outcome 'connection_lost' when the session closes", async () => {
    const api = await makeApi("director");
    await api.hub.join("matcher");
    const { jsPsych, finished } = makeJsPsych(api);
    run(jsPsych, display(), { ...base, role: "director", save_orders: true });

    api.connection.options.onStatus("closed");
    await flush();

    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ multiplayer_outcome: "connection_lost" });
    // Shared randomness keeps working after the session closes
    expect(finished[0].partner_order).toHaveLength(STIMULI4.length);
  });

  it("ends as cancelled when the experiment calls disconnect() mid-trial", async () => {
    const api = await makeApi("director");
    const { jsPsych, finished } = makeJsPsych(api);
    run(jsPsych, display(), { ...base, role: "director", partner_id: "matcher" });
    await api.multiplayer.disconnect();
    await flush();
    expect(finished).toHaveLength(1);
    expect(finished[0].multiplayer_outcome).toBe("cancelled");
  });

  it("saves a modifiable copy of the group with save_group", async () => {
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, { ...base, save_group: true });
    clickCell(el, "b");

    expect(finished[0].group.director).toEqual({ joinedAt: 1 });
    expect(Object.isFrozen(finished[0].group.director)).toBe(false);
  });
});

describe("multiplayer-reference-game: role-keyed feedback_content", () => {
  // The original tangrams experiment shows each role ONE thing at feedback: the director sees the
  // object the matcher clicked, the matcher sees the true target (game.client.js 's.feedback').
  const roleKeyed = {
    director: { reveal_target: false, show_score: false, show_partner_choice: true },
    matcher: { reveal_target: true, show_score: false, show_partner_choice: false },
  };
  // target is "b" in `base`; have the matcher click "c" so target and choice are different cells.
  const wrongSubmission = {
    submission: { assignment: { 1: "c" }, rt: 300, n_correct: 0, n_targets: 1 },
  };

  it("shows the director the matcher's choice and NOT the target", async () => {
    const api = await makeApi("director");
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      role: "director",
      partner_id: "matcher",
      reveal_target_to: "none", // isolate feedback from the pre-feedback director hint
      feedback: true,
      feedback_content: roleKeyed,
      feedback_duration: null,
    });
    api.pushAs("matcher", wrongSubmission);

    expect(cell(el, "c").classList.contains("is-wrong")).toBe(true); // the click
    expect(cell(el, "b").classList.contains("is-target")).toBe(false); // target stays hidden
    expect(feedbackText(el)).toBe(""); // no score line
  });

  it("shows the matcher the target and NOT their own choice", async () => {
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      partner_id: "director",
      feedback: true,
      feedback_content: roleKeyed,
      feedback_duration: null,
    });
    api.pushAs("director", {
      [`chat`]: [{ id: "director#0", senderId: "director", seq: 0, text: "hi", ts: 1, round: 0 }],
    });
    clickCell(el, "c");

    expect(cell(el, "b").classList.contains("is-target")).toBe(true); // the true target
    expect(cell(el, "c").classList.contains("is-wrong")).toBe(false); // own choice not marked
    expect(feedbackText(el)).toBe("");
  });

  it("a flat feedback_content still applies to both roles (backwards compatible)", async () => {
    const api = await makeApi("director");
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      role: "director",
      partner_id: "matcher",
      reveal_target_to: "none",
      feedback: true,
      feedback_content: { reveal_target: true, show_score: true, show_partner_choice: true },
      feedback_duration: null,
    });
    api.pushAs("matcher", wrongSubmission);

    expect(cell(el, "b").classList.contains("is-target")).toBe(true);
    expect(cell(el, "c").classList.contains("is-wrong")).toBe(true);
    expect(feedbackText(el)).toMatch(/incorrect/i);
  });

  it("fills in defaults for keys a role's object omits", async () => {
    const api = await makeApi("director");
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      role: "director",
      partner_id: "matcher",
      reveal_target_to: "none",
      feedback: true,
      feedback_content: { director: { show_score: false } }, // reveal_target/show_partner_choice default true
      feedback_duration: null,
    });
    api.pushAs("matcher", wrongSubmission);

    expect(cell(el, "b").classList.contains("is-target")).toBe(true);
    expect(cell(el, "c").classList.contains("is-wrong")).toBe(true);
    expect(feedbackText(el)).toBe("");
  });
});

describe("multiplayer-reference-game: typing indicator", () => {
  const chatInputOf = (el: HTMLElement) => el.querySelector(`.${P}-chat-input`) as HTMLInputElement;
  const type = (el: HTMLElement, text: string) => {
    const input = chatInputOf(el);
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  /** Pushes that reached the backend carrying a typing timestamp. */
  const typingPushes = (api: Api) =>
    api.connection.pushes.filter((d) => "typing_at" in (scopeData(d) ?? {}));

  it("writes a typing timestamp on input without clobbering other slot keys", async () => {
    const api = await makeApi("matcher");
    api.pushAs("matcher", { joinedAt: 1, custom: { a: 1 } });
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      typing_indicator: true,
      typing_throttle: 0,
      partner_id: "director",
    });

    type(el, "the");
    await flush();

    const slot = api.get("matcher") as Record<string, unknown>;
    expect(typeof slot["typing_at"]).toBe("number");
    expect(slot["joinedAt"]).toBe(1);
    expect(slot["custom"]).toEqual({ a: 1 });
  });

  it("throttles continuous typing", async () => {
    const api = await makeApi("matcher");
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, { ...base, typing_indicator: true, typing_throttle: 10000 });

    type(el, "a");
    type(el, "ab");
    await flush();

    expect(typingPushes(api)).toHaveLength(1);
  });

  it("emptying the input withdraws the typing mark immediately", async () => {
    const api = await makeApi("matcher");
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, { ...base, typing_indicator: true, typing_throttle: 0 });

    type(el, "the");
    await flush();
    expect(typeof (api.get("matcher") as Record<string, unknown>)["typing_at"]).toBe("number");
    type(el, "");
    await flush();
    expect((api.get("matcher") as Record<string, unknown>)["typing_at"]).toBeNull();
  });

  it("sending a message keeps the message and clears the mark", async () => {
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      typing_indicator: true,
      typing_throttle: 0,
      partner_id: "director",
    });

    // The timestamp and the message are written back to back; neither may overwrite the other.
    type(el, "the");
    const input = chatInputOf(el);
    input.value = "the star";
    (el.querySelector(`.${P}-chat-form`) as HTMLFormElement).dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await flush();

    const slot = api.get("matcher") as Record<string, unknown>;
    const messages = slot["chat"] as Array<{ text: string }>;
    expect(messages.some((m) => m.text === "the star")).toBe(true);
    expect(slot["typing_at"]).toBeNull();
  });

  it("shows the partner hint with the role label, then hides it after the TTL", async () => {
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      typing_indicator: true,
      typing_ttl: 60,
      partner_id: "director",
    });

    api.pushAs("director", { joinedAt: 1, typing_at: Date.now() });
    const hint = el.querySelector(`.${P}-typing-hint`) as HTMLElement;
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toBe("Director is typing…");

    await sleep(150);
    expect(hint.hidden).toBe(true);
  });

  it("hides the hint while the partner is away", async () => {
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, { ...base, typing_indicator: true, partner_id: "director" });

    api.pushAs("director", { joinedAt: 1, typing_at: Date.now() });
    const hint = el.querySelector(`.${P}-typing-hint`) as HTMLElement;
    expect(hint.hidden).toBe(false);

    const director = [...api.hub.connections].find((c) => c.participantId === "director")!;
    director.online = false;
    api.hub.broadcast();
    expect(api.multiplayer.presence().director).toBe("away");
    expect(hint.hidden).toBe(true);
  });

  it("uses a custom typing label verbatim when provided", async () => {
    const api = await makeApi("matcher");
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      typing_indicator: true,
      typing_label: "Partner is writing…",
      partner_id: "director",
    });

    api.pushAs("director", { joinedAt: 1, typing_at: Date.now() });
    expect((el.querySelector(`.${P}-typing-hint`) as HTMLElement).textContent).toBe(
      "Partner is writing…",
    );
  });

  it("does nothing when the indicator is off", async () => {
    const api = await makeApi("matcher");
    const { jsPsych } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, base);
    const before = api.connection.pushes.length;

    type(el, "the");
    await flush();

    expect(api.connection.pushes).toHaveLength(before);
    expect(el.querySelector(`.${P}-typing-hint`)).toBeNull();
  });

  it("trial end stops listening and typing", async () => {
    const api = await makeApi("matcher");
    api.pushAs("director", { joinedAt: 1 });
    const { jsPsych, finished } = makeJsPsych(api);
    const el = display();
    run(jsPsych, el, {
      ...base,
      typing_indicator: true,
      typing_throttle: 0,
      partner_id: "director",
    });

    // Matcher clicks the target: auto-submit (k=1) with feedback off ends the trial synchronously.
    clickCell(el, "b");
    expect(finished).toHaveLength(1);
    await flush();

    // Round data landed. The typing mark lives in the round's own data, so there's nothing to
    // withdraw for the next round.
    const slot = api.get("matcher") as Record<string, unknown>;
    expect((slot["submission"] as any).assignment).toEqual({ 1: "b" });
    // Typing after the end sends nothing further.
    const after = api.connection.pushes.length;
    type(el, "late");
    await flush();
    expect(api.connection.pushes).toHaveLength(after);
  });
});

describe("multiplayer-reference-game: arrangements come from the session", () => {
  const STIMULI8 = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}` }));

  /** Both players in one hub; returns each one's rendered order and trial data. */
  async function playRound(opts: {
    sessionId?: string;
    connect?: ConnectOptions;
    mode?: string;
    round?: number;
  }) {
    const hub = new MemoryHub();
    if (opts.sessionId) hub.sessionId = opts.sessionId;
    const players = {} as Record<
      "director" | "matcher",
      { el: HTMLElement; finished: Array<Record<string, any>> }
    >;
    for (const role of ["director", "matcher"] as const) {
      const joined = await hub.join(role, { connect: opts.connect });
      const finished: Array<Record<string, any>> = [];
      const jsPsych = {
        multiplayer: joined.jsPsych.multiplayer,
        finishTrial: (data: Record<string, any>) => finished.push(data),
        pluginAPI: { setTimeout: (cb: () => void, ms: number) => setTimeout(cb, ms) },
      };
      players[role] = { el: display(), finished };
      run(jsPsych, players[role].el, {
        ...base,
        stimuli: STIMULI8,
        targets: ["s0"],
        role,
        partner_id: role === "director" ? "matcher" : "director",
        scramble_mode: opts.mode ?? "independent",
        round: opts.round ?? 0,
        round_timeout: 60_000,
      });
    }
    const order = (el: HTMLElement) =>
      [...el.querySelectorAll(`.${P}-cell[data-object-id]`)].map((c) =>
        c.getAttribute("data-object-id"),
      );
    const rendered = { director: order(players.director.el), matcher: order(players.matcher.el) };
    expect([...rendered.director].sort()).toEqual(STIMULI8.map((s) => s.id).sort());
    clickCell(players.matcher.el, "s0");
    await flush();
    return {
      rendered,
      director: players.director.finished[0],
      matcher: players.matcher.finished[0],
    };
  }

  it("both players see the same 'shared' arrangement and agree on each other's partner_order", async () => {
    const shared = await playRound({ mode: "shared" });
    expect(shared.rendered.director).toEqual(shared.rendered.matcher);

    for (const mode of ["independent", "disjoint", "matcher_only"]) {
      const r = await playRound({ mode });
      expect(r.director.my_order).toEqual(r.rendered.director);
      expect(r.matcher.my_order).toEqual(r.rendered.matcher);
      expect(r.director.partner_order).toEqual(r.matcher.my_order);
      expect(r.matcher.partner_order).toEqual(r.director.my_order);
    }
  });

  it("different sessions get different arrangements", async () => {
    let differing = 0;
    for (let round = 0; round < 5; round++) {
      const a = await playRound({ sessionId: "group-a", mode: "shared", round });
      const b = await playRound({ sessionId: "group-b", mode: "shared", round });
      if (JSON.stringify(a.rendered.director) !== JSON.stringify(b.rendered.director)) differing++;
    }
    // 8 objects: two sessions coincide by chance with probability 1/8! per round.
    expect(differing).toBeGreaterThanOrEqual(4);
  });

  it("the randomSeed connect option makes different sessions agree", async () => {
    for (const mode of ["shared", "independent", "disjoint"]) {
      const a = await playRound({ sessionId: "group-a", connect: { randomSeed: "x" }, mode });
      const b = await playRound({ sessionId: "group-b", connect: { randomSeed: "x" }, mode });
      expect(a.rendered).toEqual(b.rendered);
    }
  });

  it("'disjoint' still puts no object in the same place for both players", async () => {
    for (let round = 0; round < 5; round++) {
      const { rendered } = await playRound({ sessionId: `g${round}`, mode: "disjoint", round });
      expect(rendered.director.some((id, i) => rendered.matcher[i] === id)).toBe(false);
    }
  });
});
