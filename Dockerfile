FROM node:24-bookworm-slim AS server-build
WORKDIR /app
COPY AetherTalk-BE/package*.json ./
RUN npm ci
COPY AetherTalk-BE/tsconfig*.json ./
COPY AetherTalk-BE/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim AS server
WORKDIR /app
COPY --from=server-build /app/package.json ./
COPY --from=server-build /app/node_modules ./node_modules
COPY --from=server-build /app/dist ./dist
COPY AetherTalk-BE/migrations ./migrations
ENV NODE_ENV=production
USER node
CMD ["node", "dist/index.js"]

FROM node:24-bookworm-slim AS client-build
WORKDIR /app
COPY AetherTalk-Web-FE/package*.json ./
RUN npm ci
COPY AetherTalk-Web-FE/ ./
ENV VITE_SAME_ORIGIN=true
RUN npm run build

FROM caddy:2-alpine AS gateway
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=client-build /app/dist /srv
