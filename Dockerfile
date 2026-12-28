# syntax=docker/dockerfile:1.7
#
# Mailora production images (ADR-0018). One Dockerfile, two targets:
#   app  – the API, the worker, migrations and the admin CLI (Node, no dev tools)
#   web  – Nginx serving the built web app and proxying the API
#
#   docker build --target app -t mailora-app .
#   docker build --target web -t mailora-web .

# Pinned by digest (AUD-311): see docs/deployment/operations.md, "Updating base images".
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
ARG NGINX_IMAGE=nginx:1.29-alpine@sha256:5616878291a2eed594aee8db4dade5878cf7edcb475e59193904b198d9b830de

# ---- build: install everything, compile every workspace ----------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/email/package.json packages/email/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN npm run build
# Help and guides: the customer-facing part of docs/, served at /docs/.
COPY docs docs
# The containers do not run as root, so a clone made with a strict umask must
# still give them files they can read: hence the chmod.
RUN npm run help:build \
 && chmod -R a+rX apps/api/drizzle apps/api/public apps/api/dist packages apps/web/dist docs/.vitepress/help

# ---- app: production dependencies of the API and its packages only -----------
FROM ${NODE_IMAGE} AS app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/email/package.json packages/email/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --no-audit --no-fund \
      -w @mailora/api -w @mailora/shared -w @mailora/email \
 && npm cache clean --force \
 && chmod a+r package.json packages/*/package.json apps/*/package.json
COPY --from=build /src/packages/shared/dist packages/shared/dist
COPY --from=build /src/packages/email/dist packages/email/dist
COPY --from=build /src/apps/api/dist apps/api/dist
COPY --from=build /src/apps/api/drizzle apps/api/drizzle
COPY --from=build /src/apps/api/public apps/api/public
# Image-library files (ADR-0022) when IMAGE_STORAGE=disk: the images volume is
# mounted here, and a new named volume takes this owner.
RUN mkdir -p /var/lib/mailora/images /var/lib/mailora/exports \
  && chown node:node /var/lib/mailora/images /var/lib/mailora/exports \
  && chmod 700 /var/lib/mailora/exports
WORKDIR /app/apps/api
USER node
EXPOSE 3000
# The worker runs the same image with `node dist/worker.js`; migrations with
# `node dist/db/migrate.js`; the admin CLI with `node dist/cli/admin.js`.
CMD ["node", "dist/server.js"]

# ---- web: Nginx with the static app and the Mailora site config ---------------
FROM ${NGINX_IMAGE} AS web
COPY --from=build /src/apps/web/dist /usr/share/nginx/mailora
COPY --from=build /src/docs/.vitepress/help/dist /usr/share/nginx/mailora/docs
COPY deploy/nginx/nginx.conf /etc/nginx/nginx.conf
COPY deploy/nginx/mailora-common.conf deploy/nginx/mailora-proxy.conf deploy/nginx/mailora-headers.conf /etc/nginx/
COPY deploy/nginx/site-http.conf.template deploy/nginx/site-https.conf.template deploy/nginx/tracking-host.conf.template /etc/nginx/mailora-templates/
COPY deploy/nginx/40-mailora-site.sh /docker-entrypoint.d/40-mailora-site.sh
# Source maps stay out of the public site.
RUN find /usr/share/nginx/mailora -name '*.map' -type f -delete \
 && chmod +x /docker-entrypoint.d/40-mailora-site.sh \
 && rm -f /etc/nginx/conf.d/default.conf \
 && mkdir -p /var/www/certbot
EXPOSE 80 443
