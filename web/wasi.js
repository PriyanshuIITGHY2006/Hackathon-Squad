// Minimal WASI (preview1) host: just the calls the engine and the exact solver
// import. Lets the same C++ programs run in the browser, inside a Web Worker,
// with stdin supplied as text and stdout/stderr delivered line by line as the
// program writes them.

/* exported runWasi */
function runWasi(module, args, stdinText, onOut, onErr) {
  const enc = new TextEncoder();
  const stdin = enc.encode(stdinText);
  const argv = args.map((a) => enc.encode(a + "\0"));
  let inPos = 0;
  let memory = null;

  const ESUCCESS = 0, EBADF = 8, ESPIPE = 70;
  const out = { 1: { dec: new TextDecoder(), buf: "", cb: onOut },
                2: { dec: new TextDecoder(), buf: "", cb: onErr } };

  class Exit { constructor(code) { this.code = code; } }
  const view = () => new DataView(memory.buffer);
  const bytes = () => new Uint8Array(memory.buffer);

  function emitLines(stream, final) {
    let i;
    while ((i = stream.buf.indexOf("\n")) >= 0) {
      stream.cb(stream.buf.slice(0, i));
      stream.buf = stream.buf.slice(i + 1);
    }
    if (final && stream.buf) { stream.cb(stream.buf); stream.buf = ""; }
  }

  const wasi = {
    args_sizes_get(pCount, pSize) {
      const v = view();
      v.setUint32(pCount, argv.length, true);
      v.setUint32(pSize, argv.reduce((s, a) => s + a.length, 0), true);
      return ESUCCESS;
    },
    args_get(pArgv, pBuf) {
      const v = view(), m = bytes();
      let p = pBuf;
      argv.forEach((a, i) => { v.setUint32(pArgv + 4 * i, p, true); m.set(a, p); p += a.length; });
      return ESUCCESS;
    },
    environ_sizes_get(pCount, pSize) {
      const v = view();
      v.setUint32(pCount, 0, true);
      v.setUint32(pSize, 0, true);
      return ESUCCESS;
    },
    environ_get() { return ESUCCESS; },
    clock_time_get(id, _precision, pTime) {
      const ns = id === 0
        ? BigInt(Date.now()) * 1000000n
        : BigInt(Math.round(performance.now() * 1000)) * 1000n;
      view().setBigUint64(pTime, ns, true);
      return ESUCCESS;
    },
    fd_fdstat_get(fd, p) {
      const v = view();
      v.setUint8(p, fd <= 2 ? 2 : 0);          // character device
      v.setUint16(p + 2, 0, true);
      v.setBigUint64(p + 8, 0n, true);
      v.setBigUint64(p + 16, 0n, true);
      return fd <= 2 ? ESUCCESS : EBADF;
    },
    fd_read(fd, iovs, iovsLen, pRead) {
      if (fd !== 0) return EBADF;
      const v = view(), m = bytes();
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = v.getUint32(iovs + 8 * i, true);
        const len = v.getUint32(iovs + 8 * i + 4, true);
        const k = Math.min(len, stdin.length - inPos);
        m.set(stdin.subarray(inPos, inPos + k), ptr);
        inPos += k;
        total += k;
        if (k < len) break;
      }
      v.setUint32(pRead, total, true);
      return ESUCCESS;
    },
    fd_write(fd, iovs, iovsLen, pWritten) {
      const stream = out[fd];
      if (!stream) return EBADF;
      const v = view(), m = bytes();
      let total = 0;
      for (let i = 0; i < iovsLen; i++) {
        const ptr = v.getUint32(iovs + 8 * i, true);
        const len = v.getUint32(iovs + 8 * i + 4, true);
        stream.buf += stream.dec.decode(m.subarray(ptr, ptr + len), { stream: true });
        total += len;
      }
      emitLines(stream, false);
      v.setUint32(pWritten, total, true);
      return ESUCCESS;
    },
    fd_seek() { return ESPIPE; },
    fd_close() { return ESUCCESS; },
    proc_exit(code) { throw new Exit(code); },
  };

  const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi });
  memory = instance.exports.memory;
  let code = 0;
  try {
    instance.exports._start();
  } catch (err) {
    if (err instanceof Exit) code = err.code;
    else throw err;
  }
  emitLines(out[1], true);
  emitLines(out[2], true);
  return code;
}

if (typeof module !== "undefined") module.exports = { runWasi };
