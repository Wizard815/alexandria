# The Auto-Life sidecar: Godot headless running this kit on the pinned Auto-Life engine (engine.json).
#   docker build -f docker/sidecar.Dockerfile -t auto-life-sidecar .
#   docker run --init -e LIFE_TOKEN=change-me -v auto-life-data:/data -p 127.0.0.1:8095:8095 auto-life-sidecar
# LIFE_TOKEN is required here: without it the server only listens inside its own container.
# sh tools/docker_smoke.sh builds this image and checks it end to end (needs only Docker).
FROM debian:bookworm-slim
ARG GODOT_VERSION=4.7.2
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip git python3 rsync \
	&& rm -rf /var/lib/apt/lists/*
RUN curl -fsSL -o /tmp/godot.zip "https://github.com/godotengine/godot/releases/download/${GODOT_VERSION}-stable/Godot_v${GODOT_VERSION}-stable_linux.x86_64.zip" \
	&& unzip -q /tmp/godot.zip -d /tmp/godot && mv /tmp/godot/Godot_v${GODOT_VERSION}-stable_linux.x86_64 /usr/local/bin/godot \
	&& rm -rf /tmp/godot /tmp/godot.zip
RUN useradd --create-home --uid 10001 life && mkdir -p /data && chown life:life /data
WORKDIR /app
COPY . /app
RUN bash tools/get_engine.sh && rm -rf /root/.cache \
	&& (godot --headless --path /app --import >/dev/null 2>&1 || true) \
	&& chown -R life:life /app
USER life
ENV LIFE_BIND=0.0.0.0 LIFE_PORT=8095 LIFE_DATA=/data
VOLUME /data
EXPOSE 8095
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
	CMD curl -fsS "http://127.0.0.1:${LIFE_PORT}/health" >/dev/null || exit 1
CMD ["godot", "--headless", "--path", "/app", "-s", "server/life_server.gd"]
