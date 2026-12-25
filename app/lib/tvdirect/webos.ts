/**
 * LG webOS SSAP session, app-direct (no box). ZERO platform imports — the raw
 * TLS socket and the crypto are INJECTED (from atvnative), so the session logic
 * stays loadable by the bare-Node runner and driveable against a real LG.
 *
 * Composes lib/tvdirect/ws.ts (the WebSocket layer) over a pinned-cert TLS byte
 * stream, and speaks SSAP (lib/tvdirect/webosproto.ts) on top. The box already
 * proves this exact flow against the real LG in Python (_WebOSSession); this is
 * the JS port.
 *
 * NOT YET device-verified: the react-native-tcp-socket WS-over-TLS path to a
 * self-signed LG is untested on hardware (no LG was reachable when this was
 * built). Same device gate as Android TV. The pure layers under it (framing,
 * manifest, SSAP messages) ARE unit-tested.
 */
import {
  type WsCrypto,
  frameText,
  handshake,
  makeDecoder,
  encodeText,
  OPCODE,
  parseHandshakeResponse,
} from './ws.ts';
import {
  WEBOS_KEYS,
  WEBOS_LAUNCH_URI,
  WEBOS_LIST_APPS_URI,
  WEBOS_OP_URI,
  WEBOS_POINTER_URI,
  WEBOS_PORT,
  clientKeyOf,
  isPrompt,
  isRegistered,
  pointerButtonFrame,
  pointerMoveFrame,
  pointerScrollFrame,
  POINTER_CLICK_FRAME,
  registerMessage,
  requestMessage,
  type WebosMsg,
} from './webosproto.ts';

/** A launchable TV app (shared with roku.ts's TvApp shape). */
export type TvApp = { id: string; name: string; iconUrl?: string };

/** A raw TLS byte stream (atvnative.RawTlsSocket), injected. */
export type ByteSocket = {
  write(bytes: Uint8Array): void;
  onData(cb: (bytes: Uint8Array) => void): void;
  onClose(cb: () => void): void;
  close(): void;
};

export type WebosDeps = {
  /**
   * Open a raw TLS byte stream. Called with NO argument to accept the TV's
   * self-signed cert (the normal path — react-native-tcp-socket does this via
   * rejectUnauthorized:false), or with a PEM to pin that exact certificate.
   */
  rawConnect(caPem?: string): (host: string, port: number, signal: AbortSignal, timeoutMs: number) => Promise<ByteSocket>;
  crypto: WsCrypto;
};

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * One WebSocket connection carrying SSAP JSON messages, correlated by `id`. A
 * PROMPT is intermediate, even when the TV echoes the registration id.
 */
