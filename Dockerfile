FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN SCARF_ANALYTICS=false npm ci --no-audit

COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src/ ./src/
RUN npm run build

# Copy only installed modules. Keep npm logs and caches out of every runtime layer.
FROM node:22-alpine AS production-dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN SCARF_ANALYTICS=false npm ci --omit=dev --no-audit

FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

COPY package.json package-lock.json ./
COPY --from=production-dependencies /app/node_modules ./node_modules

COPY --from=builder /app/dist ./dist

# Keep the local backend usable when explicitly running in development mode.
RUN mkdir -p /app/static/uploads && chown node:node /app/static/uploads
USER node

EXPOSE 8080

CMD ["node", "dist/main.js"]
