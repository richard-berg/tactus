# The one image, `app` (ADR-002, ADR-021, #24). The build context is the repo root:
#   docker build -t tactus-app:dev .
# It runs the API by default; other programs run by passing their path as args (apps/api/README.md).

# The workspace packages whose programs the image ships, with their runtime dependencies.
ARG IMAGE_ROOTS="@tactus/api @tactus/synthetic"

FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS build
# The exact version in package.json's packageManager. Node no longer bundles Corepack. Skipping install scripts
# leaves a placeholder that Turbo can't execute, so link the platform binary over it, as pnpm's script would.
RUN npm install --global --ignore-scripts pnpm@12.15.0 \
    && ln -sf "$(npm root --global)/pnpm/node_modules/@pnpm/exe.linux-$(node -p process.arch)/pnpm" /usr/local/bin/pnpm
ARG IMAGE_ROOTS
ENV TURBO_TELEMETRY_DISABLED=1 pnpm_config_store_dir=/pnpm/store pnpm_config_cache_dir=/pnpm/cache
# WORKDIR depends on SOURCE_DATE_EPOCH, which changes each commit. Use absolute COPY destinations
# and cd in both install stages so the dependency layers can be shared across commits.
# Manifests first, so the install layer is reused until a dependency changes. Every workspace package needs a
# line here and in `prod` (scripts/dockerfile.test.ts checks).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml /repo/
COPY apps/api/package.json /repo/apps/api/
COPY apps/edge/package.json /repo/apps/edge/
COPY apps/web/package.json /repo/apps/web/
COPY packages/api-client/package.json /repo/packages/api-client/
COPY packages/audience/package.json /repo/packages/audience/
COPY packages/notify/package.json /repo/packages/notify/
COPY packages/clock/package.json /repo/packages/clock/
COPY packages/commands/package.json /repo/packages/commands/
COPY packages/db/package.json /repo/packages/db/
COPY packages/domain/package.json /repo/packages/domain/
COPY packages/http-guard/package.json /repo/packages/http-guard/
COPY packages/import/package.json /repo/packages/import/
COPY packages/import-monday/package.json /repo/packages/import-monday/
COPY packages/mail/package.json /repo/packages/mail/
COPY packages/object-store/package.json /repo/packages/object-store/
COPY packages/observability/package.json /repo/packages/observability/
COPY packages/secrets/package.json /repo/packages/secrets/
COPY packages/synthetic/package.json /repo/packages/synthetic/
COPY packages/test-db/package.json /repo/packages/test-db/
COPY packages/ui-tokens/package.json /repo/packages/ui-tokens/
COPY tooling/eslint-plugin-tactus/package.json /repo/tooling/eslint-plugin-tactus/
RUN cd /repo && pnpm install --frozen-lockfile
COPY . /repo/
RUN set -eu; cd /repo; \
    for root in $IMAGE_ROOTS; do set -- "$@" "--filter=$root..."; done; \
    pnpm turbo run build "$@"

# Assembles /out: the monorepo layout with only what the roots need at runtime.
FROM node:26.15.1-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS prod
RUN npm install --global --ignore-scripts pnpm@12.15.0 \
    && ln -sf "$(npm root --global)/pnpm/node_modules/@pnpm/exe.linux-$(node -p process.arch)/pnpm" /usr/local/bin/pnpm
ARG IMAGE_ROOTS
ENV pnpm_config_store_dir=/pnpm/store pnpm_config_cache_dir=/pnpm/cache
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml /repo/
COPY apps/api/package.json /repo/apps/api/
COPY apps/edge/package.json /repo/apps/edge/
COPY apps/web/package.json /repo/apps/web/
COPY packages/api-client/package.json /repo/packages/api-client/
COPY packages/audience/package.json /repo/packages/audience/
COPY packages/notify/package.json /repo/packages/notify/
COPY packages/clock/package.json /repo/packages/clock/
COPY packages/commands/package.json /repo/packages/commands/
COPY packages/db/package.json /repo/packages/db/
COPY packages/domain/package.json /repo/packages/domain/
COPY packages/http-guard/package.json /repo/packages/http-guard/
COPY packages/import/package.json /repo/packages/import/
COPY packages/import-monday/package.json /repo/packages/import-monday/
COPY packages/mail/package.json /repo/packages/mail/
COPY packages/object-store/package.json /repo/packages/object-store/
COPY packages/observability/package.json /repo/packages/observability/
COPY packages/secrets/package.json /repo/packages/secrets/
COPY packages/synthetic/package.json /repo/packages/synthetic/
COPY packages/test-db/package.json /repo/packages/test-db/
COPY packages/ui-tokens/package.json /repo/packages/ui-tokens/
COPY tooling/eslint-plugin-tactus/package.json /repo/tooling/eslint-plugin-tactus/
# Offline, from the store and registry metadata the build stage fetched (pnpm re-checks the lockfile against
# the 7-day release age). --filter-prod follows only runtime workspace dependencies. The bind mount is writable
# because pnpm updates the store's index; the writes are discarded.
RUN --mount=type=bind,from=build,source=/pnpm,target=/pnpm,rw \
    set -eu; cd /repo; \
    for root in $IMAGE_ROOTS; do set -- "$@" "--filter-prod=$root..."; done; \
    pnpm install --prod --frozen-lockfile --offline "$@"
# Copy the root manifests, then each selected package's manifest, node_modules, build output, and (for
# @tactus/db) migrations. Sources and tests that third-party packages publish are dropped: Node runs their
# built files. Hoisted links to workspace packages that don't ship are dropped too.
RUN --mount=type=bind,from=build,source=/repo,target=/built \
    set -eu; cd /repo; \
    for root in $IMAGE_ROOTS; do set -- "$@" "--filter-prod=$root..."; done; \
    mkdir /out; \
    cp -a package.json pnpm-workspace.yaml pnpm-lock.yaml node_modules /out/; \
    pnpm "$@" list --depth -1 --parseable > /tmp/packages; \
    while read -r dir; do \
      rel="${dir#/repo/}"; \
      [ "$rel" != "$dir" ] || continue; \
      mkdir -p "/out/$rel"; \
      cp -a "$dir/package.json" "/out/$rel/"; \
      if [ -d "$dir/node_modules" ]; then cp -a "$dir/node_modules" "/out/$rel/"; fi; \
      cp -a "/built/$rel/dist" "/out/$rel/"; \
      if [ -d "/built/$rel/migrations" ]; then cp -a "/built/$rel/migrations" "/out/$rel/"; fi; \
    done < /tmp/packages; \
    find /out/node_modules \( -path '*/src/*.ts' -o -name '*.test.*' -o -name '*.tsbuildinfo' -o -name '.env*' \) \
      ! -type d -delete; \
    find /out/node_modules -xtype l -delete

# No shell and no package manager. Files stay owned by root, so the process can't change its own code.
FROM gcr.io/distroless/nodejs26-debian13:nonroot@sha256:1999add58ac3e8267655ac284abb7a518edd4bc39c2d41fa77beb50844421661
ARG REVISION=""
LABEL org.opencontainers.image.source="https://github.com/tactus-project/tactus" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.title="app" \
      org.opencontainers.image.revision="$REVISION"
# COPY comes first, so root creates /app. A WORKDIR that created it would give it to the process's user.
COPY --from=prod /out /app
WORKDIR /app
ENV NODE_ENV=production
USER 65532:65532
EXPOSE 8080
CMD ["--import", "./apps/api/dist/instrument.js", "apps/api/dist/main.js"]
