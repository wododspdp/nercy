# Static demo behind nginx. The app has no backend at all: state lives in the
# tab's memory, so the image is exactly the built `dist` and nothing else.
#
# The build runs INSIDE the image (multi-stage), so the server does not depend on a
# local node version or on someone forgetting to rebuild before copying.
FROM node:22-alpine AS build
WORKDIR /app

# manifests first — the layer stays cached while dependencies do not change
COPY package.json ./
RUN npm install --no-audit --no-fund

COPY . .

# tsconfig.json extends ../../tsconfig.base.json, which is not in the docker context:
# the context is apps/demo, and COPY cannot reach above it. Replace it with a standalone one.
RUN cp tsconfig.standalone.json tsconfig.json

# DEMO_BASE is passed from compose when the demo lives under a sub-path of another site
ARG DEMO_BASE=/
ENV DEMO_BASE=$DEMO_BASE
RUN npm run build

# LEAK GUARD INSIDE THE BUILD. If a client string got into the bundle, the image
# must not build at all: a check done "sometime later on my own machine" is a
# check that will one day be skipped.
RUN node tools/verify-bundle.mjs dist

FROM nginx:1.27-alpine
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

# healthcheck inside the image: Traefik and compose see real readiness,
# not just "the container started"
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

EXPOSE 80
