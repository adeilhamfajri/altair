// Altair web engine: finds a device through the ID server, joins it on the relay, proves
// its identity, encrypts, signs in, and carries video, cursor and input. No UI in here.
import { create, toBinary, fromBinary } from '@bufbuild/protobuf';
import { decompress } from 'fzstd';
import * as M from './gen/message_pb.js';
import * as R from './gen/rendezvous_pb.js';
import { Socket } from './socket.js';
import { fromBase64, openSigned, sha256, startSession } from './crypto.js';
import { isNumpad, keyCode } from './keys.js';

const VERSION = '1.5.5';
const CK = M.ControlKey;
const CODECS = {
  av1s: { codec: 'av01.0.13M.08', ability: 'abilityAv1' },
  vp9s: { codec: 'vp09.00.51.08', ability: 'abilityVp9' },
  vp8s: { codec: 'vp8', ability: 'abilityVp8' },
  h264s: { codec: 'avc1.640033', ability: 'abilityH264' },
};

let abilities;
/** Which video formats this browser can decode. */
export function decodable() {
  return (abilities ??= (async () => {
    const ok = {};
    if (typeof VideoDecoder === 'undefined') return ok;
    await Promise.all(Object.entries(CODECS).map(async ([name, c]) => {
      try { ok[name] = (await VideoDecoder.isConfigSupported({ codec: c.codec, optimizeForLatency: true })).supported; } catch { ok[name] = false; }
    }));
    return ok;
  })());
}

export class Session extends EventTarget {
  /** cfg: { idServer, relayServer, key } with ws(s):// addresses and the server's public key. */
  constructor(cfg, id) {
    super();
    this.cfg = cfg; this.id = id.replace(/\s+/g, ''); this.peer = null; this.display = 0; this.closed = false;
    this.cursors = new Map(); this.decoder = null; this.pressed = new Map(); this.quality = M.ImageQuality.Balanced;
    this.stats = { frames: 0, bytes: 0, delay: 0 };
  }
  #emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  #fail(code, text) { if (!this.closed) { this.close(true); this.#emit('error', { code, text }); } }

  async connect() {
    try {
      this.#emit('state', 'finding');
      const found = await this.#find();
      if (this.closed) return;
      this.#emit('state', 'joining');
      const s = (this.sock = await Socket.open(this.cfg.relayServer));
      if (this.closed) return s.close();
      s.send(this.#rdv({ case: 'requestRelay', value: create(R.RequestRelaySchema, { licenceKey: this.cfg.key, id: this.id, uuid: found.uuid }) }));
      await this.#secure(found.pk);
      s.onclose = () => this.#fail('closed');
      s.listen((d) => { if (d.length > 1) this.#onMessage(fromBinary(M.MessageSchema, d)); });
    } catch (e) { this.#fail(e.message, e.detail); }
  }

  #rdv(union) { return toBinary(R.RendezvousMessageSchema, create(R.RendezvousMessageSchema, { union })); }

  async #find() {
    // Browsers cannot connect to a device directly, so ask for the relay from the start.
    for (let i = 1; i <= 3 && !this.closed; i++) {
      const s = await Socket.open(this.cfg.idServer);
      try {
        s.send(this.#rdv({ case: 'punchHoleRequest', value: create(R.PunchHoleRequestSchema, {
          id: this.id, natType: R.NatType.SYMMETRIC, licenceKey: this.cfg.key, connType: R.ConnType.DEFAULT_CONN, version: VERSION, forceRelay: true }) }));
        const end = Date.now() + 4000 * i;
        for (let d; (d = await s.next(Math.max(1, end - Date.now()))); ) {
          const u = fromBinary(R.RendezvousMessageSchema, d).union;
          if (u.case === 'relayResponse') {
            if (u.value.refuseReason) throw Object.assign(new Error('refused'), { detail: u.value.refuseReason });
            return { uuid: u.value.uuid, pk: u.value.union.case === 'pk' ? u.value.union.value : new Uint8Array() };
          }
          if (u.case === 'punchHoleResponse') {
            const p = u.value;
            if (p.otherFailure) throw Object.assign(new Error('refused'), { detail: p.otherFailure });
            if (p.socketAddr.length) return { uuid: await this.#askRelay(p.relayServer), pk: p.pk };
            throw new Error({ [R.PunchHoleResponse_Failure.ID_NOT_EXIST]: 'no-id', [R.PunchHoleResponse_Failure.OFFLINE]: 'offline', [R.PunchHoleResponse_Failure.LICENSE_MISMATCH]: 'server-key' }[p.failure] ?? 'refused');
          }
        }
      } finally { s.close(); }
    }
    throw new Error('timeout');
  }

