FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@12.15.0 --activate
COPY pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY apps/admin-ui ./apps/admin-ui
RUN pnpm install --filter @tomato/admin-ui... --no-frozen-lockfile && pnpm --filter @tomato/admin-ui build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/admin-ui/.next/standalone ./
COPY --from=build /app/apps/admin-ui/.next/static ./apps/admin-ui/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/admin-ui/server.js"]
