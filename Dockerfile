FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg git ca-certificates python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
RUN node --check src/sticker-brand.js && node --check src/index.js && node --check src/sound-sticker.js && node --input-type=module -e "import { installSoundStickerProto } from './src/sticker-proto.js'; installSoundStickerProto();" && node --input-type=module -e "import * as wa from 'baileys'; if (typeof wa.makeWASocket !== 'function' && typeof wa.default !== 'function') throw Error('Missing socket export'); if (typeof wa.useMultiFileAuthState !== 'function') throw Error('Missing auth export');" && mkdir -p /app/auth && chown -R node:node /app/auth
USER node
CMD ["npm","start"]
