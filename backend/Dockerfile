FROM node:24-alpine AS build
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
RUN npm ci
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json ./
COPY src ./src
# prisma (the CLI) is a runtime dependency, so `prisma migrate deploy` survives the prune
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
RUN apk add --no-cache openssl
ENV NODE_ENV=production
# scrypt PIN checks run on the libuv pool; more threads = more concurrent USSD logins
ENV UV_THREADPOOL_SIZE=16
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY data ./data
COPY public ./public
COPY scripts ./scripts
COPY package.json ./
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]
