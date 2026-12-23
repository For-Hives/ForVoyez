ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-slim AS base

ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"

WORKDIR /usr/src/app

# pnpm version is pinned by the "packageManager" field of package.json;
# download it at build time so `pnpm run launch` needs no network at start:
# corepack fetches the package, the first run of pnpm fetches its binary
RUN npm install -g corepack@latest && corepack enable
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
# since v11, `pnpm run` installs first when node_modules looks out of date;
# here the dependencies only come from the install stage
ENV pnpm_config_verify_deps_before_run=false
RUN apt update && apt install -y openssl
COPY package.json /tmp/corepack/
RUN cd /tmp/corepack && corepack install && pnpm --version

# install dependencies into temp directory
# this will cache them and speed up future builds
FROM base AS install

RUN mkdir -p /tmp/dev

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml /tmp/dev/
RUN cd /tmp/dev && pnpm install --frozen-lockfile --ignore-scripts

# install with --production (exclude devDependencies)
RUN mkdir -p /tmp/prod
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml /tmp/prod/
RUN cd /tmp/prod && pnpm install --frozen-lockfile --production --ignore-scripts  && chmod -R 755 node_modules && chown -R node:node node_modules

# copy node_modules from temp directory
# then copy all (non-ignored) project files into the image
FROM base AS prerelease

COPY --from=install /tmp/dev/node_modules node_modules
COPY . .

ENV NODE_ENV=production

ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY

ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=$NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY

# `pnpm run build` runs `prisma generate` first
RUN pnpm run build

RUN chmod -R 777 /usr/src/app/.next/cache

# copy production dependencies and source code into final image
FROM base AS release

COPY --from=install /tmp/prod/node_modules node_modules
COPY --from=prerelease /usr/src/app/.next .next
COPY --from=prerelease /usr/src/app/public public
COPY --from=prerelease /usr/src/app/src src
COPY --from=prerelease /usr/src/app/package.json .
COPY --from=prerelease /usr/src/app/prisma prisma
COPY --from=prerelease /usr/src/app/prisma.config.ts .
COPY --from=prerelease /usr/src/app/next.config.js .

ENV NODE_ENV=production
ENV PATH=/usr/src/app/node_modules/.bin:$PATH

USER root

EXPOSE 3000/tcp
ENTRYPOINT [ "pnpm", "run", "launch" ]
