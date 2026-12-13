/* MWIS workbench.
 *
 * A solve has two halves. First the engine runs and every event it emits is
 * recorded. Then the recording is turned into a list of steps, each with a
 * plain-language caption and the exact vertices it changed, and replayed at a
 * speed the viewer controls. Steps are stored as diffs, so stepping backwards
 * is as cheap as stepping forwards.
 */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const el = {
    kind: $("kind"), nodes: $("nodes"), genBtn: $("genBtn"), pasteBtn: $("pasteBtn"),
    settingsBtn: $("settingsBtn"), settings: $("settings"),
    density: $("density"), wmax: $("wmax"), seed: $("seed"),
    stall: $("stall"), exactThreshold: $("exactThreshold"), timeLimit: $("timeLimit"), engSeed: $("engSeed"),
    status: $("status"), stopBtn: $("stopBtn"), solveBtn: $("solveBtn"),
    graphMeta: $("graphMeta"), fitBtn: $("fitBtn"), labelsBtn: $("labelsBtn"),
    player: $("player"), pFirst: $("pFirst"), pPrev: $("pPrev"), pPlay: $("pPlay"), pNext: $("pNext"),
    pLast: $("pLast"), pSlider: $("pSlider"), pPos: $("pPos"),
    plan: $("plan"), stepStage: $("stepStage"), stepText: $("stepText"), stepDetail: $("stepDetail"),
    tWeight: $("tWeight"), tChosen: $("tChosen"), tLeft: $("tLeft"),
    verdict: $("verdict"), verdictText: $("verdictText"), certifyBtn: $("certifyBtn"), certifyText: $("certifyText"),
    tabSteps: $("tab-steps"), tabRules: $("tab-rules"), tabRaw: $("tab-raw"),
    engineInfo: $("engineInfo"), themeBtn: $("themeBtn"), aboutBtn: $("aboutBtn"),
    pasteDialog: $("pasteDialog"), pasteText: $("pasteText"), aboutDialog: $("aboutDialog"),
  };

  // vertex states, shared with graph.js
  const UNDECIDED = 0, CHOSEN = 1, REMOVED = 2, FOLDED = 3, CORE = 4;

  const STAGES = [
    { id: "reduce", title: "Shrink", text: "Apply rules that are proven safe to decide vertices without any search." },
    { id: "lp", title: "LP split", text: "Solve a relaxed version of the problem to settle many vertices at once." },
    { id: "kernel", title: "Hard core", text: "Whatever is still undecided is the part that genuinely needs search." },
    { id: "solve", title: "Solve the core", text: "Each separate piece gets the strongest method that fits its size and shape." },
    { id: "unfold", title: "Rebuild", text: "Replay the folds backwards, turning merged vertices into real choices." },
    { id: "verify", title: "Verify", text: "Check the final answer against the original graph." },
  ];
  const STAGE_INDEX = Object.fromEntries(STAGES.map((s, i) => [s.id, i]));

  const RULE_NAMES = {
    R0: "Isolated vertex", R1: "Degree one, take it", R1F: "Degree one, fold",
    R2: "Heavier than its neighbours", R3: "Simplicial vertex", R4: "Domination",
    R5: "Degree-two fold", R6: "Twins", "R7-in": "LP sets to 1", "R7-out": "LP sets to 0",
    "R1-include": "Degree one, take it", "R1-fold": "Degree one, fold",
  };

  const BASE_DELAY = 1100;         // ms per step at 1×
  const MAX_MOVE_STEPS = 40;       // individual local-search moves shown per piece

  const app = {
    graph: null,
    events: [],
    steps: [],
    pos: 0,                 // number of steps applied (0 = the untouched graph)
    state: null,            // Uint8Array, current vertex states at `pos`
    weight: 0, chosen: 0, left: 0,
    playing: false, speed: 1, timer: null,
    solving: false, runId: null, unsubscribe: null,
    result: null, meta: null,
  };

  // ── helpers ──────────────────────────────────────────────────────────────
  const fmt = (n) => (n === null || n === undefined) ? "—" : String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const V = (v) => '<span class="v">v' + v + "</span>";
  const list = (vs) => {
    vs = vs || [];
    if (vs.length === 0) return "nothing";
    if (vs.length <= 4) return vs.map(V).join(", ");
    return vs.slice(0, 3).map(V).join(", ") + " and " + (vs.length - 3) + " more";
  };
  const plural = (n, one, many) => fmt(n) + " " + (n === 1 ? one : (many || one + "s"));
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function setStatus(text, state) {
    el.status.textContent = text;
    el.status.dataset.state = state || "";
  }

  function parseEngineText(text) {
    const t = text.trim().split(/\s+/).map(Number);
    let p = 0;
    const n = t[p++], m = t[p++];
    if (!Number.isInteger(n) || !Number.isInteger(m) || n < 1) throw new Error("the first line must be \"N M\"");
    const weights = [];
    for (let i = 0; i < n; i++) weights.push(t[p++]);
    if (weights.some((w) => !Number.isFinite(w))) throw new Error("expected " + n + " weights");
    const seen = new Set();
    const edges = [];
    for (let i = 0; i < m; i++) {
      const u = t[p++], v = t[p++];
      if (!(u >= 1 && u <= n && v >= 1 && v <= n)) throw new Error("edge " + (i + 1) + " is out of range");
      if (u === v) continue;
      const a = Math.min(u, v), b = Math.max(u, v), k = a * (n + 1) + b;
      if (!seen.has(k)) { seen.add(k); edges.push([a, b]); }
    }
    return { n, weights, edges, kind: "pasted", seed: 1 };
  }

  // ── turning the recorded trace into steps ────────────────────────────────
  function buildSteps(events, g) {
    const n = g.n;
    const cur = new Uint8Array(n + 1);       // state after every event so far
    const base = new Uint8Array(n + 1);      // state as of the last emitted step
    const dirty = new Set();
    const steps = [];
    const compVerts = {};
    const movesShown = {};
    const seenStage = new Set();
    let meta = {};
    let lastStage = null;

    const set = (v, s) => { if (v >= 1 && v <= n && cur[v] !== s) { cur[v] = s; dirty.add(v); } };
    const setAll = (vs, s) => { if (vs) for (const v of vs) set(v, s); };

    function emit(stage, html, detail, focus) {
      if (stage && STAGE_INDEX[stage] !== undefined && !seenStage.has(stage)) {
        seenStage.add(stage);
        const st = STAGES[STAGE_INDEX[stage]];
        steps.push({ stage, kind: "intro", html: "<b>" + st.title + ".</b> " + st.text,
                     detail: "", focus: [], changes: [] });
      }
      const changes = [];
      for (const v of dirty) {
        if (cur[v] !== base[v]) { changes.push(v, base[v], cur[v]); base[v] = cur[v]; }
      }
      dirty.clear();
      steps.push({ stage: stage || lastStage, kind: "step", html, detail: detail || "", focus: focus || [], changes });
      if (stage) lastStage = stage;
    }

    for (const ev of events) {
      switch (ev.e) {
        case "meta":
          meta = ev;
          steps.push({
            stage: null, kind: "start", focus: [], changes: [], detail: ev.msg || "",
            html: "The graph has " + plural(ev.n, "vertex", "vertices") + " and " + plural(ev.m, "edge") +
              ". The goal: choose vertices with the <b>largest total weight</b> so that <b>no two chosen " +
              "vertices are joined by an edge</b>. Here is the plan.",
          });
          break;

        case "rule": {
          const v = ev.v, u = ev.u, a = ev.a, b = ev.b;
          let html = "", focus = [v];
          if (ev.decide === "in") {
            set(v, CHOSEN);
            if (ev.rule === "R6" && u !== undefined) set(u, CHOSEN);
            setAll(ev.out, REMOVED);
          } else if (ev.decide === "out") {
            set(v, REMOVED);
          } else if (ev.decide === "fold") {
            set(v, FOLDED);
            if (ev.rule === "R5" && b !== undefined) set(b, FOLDED);
          }
          switch (ev.rule) {
            case "R0":
              html = V(v) + " has no neighbours, so nothing conflicts with it. <b>Take it.</b>";
              break;
            case "R1":
              html = V(v) + " has a single neighbour, " + V(u) + ", and is at least as heavy. Taking " + V(v) +
                " is never worse, so <b>take it</b> and drop " + V(u) + ".";
              focus = [v, u];
              break;
            case "R1F":
              html = V(v) + " has a single neighbour, " + V(u) + ", which is heavier. Either " + V(u) +
                " is taken in the end or " + V(v) + " is. <b>Fold</b> " + V(v) + " into " + V(u) +
                " and settle it during the rebuild.";
              focus = [v, u];
              break;
            case "R2":
              html = V(v) + " (weight " + fmt(ev.w) + ") outweighs all its neighbours combined (" + fmt(ev.nbsum) +
                "). <b>Take it</b>; its neighbours " + list(ev.out) + " are out.";
              focus = [v].concat(ev.out || []);
              break;
            case "R3":
              html = "Every neighbour of " + V(v) + " is joined to every other, so at most one of them could be chosen, " +
                "and " + V(v) + " is at least as heavy as each. <b>Take</b> " + V(v) + ".";
              focus = [v].concat(ev.nb || [], ev.out || []);
              break;
            case "R4":
              html = V(u) + " is next to " + V(v) + ", at least as heavy, and has no neighbour outside " + V(v) +
                "’s neighbourhood. Swapping " + V(v) + " for " + V(u) + " never hurts, so <b>remove</b> " + V(v) + ".";
              focus = [v, u];
              break;
            case "R5":
              html = V(v) + " sits between " + V(a) + " and " + V(b) + ", which are not joined. The best answer uses either " +
                V(v) + " alone or " + V(a) + " and " + V(b) + " together, so <b>merge</b> them into one vertex and decide later.";
              focus = [v, a, b];
              break;
            case "R6":
              html = V(v) + " and " + V(u) + " have exactly the same neighbours and together outweigh them. <b>Take both.</b>";
              focus = [v, u];
              break;
            default:
              html = esc(ev.name || ev.rule) + " on " + V(v) + ".";
          }
          emit("reduce", html, ev.msg, focus.filter((x) => x !== undefined));
          break;
        }

        case "lp": {
          setAll(ev.forced_in, CHOSEN);
          setAll(ev.forced_out, REMOVED);
          setAll(ev.half, CORE);
          const fi = (ev.forced_in || []).length, fo = (ev.forced_out || []).length, h = (ev.half || []).length;
          emit("lp",
            "Relax the problem so a vertex may be <b>partly</b> chosen, and solve that with a max-flow. Its answer is always " +
            "0, ½ or 1 per vertex, and the 0s and 1s are safe to keep: " + plural(fi, "vertex", "vertices") + " are taken, " +
            plural(fo, "vertex", "vertices") + " are dropped, and " + fmt(h) + " stay at ½.",
            ev.msg, [].concat(ev.forced_in || [], ev.forced_out || []));
          break;
        }

        case "lp_evict":
          setAll(ev.out, REMOVED);
          break;

        case "kernel":
          setAll(ev.vertices, CORE);
          emit("kernel", ev.size === 0
            ? "Nothing is left to search. The rules settled every vertex, so the answer is already <b>optimal</b>."
            : plural(ev.size, "vertex", "vertices") + " are still undecided, in " + plural(ev.components, "separate piece") +
              ". This is the <b>hard core</b>: the only part that needs search.",
            ev.msg, []);
          break;

        case "component": {
          compVerts[ev.comp] = ev.vertices || [];
          const piece = "Piece " + (ev.comp + 1) + " (" + plural(ev.size, "vertex", "vertices") + ")";
          if (ev.selected) {
            setAll(ev.vertices, REMOVED);
            setAll(ev.selected, CHOSEN);
          }
          let html;
          if (ev.method === "tree-dp") {
            html = piece + " has no cycles, so it is a tree. Dynamic programming solves a tree <b>exactly</b> in one pass, " +
              "deciding each vertex from its children: best weight " + fmt(ev.weight) + ".";
          } else if (ev.method === "branch-and-bound") {
            html = piece + " is small enough for <b>branch and bound</b>: try including or excluding vertices, and abandon any " +
              "branch that cannot beat the best answer found so far. Proven best: " + fmt(ev.weight) + ".";
          } else {
            html = piece + " is too large to search exhaustively, so it gets <b>local search</b>: build a good answer quickly, " +
              "then keep improving it.";
          }
          emit("solve", html, ev.msg, ev.selected ? ev.selected.slice() : []);
          break;
        }

        case "greedy":
          setAll(compVerts[ev.comp], CORE);
          setAll(ev.sel, CHOSEN);
          emit("solve", "Start with a <b>greedy</b> answer: repeatedly take the vertex with the best weight compared to its " +
            "number of neighbours. Weight " + fmt(ev.weight) + ".", ev.msg, []);
          break;

        case "move": {
          if (ev.sel) {                                   // a shake or restart carries the full selection
            setAll(compVerts[ev.comp], CORE);
            setAll(ev.sel, CHOSEN);
          } else {
            setAll(ev.drop, CORE);
            setAll(ev.add, CHOSEN);
          }
          movesShown[ev.comp] = (movesShown[ev.comp] || 0) + 1;
          if (movesShown[ev.comp] > MAX_MOVE_STEPS) break;      // folded into the next step
          const add = ev.add || [], drop = ev.drop || [];
          let html;
          if (ev.move === "perturb") html = "<b>Shake.</b> Go back to the best answer so far, drop " + list(drop) +
            " at random, and fill any gaps. This makes room to escape a local optimum.";
          else if (ev.move === "restart") html = "<b>Restart.</b> Build a fresh greedy answer with a little randomness, " +
            "to explore a different part of the search space.";
          else if (ev.move === "probe-free") html = V(add[0]) + " has no chosen neighbours, so <b>add it</b> for free.";
          else if (ev.move === "probe") html = "<b>Add</b> " + V(add[0]) + " and remove its chosen neighbour" +
            (drop.length === 1 ? " " : "s ") + list(drop) + ": they weigh less together.";
          else if (ev.move === "swap-1-2") html = "<b>Swap</b> " + list(drop) + " out for two of its neighbours, " + list(add) +
            ", which are not joined to each other and weigh more.";
          else html = "<b>Swap</b> " + list(drop) + " out for " + list(add) + ", which weigh more.";
          html += " Weight of this piece: " + fmt(ev.weight) + ".";
          if (movesShown[ev.comp] === MAX_MOVE_STEPS) html += " (Further moves are grouped into the rounds below.)";
          emit("solve", html, "", ev.move === "restart" ? [] : add.concat(drop));
          break;
        }

        case "ils":
          setAll(compVerts[ev.comp], CORE);
          setAll(ev.sel, CHOSEN);
          emit("solve", "<b>New best.</b> Round " + fmt(ev.iter + 1) + " of shake-and-repair beat the previous best: " +
            fmt(ev.weight) + ".", ev.msg, []);
          break;

        case "ils_done":
          setAll(compVerts[ev.comp], CORE);
          setAll(ev.sel, CHOSEN);
          emit("solve", "No improvement for " + fmt(meta.stall || 0) + " rounds in a row, so the search on this piece stops after " +
            fmt(ev.iters) + " rounds. Best weight: " + fmt(ev.weight) + ".", ev.msg, []);
          break;

        case "unfold": {
          let html;
          if (ev.type === "N-fold") {
            set(ev.v, ev.anchor_in ? REMOVED : CHOSEN);
            html = ev.anchor_in
              ? V(ev.a) + " was chosen, so its single neighbour " + V(ev.v) + " <b>stays out</b>."
              : V(ev.a) + " was not chosen, so its single neighbour " + V(ev.v) + " <b>is taken</b>.";
          } else if (ev.anchor_in) {
            set(ev.b, CHOSEN); set(ev.v, REMOVED);
            html = "The merged vertex " + V(ev.a) + " was chosen, so " + V(ev.a) + " and " + V(ev.b) +
              " are <b>both taken</b> and " + V(ev.v) + " is out.";
          } else {
            set(ev.v, CHOSEN); set(ev.b, REMOVED);
            html = "The merged vertex " + V(ev.a) + " was not chosen, so " + V(ev.v) + " <b>is taken</b> instead of the pair.";
          }
          emit("unfold", html, ev.msg, [ev.v, ev.a, ev.b].filter((x) => x !== undefined));
          break;
        }

        case "verify":
          emit("verify", ev.ok
            ? "Check against the original graph: " + plural(ev.edges_checked, "edge") + " checked and none joins two chosen " +
              "vertices. The weight recomputed from scratch is " + fmt(ev.weight) + ", matching the solver’s own count."
            : "<b>Verification failed:</b> " + plural(ev.conflicts, "conflict") + " found.",
            ev.msg, []);
          break;

        case "done": {
          for (let i = 1; i <= n; i++) set(i, REMOVED);
          setAll(ev.vertices, CHOSEN);
          app.result = ev;
          const how = ev.optimal ? " It is <b>proven optimal</b>: every piece was solved exactly."
            : ev.stopped ? " The run was stopped early, so this is the best answer found so far."
            : " The large pieces were solved by local search, so this is a strong answer but not proven optimal.";
          emit(null, "The answer: " + plural(ev.size, "vertex", "vertices") + " with total weight <b>" + fmt(ev.weight) + "</b>." + how,
            ev.msg, []);
          steps[steps.length - 1].kind = "done";
          break;
        }

        case "stderr":
        case "error":
          if (ev.msg && !/^nodes=/.test(ev.msg)) emit(null, esc(ev.msg), "", []);
          break;
      }
    }
    // the trace can end without "done" (a run stopped in the browser)
    if (!app.result && steps.length) {
      steps.push({ stage: null, kind: "done", html: "The run ended before the solver produced its final answer.",
                   detail: "", focus: [], changes: [] });
    }
    app.meta = meta;
    return steps;
  }

  // ── replay ───────────────────────────────────────────────────────────────
  function resetReplayState() {
    const n = app.graph ? app.graph.n : 0;
    app.state = new Uint8Array(n + 1);
    app.weight = 0;
    app.chosen = 0;
    app.left = n;
    app.pos = 0;
    GraphView.setStates(app.state);
    GraphView.markTouched([]);
  }

  function applyChange(v, from, to) {
    const w = app.graph.weights[v - 1];
    if (from === CHOSEN) { app.weight -= w; app.chosen--; }
    if (to === CHOSEN) { app.weight += w; app.chosen++; }
    const und = (s) => s === UNDECIDED || s === CORE;
    if (und(from) && !und(to)) app.left--;
    if (!und(from) && und(to)) app.left++;
    app.state[v] = to;
  }

  function goTo(target) {
    target = Math.max(0, Math.min(app.steps.length, target));
    while (app.pos < target) {
      const c = app.steps[app.pos].changes;
      for (let i = 0; i < c.length; i += 3) applyChange(c[i], c[i + 1], c[i + 2]);
      app.pos++;
    }
    while (app.pos > target) {
      app.pos--;
      const c = app.steps[app.pos].changes;
      for (let i = c.length - 3; i >= 0; i -= 3) applyChange(c[i], c[i + 2], c[i + 1]);
    }
    render();
  }

  function render() {
    const step = app.pos > 0 ? app.steps[app.pos - 1] : null;
    GraphView.markTouched(step ? step.focus : []);
    GraphView.draw();

    // caption
    if (!app.steps.length) {
      el.stepStage.textContent = app.solving ? "Solving" : "Ready";
    } else if (!step) {
      el.stepStage.textContent = "Before the first step";
      el.stepText.innerHTML = "Press play to watch the solve, or step through it with the arrow keys.";
      el.stepDetail.textContent = "";
    } else {
      const si = STAGE_INDEX[step.stage];
      el.stepStage.textContent = step.kind === "done" ? "Result"
        : step.kind === "start" ? "The problem"
        : si !== undefined ? "Stage " + (si + 1) + " of " + STAGES.length + " · " + STAGES[si].title
        : "Step";
      el.stepText.innerHTML = step.html;
      el.stepDetail.textContent = step.detail || "";
    }

    // tally
    el.tWeight.textContent = fmt(app.weight);
    el.tChosen.textContent = fmt(app.chosen);
    el.tLeft.textContent = fmt(app.left);

    // plan
    const curStage = step ? STAGE_INDEX[step.stage] : undefined;
    const finished = step && step.kind === "done";
    el.plan.querySelectorAll("li").forEach((li, i) => {
      const has = app.stageFirst && app.stageFirst[i] !== undefined;
      let state = "";
      if (app.steps.length && !has) state = "skipped";
      else if (finished) state = "done";
      else if (curStage === i) state = "current";
      else if (curStage !== undefined && i < curStage) state = "done";
      else if (has && app.pos > app.stageFirst[i] && curStage === undefined && step && step.kind !== "start") state = "done";
      li.dataset.state = state;
    });

    // player
    el.pSlider.max = String(app.steps.length);
    el.pSlider.value = String(app.pos);
    el.pPos.textContent = fmt(app.pos) + " / " + fmt(app.steps.length);
    el.player.dataset.empty = String(!app.steps.length);
    el.pPrev.disabled = el.pFirst.disabled = app.pos === 0;
    el.pNext.disabled = app.pos >= app.steps.length;

    // verdict appears once the replay reaches the result
    el.verdict.hidden = !(finished && app.result);

    // step list highlight
    const prev = el.tabSteps.querySelector('li[data-on="true"]');
    if (prev) prev.dataset.on = "false";
    const curLi = el.tabSteps.children[app.pos - 1];
    if (curLi) curLi.dataset.on = "true";
  }

  function play() {
    if (!app.steps.length) return;
    if (app.pos >= app.steps.length) goTo(0);
    app.playing = true;
    el.pPlay.dataset.playing = "true";
    el.pPlay.setAttribute("aria-label", "Pause");
    schedule();
  }
  function pause() {
    app.playing = false;
    el.pPlay.dataset.playing = "false";
    el.pPlay.setAttribute("aria-label", "Play");
    clearTimeout(app.timer);
  }
  function schedule() {
    clearTimeout(app.timer);
    if (!app.playing) return;
    const next = app.steps[app.pos];
    // intros and the problem statement get a little longer to be read
    const k = next && (next.kind === "intro" || next.kind === "start") ? 1.8 : 1;
    app.timer = setTimeout(() => {
      if (!app.playing) return;
      if (app.pos >= app.steps.length) { pause(); return; }
      goTo(app.pos + 1);
      if (app.pos >= app.steps.length) pause(); else schedule();
    }, (BASE_DELAY * k) / app.speed);
  }

  // ── plan, step list and ledger ───────────────────────────────────────────
  function renderPlan() {
    el.plan.innerHTML = "";
    STAGES.forEach((st, i) => {
      const li = document.createElement("li");
      li.innerHTML = '<span class="n">' + (i + 1) + '</span><span class="t">' + st.title +
        '</span><span class="c"></span><span class="d">' + st.text + "</span>";
      li.addEventListener("click", () => {
        if (app.stageFirst && app.stageFirst[i] !== undefined) { pause(); goTo(app.stageFirst[i] + 1); }
      });
      el.plan.appendChild(li);
    });
  }

  function indexStages() {
    app.stageFirst = {};
    const counts = {};
    app.steps.forEach((s, i) => {
      const si = STAGE_INDEX[s.stage];
      if (si === undefined) return;
      if (app.stageFirst[si] === undefined) app.stageFirst[si] = i;
      if (s.kind === "step") counts[si] = (counts[si] || 0) + 1;
    });
    el.plan.querySelectorAll("li").forEach((li, i) => {
      li.querySelector(".c").textContent = counts[i] ? plural(counts[i], "step") : "";
    });
  }

  function renderStepList() {
    const frag = document.createDocumentFragment();
    app.steps.forEach((s, i) => {
      const li = document.createElement("li");
      const si = STAGE_INDEX[s.stage];
      li.innerHTML = '<span class="i">' + (i + 1) + '</span><span class="s">' +
        (s.kind === "done" ? "Result" : s.kind === "start" ? "Problem" : si !== undefined ? STAGES[si].title : "Note") +
        '</span><span class="m"></span>';
      li.querySelector(".m").innerHTML = s.html;
      li.addEventListener("click", () => { pause(); goTo(i + 1); });
      frag.appendChild(li);
    });
    el.tabSteps.innerHTML = "";
    el.tabSteps.appendChild(frag);
  }

  function renderLedger(counts) {
    el.tabRules.innerHTML = "";
    const keys = Object.keys(counts || {}).sort();
    if (!keys.length) {
      el.tabRules.innerHTML = '<p class="empty-note">No reduction rules fired on this graph.</p>';
      return;
    }
    for (const k of keys) {
      const row = document.createElement("div");
      row.innerHTML = "<span></span><span></span>";
      row.children[0].textContent = (RULE_NAMES[k] || k) + " (" + k + ")";
      row.children[1].textContent = fmt(counts[k]);
      el.tabRules.appendChild(row);
    }
  }

  function renderVerdict() {
    const r = app.result;
    if (!r) return;
    el.verdictText.textContent = "Want a second opinion? A separate exact solver, sharing no code with the engine, can check this answer.";
    el.certifyText.textContent = "";
    const small = app.graph.n <= 64;
    el.certifyBtn.hidden = !small;
    if (!small) el.certifyText.textContent = "An independent exact check is available for graphs of up to 64 vertices.";
  }

  // ── solving ──────────────────────────────────────────────────────────────
  function collectOptions() {
    const disable = [];
    document.querySelectorAll(".rules input[data-rule]").forEach((cb) => { if (!cb.checked) disable.push(cb.dataset.rule); });
    return {
      seed: Number(el.engSeed.value) || 0,
      stall: Number(el.stall.value) || 0,
      exact_threshold: Number(el.exactThreshold.value) || 0,
      time_limit: Number(el.timeLimit.value) || 0,
      disable,
    };
  }

  function clearRun() {
    pause();
    if (app.unsubscribe) { app.unsubscribe(); app.unsubscribe = null; }
    app.events = [];
    app.steps = [];
    app.result = null;
    app.stageFirst = null;
    el.tabSteps.innerHTML = "";
    el.tabRules.innerHTML = "";
    el.tabRaw.textContent = "";
    el.plan.querySelectorAll("li").forEach((li) => { li.dataset.state = ""; li.querySelector(".c").textContent = ""; });
    resetReplayState();
  }

  async function solve() {
    if (!app.graph || app.solving) return;
    clearRun();
    app.solving = true;
    el.solveBtn.disabled = true;
    el.genBtn.disabled = true;
    el.stopBtn.hidden = false;
    setStatus("Solving…", "busy");
    el.stepStage.textContent = "Solving";
    el.stepText.innerHTML = "The engine is working. Every decision is being recorded so it can be replayed.";
    el.stepDetail.textContent = "";
    render();

    let started;
    try {
      started = await Backend.api("/api/run", { graph: app.graph, options: collectOptions() });
    } catch (err) {
      finishSolve("Could not start: " + (err.message || err), true);
      return;
    }
    app.runId = started.run_id;
    const t0 = performance.now();
    let ended = false;
    const tick = setInterval(() => {
      if (!app.solving) { clearInterval(tick); return; }
      setStatus("Solving… " + fmt(app.events.length) + " events recorded · " +
        ((performance.now() - t0) / 1000).toFixed(1) + " s", "busy");
    }, 200);

    app.unsubscribe = Backend.subscribe(started.run_id, (data) => {
      let ev;
      try { ev = JSON.parse(data); } catch (_) { return; }
      if (ev.e === "end") {
        ended = true;
        clearInterval(tick);
        finishSolve(null, false, (performance.now() - t0) / 1000, ev);
        return;
      }
      app.events.push(ev);
    }, () => {
      clearInterval(tick);
      if (app.solving) finishSolve("Lost the connection to the solver.", true);
    });
    if (ended && app.unsubscribe) app.unsubscribe();
  }

  function finishSolve(error, failed, seconds, endEv) {
    app.solving = false;
    if (app.unsubscribe) { app.unsubscribe(); app.unsubscribe = null; }
    el.solveBtn.disabled = false;
    el.genBtn.disabled = false;
    el.stopBtn.hidden = true;
    if (error) {
      setStatus(error, "err");
      el.stepStage.textContent = "Error";
      el.stepText.textContent = error;
      return;
    }
    app.steps = buildSteps(app.events, app.graph);
    indexStages();
    renderStepList();
    renderLedger(app.result ? app.result.rule_counts : {});
    renderVerdict();
    el.tabRaw.textContent = app.events.slice(0, 3000).map((e) => JSON.stringify(e)).join("\n") +
      (app.events.length > 3000 ? "\n… " + fmt(app.events.length - 3000) + " more events" : "");
    const stopped = endEv && endEv.stopped;
    setStatus((stopped ? "Stopped" : "Solved") + " in " + seconds.toFixed(2) + " s · " + plural(app.steps.length, "step") + " to replay");
    resetReplayState();
    goTo(0);
    play();
  }

  async function stop() {
    if (!app.solving || !app.runId) return;
    setStatus("Stopping…", "busy");
    try { await Backend.api("/api/stop/" + app.runId, {}); } catch (_) { /* the stream reports the outcome */ }
  }

  async function certify() {
    if (!app.graph || !app.result) return;
    el.certifyBtn.disabled = true;
    el.certifyText.textContent = "Running the exact solver…";
    try {
      const r = await Backend.api("/api/exact", { graph: app.graph });
      const match = r.weight === app.result.weight;
      el.certifyText.innerHTML = match
        ? '<span class="ok">Confirmed.</span> An independent exact search (' + fmt(r.nodes) + " nodes) also finds " + fmt(r.weight) + "."
        : '<span class="bad">Mismatch.</span> The exact search finds ' + fmt(r.weight) + ", " + fmt(r.weight - app.result.weight) + " more.";
    } catch (err) {
      el.certifyText.textContent = String(err.message || err);
    } finally {
      el.certifyBtn.disabled = false;
    }
  }

  // ── graphs ───────────────────────────────────────────────────────────────
  function applyGraph(g) {
    clearRun();
    app.graph = g;
    resetReplayState();
    GraphView.setGraph(g);
    GraphView.setStates(app.state);
    el.graphMeta.textContent = fmt(g.n) + " vertices · " + fmt(g.edges.length) + " edges · " + g.kind +
      (g.kind === "pasted" ? "" : " · seed " + el.seed.value);
    el.solveBtn.disabled = false;
    el.stepStage.textContent = "Ready";
    el.stepText.innerHTML = "Press <b>Solve</b>. The engine runs first, then the replay shows each decision it made, one step at a time.";
    el.stepDetail.textContent = "";
    setStatus("Ready");
    render();
  }

  async function generate() {
    try {
      const data = await Backend.api("/api/generate", {
        kind: el.kind.value,
        n: Math.max(4, Math.min(2000, Number(el.nodes.value) || 40)),
        seed: Number(el.seed.value) || 0,
        density: Number(el.density.value) || 0.08,
        wmax: Number(el.wmax.value) || 100,
      });
      applyGraph(data.graph);
    } catch (err) {
      setStatus("Could not generate: " + (err.message || err), "err");
    }
  }

  // ── boot ─────────────────────────────────────────────────────────────────
  function syncThemeLabel() {
    el.themeBtn.textContent = document.documentElement.dataset.theme === "dark" ? "Light" : "Dark";
  }

  async function boot() {
    GraphView.init($("graphCanvas"), $("tooltip"), null, $("canvasEmpty"));
    renderPlan();
    syncThemeLabel();

    el.genBtn.addEventListener("click", () => {     // a fresh graph each press; the seed stays visible in Settings
      el.seed.value = (Number(el.seed.value) || 0) + 1;
      generate();
    });
    el.solveBtn.addEventListener("click", solve);
    el.stopBtn.addEventListener("click", stop);
    el.certifyBtn.addEventListener("click", certify);
    el.fitBtn.addEventListener("click", () => GraphView.fit());
    el.labelsBtn.addEventListener("click", () => {
      GraphView.labels = !GraphView.labels;
      el.labelsBtn.setAttribute("aria-pressed", String(GraphView.labels));
      GraphView.draw();
    });
    el.settingsBtn.addEventListener("click", () => {
      el.settings.hidden = !el.settings.hidden;
      el.settingsBtn.setAttribute("aria-expanded", String(!el.settings.hidden));
    });
    el.kind.addEventListener("change", generate);
    el.nodes.addEventListener("change", generate);

    el.pPlay.addEventListener("click", () => (app.playing ? pause() : play()));
    el.pNext.addEventListener("click", () => { pause(); goTo(app.pos + 1); });
    el.pPrev.addEventListener("click", () => { pause(); goTo(app.pos - 1); });
    el.pFirst.addEventListener("click", () => { pause(); goTo(0); });
    el.pLast.addEventListener("click", () => { pause(); goTo(app.steps.length); });
    el.pSlider.addEventListener("input", () => { pause(); goTo(Number(el.pSlider.value)); });
    document.querySelectorAll(".speeds button").forEach((b) => b.addEventListener("click", () => {
      document.querySelectorAll(".speeds button").forEach((x) => x.classList.toggle("on", x === b));
      app.speed = Number(b.dataset.speed);
      if (app.playing) schedule();
    }));

    document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x === t));
      document.querySelectorAll(".tab-body").forEach((b) => { b.hidden = b.id !== "tab-" + t.dataset.tab; });
    }));

    el.themeBtn.addEventListener("click", () => {
      const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
      document.documentElement.dataset.theme = next;
      try { localStorage.setItem("mwis-theme", next); } catch (_) { /* ignore */ }
      syncThemeLabel();
      GraphView.draw();
    });
    el.aboutBtn.addEventListener("click", () => el.aboutDialog.showModal());
    el.pasteBtn.addEventListener("click", () => el.pasteDialog.showModal());
    el.pasteDialog.addEventListener("close", () => {
      if (el.pasteDialog.returnValue !== "load") return;
      try { applyGraph(parseEngineText(el.pasteText.value)); }
      catch (err) { setStatus("Could not read that graph: " + err.message, "err"); }
    });

    window.addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || document.querySelector("dialog[open]")) return;
      if (e.key === " ") { e.preventDefault(); app.playing ? pause() : play(); }
      else if (e.key === "ArrowRight") { e.preventDefault(); pause(); goTo(app.pos + 1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); pause(); goTo(app.pos - 1); }
      else if (e.key === "Home") { pause(); goTo(0); }
      else if (e.key === "End") { pause(); goTo(app.steps.length); }
      else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); solve(); }
    });

    try {
      const health = await Backend.api("/api/health");
      for (const k of health.kinds) {
        const opt = document.createElement("option");
        opt.value = k;
        opt.textContent = k.charAt(0).toUpperCase() + k.slice(1).replace("-", " ");
        el.kind.appendChild(opt);
      }
      el.kind.value = "random";
      el.engineInfo.textContent = Backend.mode === "browser"
        ? "Engine: C++ compiled to WebAssembly, running in your browser."
        : "Engine: native C++ via the local server.";
      if (!health.ok) setStatus("Engine build failed", "err");
    } catch (err) {
      setStatus("Engine unavailable: " + (err.message || err), "err");
      return;
    }
    await generate();
  }

  boot();
})();
