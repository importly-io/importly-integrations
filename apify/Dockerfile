# Shared by the three Actors. Each actors/<name>/.actor/actor.json sets this
# folder (apify/) as the Docker context; the platform passes the Actor's folder
# as ACTOR_PATH_IN_DOCKER_CONTEXT, and src/main.ts picks the Actor from it.
FROM apify/actor-node:22 AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --include=dev --audit=false
COPY tsconfig.json ./
COPY src src/
RUN npx tsc -p tsconfig.json

FROM apify/actor-node:22
ARG ACTOR_PATH_IN_DOCKER_CONTEXT
COPY --chown=myuser:myuser package*.json ./
RUN npm --quiet set progress=false \
	&& npm ci --omit=dev --omit=optional --audit=false \
	&& rm -rf ~/.npm
COPY --from=builder --chown=myuser:myuser /app/dist ./dist
ENV ACTOR_PATH_IN_DOCKER_CONTEXT="${ACTOR_PATH_IN_DOCKER_CONTEXT}"
CMD ["node", "dist/src/main.js"]
