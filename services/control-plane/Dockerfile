FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.15.0 --activate
COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY config ./config
COPY packages/contracts ./packages/contracts
COPY services/control-plane ./services/control-plane
RUN pnpm install --filter @tomato/control-plane... --no-frozen-lockfile && pnpm --filter @tomato/contracts build && pnpm --filter @tomato/control-plane build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/config ./config
COPY --from=build /app/packages/contracts ./packages/contracts
COPY --from=build /app/services/control-plane ./services/control-plane
USER node
EXPOSE 8081
CMD ["node", "services/control-plane/dist/server.js"]
