FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg git ca-certificates python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN git config --global url."https://github.com/".insteadOf "ssh://git@github.com/" && \
    git config --global --add url."https://github.com/".insteadOf "git@github.com:"
RUN npm install --omit=dev --no-audit --no-fund
COPY src ./src
RUN node --check src/index.js && mkdir -p /app/auth && chown -R node:node /app/auth
USER node
CMD ["npm","start"]