  async #askRelay(relayServer) {
    const uuid = crypto.randomUUID();
    const s = await Socket.open(this.cfg.idServer);
    try {
      s.send(this.#rdv({ case: 'requestRelay', value: create(R.RequestRelaySchema, { id: this.id, uuid, relayServer, secure: true }) }));
      for (let d; (d = await s.next(12000)); ) {
        const u = fromBinary(R.RendezvousMessageSchema, d).union;
        if (u.case === 'relayResponse') {
          if (u.value.refuseReason) throw Object.assign(new Error('refused'), { detail: u.value.refuseReason });
          return uuid;
        }
      }
      throw new Error('timeout');
    } finally { s.close(); }
  }

  /** The ID server vouches for the device's key and the device signs its session key with it.
   *  Anything that does not verify ends the attempt: there is no unencrypted fallback. */
  async #secure(signedPk) {
    const identity = (signed, by) => {
      const raw = by && openSigned(signed, by);
      const v = raw && fromBinary(R.IdPkSchema, raw);
      return v && v.id === this.id && v.pk.length === 32 ? v : null;
    };
    const device = identity(signedPk, fromBase64(this.cfg.key));
    if (!device) throw new Error('identity');
    const d = await this.sock.next(20000);
    if (!d) throw new Error('timeout');
    const u = fromBinary(M.MessageSchema, d).union;
    const eph = u.case === 'signedId' ? identity(u.value.id, device.pk) : null;
    if (!eph) throw new Error('identity');
    const k = startSession(eph.pk, eph.kxVersion);
    this.#send({ case: 'publicKey', value: create(M.PublicKeySchema, { asymmetricValue: k.pk, symmetricValue: k.sealed, kxVersion: k.picked }) });
    this.sock.cipher = k.cipher;
  }

  #send(union) { this.sock?.send(toBinary(M.MessageSchema, create(M.MessageSchema, { union }))); }
  #misc(union) { this.#send({ case: 'misc', value: create(M.MiscSchema, { union }) }); }

  async login(password) {
    const can = await decodable();
    if (!Object.values(can).some(Boolean)) return this.#fail('no-video');
    const decoding = create(M.SupportedDecodingSchema, { prefer: M.SupportedDecoding_PreferCodec[can.av1s || can.vp9s ? 'Auto' : can.vp8s ? 'VP8' : 'H264'] });
    // VP8, VP9 and AV1 are always offered by the peer; H.264 only matters where those are missing.
    for (const [n, c] of Object.entries(CODECS)) if (can[n] && (n !== 'h264s' || !(can.vp9s || can.vp8s))) decoding[c.ability] = 1;
    this.can = can;
    const yes = M.OptionMessage_BoolOption.Yes;
    this.#emit('state', 'login');
    this.#send({ case: 'loginRequest', value: create(M.LoginRequestSchema, {
      username: this.id, password: password ? sha256(sha256(password, this.hash.salt), this.hash.challenge) : new Uint8Array(),
      myId: this.cfg.myId ?? 'web', myName: this.cfg.myName ?? 'Altair Web', myPlatform: 'Web', version: VERSION, videoAckRequired: true,
      sessionId: crypto.getRandomValues(new BigUint64Array(1))[0],
      option: create(M.OptionMessageSchema, { imageQuality: this.quality, supportedDecoding: decoding, disableAudio: yes, disableClipboard: yes }) }) });
  }
  send2fa(code) { this.#send({ case: 'auth2fa', value: create(M.Auth2FASchema, { code }) }); }

  #onMessage({ union: u }) {
    const v = u.value;
    switch (u.case) {
      case 'hash': this.hash = v; this.#emit('password', {}); break;
      case 'loginResponse':
        if (v.union.case === 'peerInfo') this.#onPeer(v.union.value, true);
        else this.#emit('login-error', v.union.value ?? '');
        break;
      case 'peerInfo': this.#onPeer({ ...this.peer, displays: v.displays }, false); break;
      case 'videoFrame': this.#onVideo(v); break;
      case 'testDelay':
        this.stats.delay = v.lastDelay;
        if (!v.fromClient) this.#send(u);
        break;
      case 'cursorData': this.#onCursor(v); break;
      case 'cursorId': { const c = this.cursors.get(v); if (c) this.#emit('cursor', c); break; }
      case 'messageBox': this.#emit('notice', { title: v.title, text: v.text }); break;
      case 'misc': this.#onMisc(v.union); break;
    }
  }
  #onPeer(p, first) {
    this.peer = p;
    if (first) this.display = p.currentDisplay;
    this.#emit(first ? 'ready' : 'displays', p);
  }
  #onMisc(u) {
    if (u.case === 'closeReason') this.#fail('peer', u.value);
    else if (u.case === 'permissionInfo') this.#emit('permission', { name: M.PermissionInfo_Permission[u.value.permission], enabled: u.value.enabled });
    else if (u.case === 'switchDisplay') {
      const d = u.value;
      this.display = d.display;
      if (this.peer) this.peer.displays[d.display] = Object.assign(this.peer.displays[d.display] ?? {}, { x: d.x, y: d.y, width: d.width, height: d.height, cursorEmbedded: d.cursorEmbedded });
      this.#emit('displays', this.peer);
    }
  }
  #onCursor(c) {
    let rgba;
    try { rgba = decompress(c.colors); } catch { return; }
    if (!c.width || !c.height || rgba.length < c.width * c.height * 4) return;
    const cur = { rgba: rgba.subarray(0, c.width * c.height * 4), width: c.width, height: c.height, hotx: c.hotx, hoty: c.hoty };
    this.cursors.set(c.id, cur);
    this.#emit('cursor', cur);
  }

  #onVideo(v) {
    const ack = () => this.#misc({ case: 'videoReceived', value: true });
    const { case: kind, value } = v.union;
    if (v.display !== this.display || !CODECS[kind] || !value?.frames) return ack();
    if (!this.decoder || this.decoder.kind !== kind || this.decoder.display !== v.display || this.decoder.state === 'closed') this.#newDecoder(kind, v.display);
    const d = this.decoder;
    for (const f of value.frames) {
      this.stats.bytes += f.data.length;
      if (!d.gotKey && !f.key) { this.#refresh(); continue; }
      d.gotKey = true;
      try { d.dec.decode(new EncodedVideoChunk({ type: f.key ? 'key' : 'delta', timestamp: d.ts++ * 1000, data: f.data })); } catch { this.#broken(d); break; }
    }
    // Acknowledge once the decoder keeps up: the peer paces itself by this.
    if (d.dec.state !== 'configured' || d.dec.decodeQueueSize < 3) ack(); else d.dec.addEventListener('dequeue', ack, { once: true });
  }
  #newDecoder(kind, display) {
    if (this.decoder && this.decoder.dec.state !== 'closed') this.decoder.dec.close();
    const d = (this.decoder = { kind, display, ts: 0, gotKey: false });
    d.dec = new VideoDecoder({
      output: (frame) => { if (this.decoder === d && !this.closed) { this.stats.frames++; this.#emit('frame', frame); } else frame.close(); },
      error: () => this.#broken(d),
    });
    d.dec.configure({ codec: CODECS[kind].codec, optimizeForLatency: true });
  }
  #broken(d) { if (this.decoder === d) { this.decoder = null; this.#refresh(); } }
  #refresh() {
    const now = Date.now();
    if (now - (this.asked ?? 0) < 1000) return;
    this.asked = now;
    this.#misc({ case: 'refreshVideo', value: true });
  }

  setQuality(q) {
    this.quality = M.ImageQuality[q];
    this.#misc({ case: 'option', value: create(M.OptionMessageSchema, { imageQuality: this.quality }) });
  }
  selectDisplay(i) {
    this.releaseKeys();
    this.#misc({ case: 'switchDisplay', value: create(M.SwitchDisplaySchema, { display: i }) });
    this.#misc({ case: 'captureDisplays', value: create(M.CaptureDisplaysSchema, { set: [i] }) });
    this.display = i;
    this.#refresh();
    this.#emit('displays', this.peer);
  }

  // --- input ---
  static mods(e) { return [e.altKey && CK.Alt, e.shiftKey && CK.Shift, e.ctrlKey && CK.Control, e.metaKey && CK.Meta].filter(Boolean); }
  /** type: move | down | up | wheel; x, y in pixels of the shown display (wheel: steps). button: 1 left, 2 right, 4 middle, 8 back, 16 forward. */
  mouse(type, x, y, button = 0, mods = []) {
    const d = this.peer?.displays[this.display];
    if (!d) return;
    const wheel = type === 'wheel';
    const t = { move: 0, down: 1, up: 2, wheel: 3 }[type];
    this.#send({ case: 'mouseEvent', value: create(M.MouseEventSchema, { mask: t | (button << 3), x: Math.round(wheel ? x : x + d.x), y: Math.round(wheel ? y : y + d.y), modifiers: mods }) });
  }
  /** Forwards a KeyboardEvent; returns false when the key has no equivalent. */
  key(e, down) {
    const chr = keyCode(this.peer?.platform, e.code);
    if (chr === undefined) {
      const ck = CONTROL[e.key];
      if (ck) { this.control(ck, down, Session.mods(e)); return true; }
      if (e.key.length === 1) { if (down) this.type(e.key); return true; }
      return false;
    }
    if (down) this.pressed.set(e.code, chr); else this.pressed.delete(e.code);
    const locks = [];
    if (e.getModifierState?.('CapsLock')) locks.push(CK.CapsLock);
    if (isNumpad(e.code) && e.getModifierState?.('NumLock')) locks.push(CK.NumLock);
    this.#key({ down, union: { case: 'chr', value: chr }, mode: M.KeyboardMode.Map, modifiers: locks });
    return true;
  }
  #key(init) { this.#send({ case: 'keyEvent', value: create(M.KeyEventSchema, init) }); }
  control(name, down, modifiers = [], press = false) { this.#key({ down, press, union: { case: 'controlKey', value: typeof name === 'string' ? CK[name] : name }, mode: M.KeyboardMode.Legacy, modifiers }); }
  /** Text from an on-screen keyboard, whatever the layout. */
  type(text) { this.#key({ down: true, press: true, union: { case: 'seq', value: text }, mode: M.KeyboardMode.Legacy }); }
  /** Presses the physical keys in order and lets go in reverse, e.g. ['AltLeft', 'Tab']. */
  combo(codes) {
    const ev = (code) => ({ code, key: code });
    for (const c of codes) this.key(ev(c), true);
    for (const c of [...codes].reverse()) this.key(ev(c), false);
  }
  /** Lets go of everything still held, for when the page loses focus. */
  releaseKeys() {
    for (const [code] of [...this.pressed]) this.key({ code, key: code }, false);
  }

  close(quiet) {
    if (this.closed) return;
    this.releaseKeys();
    this.closed = true;
    if (this.decoder && this.decoder.dec.state !== 'closed') this.decoder.dec.close();
    if (this.sock) { this.sock.onclose = null; this.sock.close(); }
    if (!quiet) this.#emit('closed');
  }
}

const CONTROL = { Backspace: CK.Backspace, Enter: CK.Return, Tab: CK.Tab, Escape: CK.Escape, Delete: CK.Delete, Home: CK.Home, End: CK.End, PageUp: CK.PageUp, PageDown: CK.PageDown,
  ArrowUp: CK.UpArrow, ArrowDown: CK.DownArrow, ArrowLeft: CK.LeftArrow, ArrowRight: CK.RightArrow, Shift: CK.Shift, Control: CK.Control, Alt: CK.Alt, Meta: CK.Meta };
