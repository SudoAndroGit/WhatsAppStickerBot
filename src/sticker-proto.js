import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { proto } from 'baileys';

// Resolve the same protobuf runtime used by our pinned Baileys release.
const require = createRequire(import.meta.url);
const baileysRequire = createRequire(require.resolve('baileys'));
const { Reader } = baileysRequire('protobufjs/minimal');
const Sticker = proto.Message.StickerMessage;
const Audio = proto.Message.AudioMessage;
const tag = (26 << 3) | 2;

export function installSoundStickerProto() {
  if (Sticker.__soundStickerPatch) return;
  if (!Sticker.prototype || !Audio?.encode) throw Error('Unsupported Baileys protobuf');
  if (!('audioMessage' in Sticker.prototype)) {
    const encode = Sticker.encode;
    const decode = Sticker.decode;
    const fromObject = Sticker.fromObject;
    const toObject = Sticker.toObject;

    Sticker.encode = function(message, writer) {
      const out = encode.call(this, message, writer);
      if (message.audioMessage != null) {
        Audio.encode(message.audioMessage, out.uint32(tag).fork()).ldelim();
      }
      return out;
    };

    Sticker.decode = function(input, length) {
      const reader = input instanceof Reader ? input : Reader.create(input);
      const start = reader.pos;
      const message = decode.call(this, reader, length);
      const scan = Reader.create(reader.buf.subarray(start, reader.pos));
      while (scan.pos < scan.len) {
        const field = scan.uint32();
        if (field === tag) message.audioMessage = Audio.decode(scan, scan.uint32());
        else scan.skipType(field & 7);
      }
      return message;
    };

    Sticker.fromObject = function(object) {
      const message = fromObject.call(this, object);
      if (object.audioMessage != null) message.audioMessage = Audio.fromObject(object.audioMessage);
      return message;
    };

    Sticker.toObject = function(message, options) {
      const object = toObject.call(this, message, options);
      if (message.audioMessage != null) object.audioMessage = Audio.toObject(message.audioMessage, options);
      return object;
    };
  }
  Object.defineProperty(Sticker, '__soundStickerPatch', {value:true});

  // Verify actual field number, ordinary sticker compatibility and nested encoding.
  const sample = {mimetype:'image/webp',isAnimated:true,audioMessage:{mimetype:'audio/ogg; codecs=opus',seconds:2,ptt:false}};
  const raw = Sticker.encode(Sticker.fromObject(sample)).finish();
  const reader = Reader.create(raw);
  let found = false;
  while (reader.pos < reader.len) {
    const field = reader.uint32();
    if (field === tag) {
      const clip = Audio.decode(reader, reader.uint32());
      assert.equal(clip.seconds, 2);
      found = true;
    } else reader.skipType(field & 7);
  }
  assert.ok(found, 'Missing embedded audio field 26');
  const nested = proto.Message.fromObject({stickerMessage:sample});
  const decoded = proto.Message.decode(proto.Message.encode(nested).finish());
  assert.equal(decoded.stickerMessage.audioMessage.seconds, 2);
  assert.equal(decoded.stickerMessage.isAnimated, true);
  const ordinary = proto.Message.decode(proto.Message.encode({stickerMessage:{mimetype:'image/webp'}}).finish());
  assert.ok(!ordinary.stickerMessage.audioMessage);
  console.log('[PROTO] Prueba local campo 26 OK');
}