class SsapConn {
  private sock: ByteSocket;
  private closed = false;
  get isClosed() { return this.closed; }
  private crypto: WsCrypto;
  private dec = makeDecoder();
  private waiters = new Map<string, { resolve: (m: WebosMsg) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private promptCb: (() => void) | null = null;
  private id = 0;
  private handshook = false;
  private hsBuf: Uint8Array = new Uint8Array(0);
  private hsSettle: ((ok: boolean) => void) | null = null;
  private expectAccept: string | null = null;

  constructor(sock: ByteSocket, crypto: WsCrypto) {
    this.sock = sock;
    this.crypto = crypto;
    this.sock.onData((b) => this.onBytes(b));
    this.sock.onClose(() => { this.closed = true; this.failAll(new Error('webos socket closed')); });
  }

  /** WS upgrade for `path`. Resolves on the 101. */
  handshakeWs(host: string, path = '/'): Promise<void> {
    const hs = handshake(`${host}:${WEBOS_PORT}`, this.crypto, path);
    this.expectAccept = hs.expectAccept;
    if (this.closed) return Promise.reject(new Error("webos socket closed"));
    return new Promise((resolve, reject) => {
      this.hsSettle = (ok) => (ok ? resolve() : reject(new Error('websocket handshake failed')));
      this.sock.write(hs.request);
    });
  }

  private onBytes(b: Uint8Array): void {
    if (!this.handshook) {
      this.hsBuf = concat(this.hsBuf, b);
      const r = parseHandshakeResponse(this.hsBuf, this.expectAccept);
      if (!r.done) return;
      this.handshook = true;
      const settle = this.hsSettle;
      this.hsSettle = null;
      settle?.(!!r.ok);
      if (r.ok && r.rest && r.rest.length) this.feed(r.rest);
      return;
    }
    this.feed(b);
  }

  private feed(b: Uint8Array): void {
    for (const f of this.dec.push(b)) {
      if (f.opcode === OPCODE.close) { this.close(); return; }
      if (f.opcode === OPCODE.ping || f.opcode === OPCODE.pong) continue;
      if (f.opcode !== OPCODE.text) continue;
      let msg: WebosMsg;
      try { msg = JSON.parse(frameText(f)); } catch { continue; }
      if (isPrompt(msg) && !isRegistered(msg) && msg.type !== 'error') {
        this.promptCb?.();
        continue; // Keep the original register waiter and its deadline.
      }
      const w = msg.id ? this.waiters.get(msg.id) : undefined;
      if (w) {
        clearTimeout(w.timer);
        this.waiters.delete(msg.id!);
        w.resolve(msg);
      }
    }
  }

  private failAll(e: Error): void {
    for (const w of this.waiters.values()) { clearTimeout(w.timer); w.reject(e); }
    this.waiters.clear();
    const settle = this.hsSettle;
    this.hsSettle = null;
    settle?.(false);
  }

  send(text: string): void {
    if (this.closed) throw new Error('webos socket closed');
    this.sock.write(encodeText(text, this.crypto.randomBytes(4)));
  }
  nextId(): string {
    this.id += 1;
    return `cs_${this.id}`;
  }
  await_(id: string, timeoutMs: number): Promise<WebosMsg> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(id); reject(new Error('ssap timeout')); }, timeoutMs);
      this.waiters.set(id, { resolve, reject, timer });
    });
  }
  onPrompt(cb: () => void): void { this.promptCb = cb; }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error('webos socket closed'));
    this.sock.close();
  }
}

export type WebosPairResult = { ok: boolean; clientKey?: string; caPem?: string; error?: string };

/**
 * A managed webOS remote: pairs (on-TV Accept prompt), persists the client-key,
 * and reconnects silently for later commands.
 */
export class WebosSession {
  private host: string;
  private deps: WebosDeps;
  private caPem: string | null;
  private clientKey: string | null;
  private conn: SsapConn | null = null;
  private connecting: Promise<SsapConn> | null = null;
  private session = new AbortController();
  private pointerPath: string | null = null;
  private pointerConn: SsapConn | null = null;
  private pointerOpening: Promise<SsapConn> | null = null;
  private pointerAbort: AbortController | null = null;
  private pointerEpoch = 0;

  constructor(host: string, deps: WebosDeps, creds?: { caPem?: string; clientKey: string }) {
    this.host = host;
    this.deps = deps;
    this.caPem = creds?.caPem ?? null;
    this.clientKey = creds?.clientKey ?? null;
  }

