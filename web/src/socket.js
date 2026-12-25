/** A WebSocket whose messages can be awaited one by one, with an optional cipher. */
export class Socket {
  static open(url, ms = 12000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      const timer = setTimeout(() => { ws.close(); reject(new Error('network')); }, ms);
      ws.onopen = () => { clearTimeout(timer); resolve(new Socket(ws)); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('network')); };
    });
  }
  constructor(ws) {
    this.ws = ws; this.queue = []; this.waiting = null; this.cipher = null; this.ended = false; this.onclose = null; this.onmessage = null;
    ws.onmessage = (e) => {
      const data = new Uint8Array(e.data);
      if (this.onmessage) this.#deliver(data);
      else if (this.waiting) { const w = this.waiting; this.waiting = null; w(data); } else this.queue.push(data);
    };
    ws.onerror = () => {};
    ws.onclose = () => { this.ended = true; this.waiting?.(null); this.waiting = null; this.onclose?.(); };
  }
  #deliver(data) {
    let plain;
    try { plain = this.cipher ? this.cipher.open(data) : data; } catch { this.close(); return; }
    this.onmessage(plain);
  }
  /** The next raw message; null on timeout or close. Used before `listen`. */
  next(ms) {
    if (this.queue.length) return Promise.resolve(this.queue.shift());
    if (this.ended) return Promise.resolve(null);
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.waiting = null; resolve(null); }, ms);
      this.waiting = (d) => { clearTimeout(t); resolve(d); };
    });
  }
  listen(fn) {
    this.onmessage = fn;
    for (const d of this.queue.splice(0)) this.#deliver(d);
  }
  send(bytes) { if (this.ws.readyState === 1) this.ws.send(this.cipher ? this.cipher.seal(bytes) : bytes); }
  close() { this.ws.close(); }
}
