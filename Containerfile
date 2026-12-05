# --- frontend ---------------------------------------------------------------
FROM node:26-bookworm AS ui-builder
WORKDIR /usr/src/varia/ui

COPY ui/package.json ui/package-lock.json ./
RUN npm ci

COPY ./ui/ ./
RUN npm run build

# --- backend ----------------------------------------------------------------
FROM rust:bookworm AS builder
WORKDIR /usr/src/varia/server

COPY server/Cargo.toml server/Cargo.lock ./
# Prime the dependency layer with a throwaway binary, so a source-only change does
# not rebuild sqlite, axum and friends. The compiled dependencies stay in this
# layer's target/: there are no cache mounts, because a cache mount is writable
# by every build step and outlives the build, while a layer is fixed once built.
# Cargo 1.100's `cargo::unused_dependencies` lint would flag every direct
# dependency here, since the throwaway binary names none of them; allow it in a
# temporary copy of the manifest and restore the real one, so the real build
# still reports a genuinely unused dependency.
RUN cp Cargo.toml Cargo.toml.prime \
    && printf '\n[lints.cargo]\nunused_dependencies = "allow"\n' >> Cargo.toml \
    && mkdir -p src && echo 'fn main() {}' > src/main.rs \
    && cargo build --release \
    && rm -rf src \
    && mv Cargo.toml.prime Cargo.toml

COPY server/src ./src
# The `touch` is load-bearing: COPY keeps the context's mtimes, which are older
# than the fingerprints the priming build recorded, so cargo would treat the
# package as fresh and leave the throwaway binary in place. The size check fails
# the build loudly if that ever happens again.
RUN find src -exec touch {} + \
    && cargo build --release \
    && cp target/release/varia /tmp/varia \
    && test "$(stat -c %s /tmp/varia)" -gt 1000000

# --- runtime ----------------------------------------------------------------
FROM debian:bookworm-slim AS runtime

# One static binary, the built UI and a volume. No shell tools: nothing here
# needs curl, and the health check runs from the host against the loopback port.
WORKDIR /usr/src/app
COPY --from=builder /tmp/varia /usr/local/bin/varia
COPY --from=ui-builder /usr/src/varia/ui/dist ./ui/dist
# Owned by the uid the container runs as: a named volume inherits the image
# directory's ownership, so without this the service cannot create its database.
RUN mkdir -p /data && chown 1000:1000 /data

ENV VARIA_ADDR=0.0.0.0:8080 \
    VARIA_DB=/data/varia.sqlite \
    VARIA_UI_DIR=/usr/src/app/ui/dist \
    HOME=/tmp

# Numeric on purpose: the quadlet runs with `UserNS=keep-id:uid=1000,gid=1000`, so
# uid 1000 is the deploying user on the host, who owns the data volume.
USER 1000:1000

EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/varia"]
