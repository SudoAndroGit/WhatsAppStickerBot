FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg git ca-certificates python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
RUN node --test src/eternal-store.test.js && node --check src/sticker-brand.js && node --check src/index.js && node --check src/sound-sticker.js && node --input-type=module -e "import { installSoundStickerProto } from './src/sticker-proto.js'; installSoundStickerProto();" && node --input-type=module -e "import * as wa from 'baileys'; if (typeof wa.makeWASocket !== 'function' && typeof wa.default !== 'function') throw Error('Missing socket export'); if (typeof wa.useMultiFileAuthState !== 'function') throw Error('Missing auth export'); if (typeof wa.fetchLatestWaWebVersion !== 'function') throw Error('Missing web version resolver');" && mkdir -p /app/auth && chown -R node:node /app/auth
RUN ffmpeg -hide_banner -loglevel error -f lavfi -i color=c=red:s=512x512:d=0.1 -frames:v 1 -c:v libwebp -threads 1 /tmp/eternal-test.webp && node --input-type=module -e "import assert from 'node:assert/strict'; import { readFileSync } from 'node:fs'; import { brandSticker, checkBrand } from './src/sticker-brand.js'; const branded=brandSticker(readFileSync('/tmp/eternal-test.webp')); const meta=checkBrand(branded); assert.equal(meta['sticker-pack-name'],'🌸 ⋆ Eternal Stickers ⋆ 🌸'); assert.equal(meta['sticker-pack-publisher'],'🌸 creador por andro x ka-chito! 🌸'); assert.ok(brandSticker(branded).equals(branded)); console.log('[EXIF] Firma Eternal verificada');" && rm /tmp/eternal-test.webp
USER node
CMD ["npm","start"]
