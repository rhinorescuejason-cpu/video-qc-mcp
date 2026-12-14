FROM node:22-alpine

LABEL io.modelcontextprotocol.server.name="io.github.rhinorescuejason-cpu/video-qc-mcp"
LABEL org.opencontainers.image.source="https://github.com/rhinorescuejason-cpu/video-qc-mcp"
LABEL org.opencontainers.image.description="Zero-dependency local FFmpeg MCP server for video QC, -14 LUFS mastering, dead-air detection, and 9:16 safe-zone proofs"
LABEL org.opencontainers.image.licenses="MIT"

RUN apk add --no-cache ffmpeg

WORKDIR /app
COPY package.json ./
COPY bin ./bin
COPY src ./src

ENTRYPOINT ["node", "/app/bin/video-qc-mcp.mjs", "--mcp"]
