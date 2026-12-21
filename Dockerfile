FROM oven/bun:1.5.0 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1.5.0
WORKDIR /app
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
COPY package.json bun.lock ./
RUN bun install --production --omit=peer --frozen-lockfile
COPY --from=build /app/build ./build
COPY scripts ./scripts
COPY drizzle ./drizzle
COPY src/lib/server ./src/lib/server
USER bun
EXPOSE 3000
CMD ["sh", "-ec", "bun run db:migrate && exec bun ./build"]
