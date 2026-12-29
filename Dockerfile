FROM oven/bun:1.5.0 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
# Keep runtime inputs readable by the non-root user even from a private checkout.
RUN bun run build && chmod -R a+rX build scripts drizzle src/lib/server

FROM oven/bun:1.5.0
WORKDIR /app
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*
COPY --chmod=0644 package.json bun.lock ./
RUN bun install --production --omit=peer --frozen-lockfile
COPY --from=build /app/build ./build
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/src/lib/server ./src/lib/server
USER bun
EXPOSE 3000
CMD ["sh", "-ec", "bun run db:migrate && exec bun ./build"]
