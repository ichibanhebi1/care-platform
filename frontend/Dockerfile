# frontend/Dockerfile
# Multi-stage build: build React 19 SPA with Vite, serve with Nginx.

# Stage 1: Build the frontend
FROM node:22-alpine AS builder
WORKDIR /app/frontend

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
