FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.15.0 --activate
COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY services/mock-provider ./services/mock-provider
RUN pnpm install --filter @tomato/mock-provider... --no-frozen-lockfile && pnpm --filter @tomato/contracts build && pnpm --filter @tomato/mock-provider build

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts ./packages/contracts
COPY --from=build /app/services/mock-provider ./services/mock-provider
USER node
EXPOSE 8090
CMD ["node", "services/mock-provider/dist/server.js"]
