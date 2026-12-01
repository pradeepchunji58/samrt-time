# Stage 1: Build Go API binary
FROM golang:1.23-alpine AS backend-builder
WORKDIR /app
RUN apk add --no-cache ca-certificates tzdata
COPY go.mod go.sum* ./
RUN go mod download || true
COPY cmd ./cmd
COPY internal ./internal
COPY api ./api
RUN CGO_ENABLED=0 GOOS=linux go build -o /out/smart-attendance ./cmd/server

# Stage 2: Build React Vite frontend
FROM node:22-alpine AS frontend-builder
WORKDIR /web
COPY package.json package-lock.json* ./
RUN npm ci --ignore-scripts || npm install --ignore-scripts
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
RUN npm run build

# Target: api (Go REST backend)
FROM alpine:3.21 AS api
WORKDIR /app
RUN apk add --no-cache ca-certificates tzdata && adduser -D -u 10001 appuser
COPY --from=backend-builder /out/smart-attendance /app/smart-attendance
COPY api/openapi.yaml /app/api/openapi.yaml
ENV PORT=8080
EXPOSE 8080
USER appuser
ENTRYPOINT ["/app/smart-attendance"]

# Target: web (Nginx serving React SPA + /api proxy to api:8080)
FROM nginx:1.27-alpine AS web
COPY --from=frontend-builder /web/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80

# Default target: combined single container
FROM alpine:3.21 AS combined
WORKDIR /app
RUN apk add --no-cache ca-certificates tzdata && adduser -D -u 10001 appuser
COPY --from=backend-builder /out/smart-attendance /app/smart-attendance
COPY --from=frontend-builder /web/dist /app/dist
COPY api/openapi.yaml /app/api/openapi.yaml
ENV PORT=8080
ENV STATIC_DIR=/app/dist
EXPOSE 8080
USER appuser
ENTRYPOINT ["/app/smart-attendance"]
