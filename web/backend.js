// Backend for the workbench page.
//
// Two modes behind one interface:
//   server  — the page was opened from `python3 server/server.py`; every call
//             goes to its HTTP API and the trace arrives over Server-Sent Events.
//   browser — no server (for example on GitHub Pages); the engine and the exact
//             solver run as WebAssembly inside a Web Worker, and generation and
//             verification run in JavaScript.
//
// app.js calls Backend.api(path, body) and Backend.subscribe(runId, onData, onLost)
// and does not need to know which mode it is in.

/* exported Backend */
const Backend = (() => {
  const KINDS = ["random", "tree", "path", "cycle", "star", "complete", "bipartite",
    "cliques", "matching", "grid", "geometric", "scalefree", "hard-dense"];
  const MAX_N = 200000;
  const MAX_M = 2000000;

  let mode = null;            // "server" | "browser"

  // ── server mode ──────────────────────────────────────────────────────────
  async function serverApi(path, body) {
    const res = await fetch(path, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({ error: "bad response" }));
    if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
    return data;
  }

  async function detect() {
    if (mode) return mode;
    // server.py serves the page at the site root; a hosted copy (GitHub Pages)
    // lives under a sub-path, so only probe for the server at the root.
    const atRoot = location.pathname === "/" || location.pathname === "/index.html";
    if (atRoot && (location.protocol === "http:" || location.protocol === "https:")) {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        const data = await res.json();
        if (res.ok && Array.isArray(data.kinds)) { mode = "server"; return mode; }
      } catch (_) { /* no server: fall through */ }
    }
    mode = "browser";
    return mode;
  }

  // ── graphs (mirrors tools/graphs.py) ─────────────────────────────────────
  function rng(seed) {                        // mulberry32: small, fast, seedable
    let a = seed >>> 0;
    const next = () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
      random: next,
      randint: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
      choice: (arr) => arr[Math.floor(next() * arr.length)],
    };
  }

  function generate({ kind = "random", n = 40, seed = 1, density = 0.12, wmax = 100 }) {
    if (!KINDS.includes(kind)) throw new Error("unknown kind");
    n = Math.max(1, Math.min(Math.floor(n), 20000));
    seed = (seed | 0) & 0x7FFFFFFF;
    density = Math.max(0, Math.min(1, Number(density)));
    wmax = Math.max(1, Math.min(Math.floor(wmax), 1e6));
    const r = rng(seed);
    const edges = new Set();
    const add = (u, v) => { if (u !== v) edges.add(Math.min(u, v) * 4294967296 + Math.max(u, v)); };

    if (kind === "path") {
      for (let i = 1; i < n; i++) add(i, i + 1);
    } else if (kind === "cycle") {
      for (let i = 1; i < n; i++) add(i, i + 1);
      if (n > 2) add(n, 1);
    } else if (kind === "star") {
      for (let i = 2; i <= n; i++) add(1, i);
    } else if (kind === "complete") {
      for (let i = 1; i <= n; i++) for (let j = i + 1; j <= n; j++) add(i, j);
    } else if (kind === "tree") {
      for (let i = 2; i <= n; i++) add(i, r.randint(1, i - 1));
    } else if (kind === "bipartite") {
      const h = Math.max(1, Math.floor(n / 2));
      for (let i = 1; i <= h; i++)
        for (let j = h + 1; j <= n; j++) if (r.random() < Math.max(density, 0.05)) add(i, j);
    } else if (kind === "cliques") {
      let i = 1;
      while (i <= n) {
        const size = Math.min(r.randint(3, 6), n - i + 1);
        for (let a = i; a < i + size; a++) for (let b = a + 1; b < i + size; b++) add(a, b);
        i += size;
      }
    } else if (kind === "matching") {
      for (let i = 1; i < n; i += 2) if (i + 1 <= n) add(i, i + 1);
    } else if (kind === "grid") {
      const cols = Math.max(1, Math.floor(Math.sqrt(n)));
      const rows = Math.ceil(n / cols);
      for (let row = 0; row < rows; row++) {
        for (let c = 0; c < cols; c++) {
          const v = row * cols + c + 1;
          if (v > n) continue;
          if (c + 1 < cols && v + 1 <= n) add(v, v + 1);
          if (row + 1 < rows && v + cols <= n) add(v, v + cols);
        }
      }
    } else if (kind === "geometric") {
      const pts = Array.from({ length: n }, () => [r.random(), r.random()]);
      const targetDeg = Math.max(2, density * n);
      const radius = Math.sqrt(targetDeg / (3.14159 * Math.max(n - 1, 1)));
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          const dx = pts[i][0] - pts[j][0], dy = pts[i][1] - pts[j][1];
          if (dx * dx + dy * dy <= radius * radius) add(i + 1, j + 1);
        }
      }
    } else if (kind === "scalefree") {
      const m = Math.max(1, Math.min(3, n - 1));
      const repeated = [];
      for (let t = 1; t <= m; t++) repeated.push(t);
      for (let v = m + 1; v <= n; v++) {
        const distinct = new Set(repeated).size;
        const chosen = new Set();
        while (chosen.size < Math.min(m, distinct)) chosen.add(r.choice(repeated));
        for (const t of chosen) { add(v, t); repeated.push(t); }
        for (let k = 0; k < chosen.size; k++) repeated.push(v);
      }
    } else if (kind === "hard-dense") {
      const p = Math.max(density, 0.5);
      for (let i = 1; i <= n; i++) for (let j = i + 1; j <= n; j++) if (r.random() < p) add(i, j);
    } else {
      for (let i = 1; i <= n; i++) for (let j = i + 1; j <= n; j++) if (r.random() < density) add(i, j);
    }

    const weights = Array.from({ length: n }, () => r.randint(1, wmax));
    const list = Array.from(edges).sort((a, b) => a - b)
      .map((key) => [Math.floor(key / 4294967296), key % 4294967296]);
    return { n, weights, edges: list, kind, seed };
  }

  function checkGraph(g) {
    const n = Math.floor(Number(g && g.n));
    if (!(n >= 1 && n <= MAX_N)) throw new Error("n must be between 1 and " + MAX_N);
    if (!Array.isArray(g.weights) || g.weights.length !== n)
      throw new Error("expected " + n + " weights, got " + (g.weights ? g.weights.length : 0));
    if (!Array.isArray(g.edges) || g.edges.length > MAX_M) throw new Error("too many edges");
    for (const [u, v] of g.edges)
      if (!(u >= 1 && u <= n && v >= 1 && v <= n)) throw new Error("edge endpoint out of range");
    return g;
  }

  function toEngineText(g) {
    const lines = [g.n + " " + g.edges.length, g.weights.join(" ")];
    for (const [u, v] of g.edges) lines.push(u + " " + v);
    return lines.join("\n") + "\n";
  }

  function verify(g, vertices) {
    const sel = new Set(vertices.map(Number));
    for (const v of sel) if (v < 1 || v > g.n) return { ok: false, weight: 0, conflicts: -1, size: sel.size };
    let conflicts = 0;
    for (const [u, v] of g.edges) if (sel.has(u) && sel.has(v)) conflicts++;
    let weight = 0;
    for (const v of sel) weight += g.weights[v - 1];
    return { ok: conflicts === 0, weight, conflicts, size: sel.size };
  }

  // Same whitelist and ranges as build_args() in server/server.py.
  function buildArgs(options) {
    const o = options || {};
    const num = (key, def, lo, hi, isFloat) => {
      let v = isFloat ? parseFloat(o[key]) : parseInt(o[key], 10);
      if (!Number.isFinite(v)) v = def;
      return Math.max(lo, Math.min(hi, v));
    };
    const args = ["--trace"];
    args.push("--seed", String(num("seed", 12345, 0, 2 ** 31 - 1)));
    args.push("--stall", String(num("stall", 2000, 0, 1e9)));
    args.push("--exact-threshold", String(num("exact_threshold", 100, 0, 256)));
    args.push("--exact-nodes", String(num("exact_nodes", 3000000, 1000, 1e9)));
    args.push("--max-events", String(num("max_events", 4000, 0, 200000)));
    const tl = num("time_limit", 0, 0, 86400, true);
    if (tl > 0) args.push("--time-limit", String(tl));
    const mi = num("max_iters", 0, 0, 1e9);
    if (mi > 0) args.push("--max-iters", String(mi));
    if (o.no_reduce) args.push("--no-reduce");
    const allowed = new Set(["R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7"]);
    const picked = (o.disable || []).filter((d) => allowed.has(d));
    if (picked.length) args.push("--disable", picked.join(","));
    return args;
  }

  // ── browser mode: runs in a Web Worker ───────────────────────────────────
  const base = new URL(".", document.currentScript ? document.currentScript.src : location.href);
  const WORKER_URL = new URL("engine-worker.js", base).href;
  const ENGINE_WASM = new URL("mwis_engine.wasm", base).href;
  const EXACT_WASM = new URL("mwis_exact.wasm", base).href;

  const runs = {};
  let nextId = 1;

  function startRun(g, options) {
    const id = "local-" + (nextId++);
    const args = buildArgs(options);
    const run = { id, lines: [], listeners: [], finished: false, worker: new Worker(WORKER_URL) };
    runs[id] = run;
    const push = (line) => {
      run.lines.push(line);
      for (const l of run.listeners) l(line);
    };
    const finish = (rc, note, stopped) => {
      if (run.finished) return;
      run.finished = true;
      if (note) push(JSON.stringify({ e: "stderr", msg: note }));
      push(JSON.stringify({ e: "end", returncode: rc, stopped: !!stopped, stderr: [] }));
      run.worker.terminate();
    };
    run.push = push;
    run.finish = finish;
    run.worker.onmessage = (e) => {
      const m = e.data;
      if (m.t === "out") { if (m.line.trim()) push(m.line.trim()); }
      else if (m.t === "err") push(JSON.stringify({ e: "stderr", msg: m.line }));
      else if (m.t === "exit") finish(m.code);
      else if (m.t === "fail") finish(1, m.msg);
    };
    run.worker.onerror = (e) => { finish(1, "engine worker failed: " + (e.message || "unknown error")); };
    run.worker.postMessage({ wasm: ENGINE_WASM, args: ["mwis_engine"].concat(args), stdin: toEngineText(g) });
    return { run_id: id, cmd: ["mwis_engine.wasm"].concat(args).join(" "), n: g.n, m: g.edges.length };
  }

  function runOnce(wasm, args, stdin, timeoutMs) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(WORKER_URL);
      const out = [], err = [];
      const timer = setTimeout(() => { worker.terminate(); reject(new Error("timed out")); }, timeoutMs);
      worker.onmessage = (e) => {
        const m = e.data;
        if (m.t === "out") out.push(m.line);
        else if (m.t === "err") err.push(m.line);
        else if (m.t === "exit" || m.t === "fail") {
          clearTimeout(timer);
          worker.terminate();
          if (m.t === "fail") reject(new Error(m.msg));
          else resolve({ code: m.code, out, err });
        }
      };
      worker.onerror = (e) => { clearTimeout(timer); worker.terminate(); reject(new Error(e.message || "worker failed")); };
      worker.postMessage({ wasm, args, stdin });
    });
  }

  async function browserApi(path, body) {
    body = body || {};
    if (path === "/api/health") {
      return { ok: true, build: "WebAssembly build, running in your browser", kinds: KINDS, mode: "browser" };
    }
    if (path === "/api/generate") return { graph: generate(body) };
    if (path === "/api/run") return startRun(checkGraph(body.graph), body.options);
    if (path.startsWith("/api/stop/")) {
      const run = runs[path.slice("/api/stop/".length)];
      if (!run) throw new Error("unknown run");
      // A browser worker cannot be signalled the way a process can, so the run
      // ends here without the engine's final unfold-and-verify step.
      run.finish(null, "Stopped. In the browser build a stopped run ends immediately, " +
        "so there is no final verified answer; set a time limit to get one.", true);
      return { stopped: true };
    }
    if (path === "/api/exact") {
      const g = checkGraph(body.graph);
      if (g.n > 64) throw new Error("exact certification is limited to 64 vertices");
      const r = await runOnce(EXACT_WASM, ["mwis_exact"], toEngineText(g), 60000);
      const lines = r.out.filter((l) => l.trim());
      if (!lines.length) throw new Error("exact solver produced no answer");
      const weight = parseInt(lines[0], 10);
      const vertices = lines.length > 1 ? lines[1].trim().split(/\s+/).filter(Boolean).map(Number) : [];
      let nodes = 0;
      for (const l of r.err) if (l.startsWith("nodes=")) nodes = parseInt(l.split("=")[1], 10);
      return { weight, vertices, nodes, timed_out: false };
    }
    if (path === "/api/verify") {
      return verify(checkGraph(body.graph), body.vertices || []);
    }
    throw new Error("not available in the browser build: " + path);
  }

  // ── public interface ─────────────────────────────────────────────────────
  async function api(path, body) {
    await detect();
    return mode === "server" ? serverApi(path, body) : browserApi(path, body);
  }

  // Calls onData(line) for every trace line of the run, in order, including the
  // final {"e":"end"} line. Returns a function that stops the subscription.
  function subscribe(runId, onData, onLost) {
    if (mode === "server") {
      const es = new EventSource("/api/events/" + runId);
      es.onmessage = (msg) => onData(msg.data);
      es.onerror = () => { es.close(); onLost(); };
      return () => es.close();
    }
    const run = runs[runId];
    if (!run) { setTimeout(onLost, 0); return () => {}; }
    let closed = false;
    const listener = (line) => { if (!closed) onData(line); };
    for (const line of run.lines) onData(line);
    run.listeners.push(listener);
    return () => {
      closed = true;
      run.listeners = run.listeners.filter((l) => l !== listener);
    };
  }

  return { api, subscribe, detect, get mode() { return mode; } };
})();
