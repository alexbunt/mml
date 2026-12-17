FROM oven/bun:1.4.5 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM oven/bun:1.4.5
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile
COPY --from=build /app/build ./build
COPY scripts ./scripts
COPY drizzle ./drizzle
COPY src/lib/server ./src/lib/server
USER bun
EXPOSE 3000
CMD ["sh", "-ec", "bun run db:migrate && exec bun ./build"]
