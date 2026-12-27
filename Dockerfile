# Stage 1: Build React frontend
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package.json ./
RUN npm install
COPY frontend/ ./
# Outputs directly to /app/backend/internal/web/dist
RUN npm run build

# Stage 2: Build static Go binary with embedded frontend
FROM golang:1.24-alpine AS backend-builder
WORKDIR /app/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
COPY --from=frontend-builder /app/backend/internal/web/dist ./internal/web/dist
RUN CGO_ENABLED=0 go build -ldflags="-s -w" -o /out/chaturadarshan ./cmd/server

# Stage 3: Minimal runtime image with FFmpeg
FROM alpine:3.21
RUN apk add --no-cache ffmpeg ca-certificates tzdata
WORKDIR /app
COPY --from=backend-builder /out/chaturadarshan /usr/local/bin/chaturadarshan

ENV CD_PORT=8080 \
    CD_CONFIG_DIR=/config \
    CD_MEDIA_ROOT=/media \
    CD_DOWNLOADS_DIR=/downloads \
    CD_HLS_DIR=/tmp/chaturadarshan-hls \
    CD_HW_ACCEL=auto

VOLUME ["/config", "/media", "/downloads"]
EXPOSE 8080

ENTRYPOINT ["chaturadarshan"]
