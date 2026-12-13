// Runs one WebAssembly build of the engine (or the exact solver) off the main
// thread and forwards its output line by line as it is written.
/* global runWasi */
importScripts("wasi.js");

const compiled = {};

async function load(url) {
  if (!compiled[url]) {
    compiled[url] = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error("could not load " + url + " (HTTP " + res.status + ")");
        return res.arrayBuffer();
      })
      .then((buf) => WebAssembly.compile(buf));
  }
  return compiled[url];
}

onmessage = async (e) => {
  const { wasm, args, stdin } = e.data;
  try {
    const mod = await load(wasm);
    const code = runWasi(mod, args, stdin,
      (line) => postMessage({ t: "out", line }),
      (line) => postMessage({ t: "err", line }));
    postMessage({ t: "exit", code });
  } catch (err) {
    postMessage({ t: "fail", msg: String((err && err.message) || err) });
  }
};
