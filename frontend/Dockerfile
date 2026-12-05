FROM oven/bun:1.4.4 AS build

# The default build uses the live adapter at /api, which Caddy proxies to the backend service
# (see Caddyfile and the root compose.yaml). For a standalone mock-only image:
#   docker build --build-arg VITE_API_BASE_URL=mock frontend
ARG VITE_API_BASE_URL=/api
ARG VITE_SITE_ORIGIN=
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
ENV VITE_SITE_ORIGIN=$VITE_SITE_ORIGIN

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run --bun build

FROM caddy:2.11.9-alpine AS runtime

COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv

EXPOSE 80 443