  /** First-time pairing: register → on-TV Accept prompt → client-key to persist.
   *
   *  No certificate fetch first: the TV's self-signed cert is accepted by the
   *  connection itself. An earlier design fetched the cert to pin it BEFORE
   *  connecting, which could not work and made every pairing fail on device
   *  with "could not read this TV's certificate". */
  async pair(onPrompt?: () => void, timeoutMs = 60000): Promise<WebosPairResult> {
    try {
      await this.register(timeoutMs, onPrompt);
      return { ok: true, clientKey: this.clientKey!, caPem: this.caPem ?? undefined };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** Only a registered socket can be shared. Closing the session also retires
   *  the socket while the TV is still considering the registration. */
  private async register(timeoutMs: number, onPrompt?: () => void): Promise<SsapConn> {
    const { signal } = this.session;
    const conn = await this.open(this.caPem ?? undefined, '/', signal);
    const close = () => conn.close();
    signal.addEventListener('abort', close);
    try {
      if (signal.aborted) throw new Error('webos session closed');
      if (onPrompt) conn.onPrompt(onPrompt);
      const id = conn.nextId();
      conn.send(registerMessage(id, this.clientKey ?? undefined));
      const msg = await conn.await_(id, timeoutMs);
      if (signal.aborted || conn.isClosed) throw new Error('webos session closed');
      if (!isRegistered(msg)) throw new Error(msg.error ?? 'Pairing was refused by the TV.');
      const key = clientKeyOf(msg) ?? this.clientKey ?? undefined;
      if (!key) throw new Error('The TV did not return a pairing key.');
      this.clientKey = key;
      this.conn = conn;
      return conn;
    } catch (e) {
      conn.close();
      throw e;
    } finally {
      signal.removeEventListener('abort', close);
    }
  }

  private async open(ca?: string, path = '/', signal?: AbortSignal): Promise<SsapConn> {
    // Bound both the TLS dial and the HTTP upgrade. Native dials can resolve
    // after cancellation, so close late sockets before writing any bytes.
    const dialController = new AbortController();
    const timeoutMs = 6000;
    let conn: SsapConn | undefined;
    let cancel!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      cancel = () => {
        reject(new Error('webos connection cancelled or timed out'));
        dialController.abort();
      };
    });
    const deadline = setTimeout(cancel, timeoutMs);
    signal?.addEventListener('abort', cancel);
    try {
      if (signal?.aborted) throw new Error('webos connection cancelled');
      const dial = this.deps.rawConnect(ca)(this.host, WEBOS_PORT, dialController.signal, timeoutMs).then(raw => {
        if (dialController.signal.aborted) { raw.close(); throw new Error('connection retired'); }
        conn = new SsapConn(raw, this.deps.crypto);
        return conn;
      });
      const socket = await Promise.race([dial, cancelled]);
      if (signal?.aborted) throw new Error('webos connection cancelled');
      await Promise.race([socket.handshakeWs(this.host, path), cancelled]);
      if (socket.isClosed || signal?.aborted) throw new Error('webos connection closed');
      return socket;
    } catch (error) {
      conn?.close();
      throw error;
    } finally {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', cancel);
    }
  }

  /** Registered connection, reconnecting silently with the stored key. */
  private async ensure(): Promise<SsapConn> {
    if (this.conn && !this.conn.isClosed) return this.conn;
    if (!this.clientKey) throw new Error('webos not paired');
    if (!this.connecting) {
      const task = this.register(15000).finally(() => {
        if (this.connecting === task) this.connecting = null;
      });
      this.connecting = task;
    }
    return this.connecting;
  }

  private async request(uri: string, payload?: unknown, signal?: AbortSignal): Promise<WebosMsg> {
    const conn = await this.ensure();
    if (signal?.aborted) throw new Error('pointer cancelled');
    const id = conn.nextId();
    conn.send(requestMessage(id, uri, payload));
    return conn.await_(id, 6000);
  }

  async op(name: string): Promise<{ ok: boolean; error?: string }> {
    const uri = WEBOS_OP_URI[name];
    if (!uri) return { ok: false, error: `unsupported op ${name}` };
    const { signal } = this.session;
    try { await this.request(uri); return { ok: true }; }
    catch (e) { this.drop(signal); return { ok: false, error: (e as Error).message }; }
  }

  /** The TV's installed apps, with icon URLs the TV serves itself. */
  async listApps(): Promise<TvApp[]> {
    const { signal } = this.session;
    try {
      const r = await this.request(WEBOS_LIST_APPS_URI);
      const points = r.payload?.launchPoints;
      if (!Array.isArray(points)) return [];
      const apps: TvApp[] = [];
      for (const p of points) {
        if (!p || typeof p !== 'object') continue;
        const o = p as Record<string, unknown>;
        const id = typeof o.id === 'string' ? o.id : null;
        if (!id) continue;
        const name = typeof o.title === 'string' && o.title ? o.title : id;
        const iconUrl = typeof o.icon === 'string' && o.icon ? o.icon : undefined;
        apps.push({ id, name, iconUrl });
      }
      return apps;
    } catch {
      this.drop(signal);
      return [];
    }
  }

  /** Launch an installed app by its webOS id (from listApps — never a client string). */
  async launchApp(id: string): Promise<{ ok: boolean; error?: string }> {
    const { signal } = this.session;
    try { await this.request(WEBOS_LAUNCH_URI, { id }); return { ok: true }; }
    catch (e) { this.drop(signal); return { ok: false, error: (e as Error).message }; }
  }

