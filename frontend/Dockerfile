# frontend/Dockerfile
# Multi-stage build: build React 19 SPA with Vite, serve with Nginx.

# Stage 1: Build the frontend
FROM node:22-alpine AS builder
WORKDIR /app/frontend

# Dev-only login prefill flag (inlined by Vite at build time)
ARG VITE_DEV_LOGIN_PREFILL="false"
ENV VITE_DEV_LOGIN_PREFILL=${VITE_DEV_LOGIN_PREFILL}

# Explicit preview-mode gate for mock/offline fallbacks. Production/staging
# builds keep this false so API failures surface as errors instead of mock data.
ARG VITE_PREVIEW_MODE="false"
ENV VITE_PREVIEW_MODE=${VITE_PREVIEW_MODE}

# Copy dependency manifests and install
COPY frontend/package*.json ./
RUN npm ci

# Copy source and build
COPY frontend/ ./
RUN npm run build

# Stage 2: Serve with Nginx
FROM nginx:1.27-alpine
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/frontend/dist /usr/share/nginx/html
EXPOSE 80
