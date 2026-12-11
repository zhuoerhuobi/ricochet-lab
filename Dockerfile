FROM node:22-alpine AS builder
WORKDIR /game
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/engine/package.json packages/engine/
COPY packages/runtime/package.json packages/runtime/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
RUN npm ci
COPY tsconfig*.json ./
COPY packages/ packages/
COPY bots/ bots/
COPY agents/ agents/
COPY skills/ skills/
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /game
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/engine/package.json packages/engine/
COPY packages/runtime/package.json packages/runtime/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
ENV NODE_ENV=production
RUN npm ci --omit=dev --ignore-scripts && mkdir -p arena-data runs && chown node:node arena-data runs
COPY --from=builder /game/packages/shared/dist packages/shared/dist
COPY --from=builder /game/packages/engine/dist packages/engine/dist
COPY --from=builder /game/packages/runtime/dist packages/runtime/dist
COPY --from=builder /game/packages/server/dist packages/server/dist
COPY --from=builder /game/packages/web/dist packages/web/dist
COPY --from=builder /game/packages/server/templates packages/server/templates
COPY --from=builder /game/packages/web/public/brand packages/web/public/brand
COPY --from=builder /game/bots bots/
COPY --from=builder /game/agents agents/
COPY --from=builder /game/skills skills/
USER node
EXPOSE 4173
HEALTHCHECK --interval=20s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:4173/api/v2/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "packages/server/dist/index.js", "--host", "0.0.0.0", "--port", "4173"]