  async key(name: string): Promise<{ ok: boolean; error?: string }> {
    const button = WEBOS_KEYS[name];
    if (!button) return { ok: false, error: `unknown key ${name}` };
    const { signal } = this.session;
    try {
      if (!this.pointerPath) {
        const r = await this.request(WEBOS_POINTER_URI);
        if (signal.aborted) throw new Error('webos session closed');
        const path = r.payload?.socketPath;
        if (typeof path !== 'string') throw new Error('no pointer socket path');
        this.pointerPath = path;
      }
      // The pointer socket is a SECOND wss the TV returns. A persistent pointer
      // connection is device-work for the hardware pass; for now open-and-send
      // (correctness over latency).
      const wsPath = this.pointerPath.replace(/^wss?:\/\/[^/]+/, '') || '/';
      const ptr = await this.open(this.caPem ?? undefined, wsPath, signal);
      try {
        if (signal.aborted) throw new Error('webos session closed');
        ptr.send(pointerButtonFrame(button));
      } finally {
        ptr.close();
      }
      return { ok: true };
    } catch (e) {
      this.drop(signal);
      return { ok: false, error: (e as Error).message };
    }
  }

  async movePointer(dx: number, dy: number, current: () => boolean): Promise<{ ok: boolean; error?: string }> {
    try { return await this.pointerCommand(pointerMoveFrame(dx, dy), current); }
    catch { return { ok: false, error: 'invalid pointer movement' }; }
  }
  async scrollPointer(notches: number, current: () => boolean): Promise<{ ok: boolean; error?: string }> {
    try { return await this.pointerCommand(pointerScrollFrame(notches), current); }
    catch { return { ok: false, error: 'invalid pointer scroll' }; }
  }
  clickPointer(current: () => boolean): Promise<{ ok: boolean; error?: string }> {
    return this.pointerCommand(POINTER_CLICK_FRAME, current);
  }
  stopPointer(): void {
    ++this.pointerEpoch;
    this.pointerAbort?.abort(); this.pointerAbort = null;
    this.pointerConn?.close(); this.pointerConn = null; this.pointerOpening = null;
  }
  private async pointerCommand(frame: string, current: () => boolean = () => true): Promise<{ ok: boolean; error?: string }> {
    const epoch = this.pointerEpoch;
    if (!current()) return { ok: true };
    try {
      if (this.pointerConn?.isClosed) this.pointerConn = null;
      if (!this.pointerConn) {
        if (!this.pointerOpening) {
          const controller = new AbortController();
          this.pointerAbort = controller;
          const task = (async () => {
            let path = this.pointerPath;
            if (!path) {
              // The registration channel is shared with ordinary TV controls.
              // Stop waiting immediately without tearing down their socket.
              const cancelled = new Promise<never>((_, reject) => {
                controller.signal.addEventListener('abort', () => reject(new Error('pointer cancelled')), { once: true });
              });
              const r = await Promise.race([this.request(WEBOS_POINTER_URI, undefined, controller.signal), cancelled]);
              if (typeof r.payload?.socketPath !== 'string') throw new Error('no pointer socket path');
              path = r.payload.socketPath;
            }
            // Keep the paired host/port; never follow a TV-provided destination.
            const wsPath = path.replace(/^wss?:\/\/[^/]+/, '') || '/';
            if (!wsPath.startsWith('/') || /[\r\n]/.test(wsPath)) throw new Error('invalid pointer path');
            if (controller.signal.aborted) throw new Error('pointer cancelled');
            const ptr = await this.open(this.caPem ?? undefined, wsPath, controller.signal);
            if (epoch !== this.pointerEpoch) { ptr.close(); throw new Error('pointer cancelled'); }
            this.pointerPath = path; this.pointerConn = ptr; return ptr;
          })();
          this.pointerOpening = task;
          void task.finally(() => { if (this.pointerOpening === task) { this.pointerOpening = null; this.pointerAbort = null; } }).catch(() => {});
        }
        await this.pointerOpening;
      }
      if (epoch === this.pointerEpoch && current()) this.pointerConn?.send(frame);
      return { ok: true };
    } catch (e) {
      if (epoch === this.pointerEpoch) this.drop();
      return { ok: false, error: (e as Error).message };
    }
  }

  private drop(signal?: AbortSignal): void {
    // Old commands can reject after a replacement has already started.
    if (signal?.aborted) return;
    this.stopPointer();
    this.session.abort();
    this.session = new AbortController();
    this.connecting = null;
    try { this.conn?.close(); } catch {}
    this.conn = null;
    this.pointerPath = null;
  }
  close(): void { this.drop(); }
}
