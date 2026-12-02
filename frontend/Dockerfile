FROM node:22-alpine AS base
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS builder
ARG BACKEND_API_URL=http://127.0.0.1:8000
ENV BACKEND_API_URL=${BACKEND_API_URL}
ARG NEXT_PUBLIC_TRACKING_BASE_URL=
ENV NEXT_PUBLIC_TRACKING_BASE_URL=${NEXT_PUBLIC_TRACKING_BASE_URL}
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM base AS runner
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nextjs

COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
COPY --chown=nextjs:nodejs cluster.mjs ./cluster.mjs

USER nextjs
EXPOSE 3000
CMD ["node", "cluster.mjs"]
