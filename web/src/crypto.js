// Session encryption as spoken by the desktop and mobile apps (hbb_common::tcp).
import nacl from 'tweetnacl';
import { xsalsa20poly1305 } from '@noble/ciphers/salsa';
import { blake2b } from '@noble/hashes/blake2b';
import { sha256 as sha } from '@noble/hashes/sha2';

const utf8 = new TextEncoder();
export const KX_LATEST = 1;
export const sha256 = (...parts) => {
  const h = sha.create();
  for (const p of parts) h.update(typeof p === 'string' ? utf8.encode(p) : p);
  return h.digest();
};
export const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** Content of a message signed by `pk`, or null when the signature does not hold. */
export const openSigned = (signed, pk) => (signed.length < 64 ? null : nacl.sign.open(signed, pk));

const u32 = (n) => new Uint8Array(new Uint32Array([n]).buffer);

function subkey(key, direction, t) {
  const h = blake2b.create({ dkLen: 32, key });
  for (const p of [utf8.encode('rdkx-spl'), Uint8Array.of(direction), u32(t.advertised), u32(t.picked), t.initiatorPk, t.responderPk]) h.update(p);
  return h.digest();
}

/** A fresh session key sealed to the peer, and the cipher both sides then use. */
export function startSession(peerPk, advertised) {
  const pair = nacl.box.keyPair();
  const key = nacl.randomBytes(32);
  const sealed = nacl.box(key, new Uint8Array(24), peerPk, pair.secretKey);
  const picked = Math.min(advertised, KX_LATEST);
  return { pk: pair.publicKey, sealed, picked, cipher: makeCipher(key, true, { initiatorPk: pair.publicKey, responderPk: peerPk, advertised, picked }) };
}

export function makeCipher(key, initiator, t) {
  let send = key, recv = key;
  if (t.picked >= 1) {
    const a = subkey(key, 1, t), b = subkey(key, 2, t);
    [send, recv] = initiator ? [a, b] : [b, a];
  }
  let sent = 0n, received = 0n;
  const nonce = (n) => {
    const b = new Uint8Array(24);
    new DataView(b.buffer).setBigUint64(0, n, true);
    return b;
  };
  return {
    seal: (data) => xsalsa20poly1305(send, nonce(++sent)).encrypt(data),
    // The peer sends one-byte frames in the clear and does not count them.
    open: (data) => (data.length <= 1 ? data : xsalsa20poly1305(recv, nonce(++received)).decrypt(data)),
  };
}
