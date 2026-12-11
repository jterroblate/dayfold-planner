FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-fund --no-audit
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts --no-fund --no-audit

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates lsof openssl \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /var/lib/dayfold && chown node:node /var/lib/dayfold && chmod 700 /var/lib/dayfold
WORKDIR /app
COPY --from=build --chown=node:node /app/ ./
# Keep both the database directory and its sibling lease directory inside the
# persistent, node-owned volume. The lease must survive container restarts too.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 PLANNER_DATA_DIR=/var/lib/dayfold/data PLANNER_NOTIFICATIONS=off
USER node
VOLUME ["/var/lib/dayfold"]
EXPOSE 4173
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD node -e "fetch('http://127.0.0.1:'+Number(process.env.PORT??4173)+'/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server/index.mjs"]
