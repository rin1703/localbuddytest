FROM node:20-slim AS build
WORKDIR /app

# NOTE: Using `npm install` (not `npm ci`) because the lockfile may drift
# on Windows dev machines with platform-specific optional deps (esbuild, rollup).
# Copy root package files
COPY package.json package-lock.json ./

# Copy workspace manifests before installing dependencies
COPY shared/package.json ./shared/package.json
COPY backend/package.json ./backend/package.json
COPY frontend/package.json ./frontend/package.json
COPY engine/package.json ./engine/package.json

# Install dependencies for all workspaces, including devDependencies
RUN npm install --include=dev

# Edition flag — defaults to community for self-hosted
ARG VITE_EDITION=community
# Optional: override API base URL (leave empty for same-origin via nginx proxy)
ARG VITE_API_URL

COPY . .
# Remove cloud .env.production so Docker builds use same-origin API (nginx proxy)
RUN rm -f .env.production
# Build frontend workspace (stage-1 only serves /app/frontend/dist)
RUN npm run build --workspace=idswyft-frontend

# Serve with nginx (non-root)
FROM nginxinc/nginx-unprivileged:alpine
# Space-separated origins permitted in CSP frame-ancestors (dev default; override at runtime for production, e.g. https://localbuddy.example.com)
ENV LOCALBUDDY_ORIGINS="http://localhost:5173"
ENV NGINX_ENVSUBST_FILTER="^LOCALBUDDY_ORIGINS$"
COPY --from=build /app/frontend/dist /usr/share/nginx/html
COPY frontend/nginx.conf /etc/nginx/templates/default.conf.template
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
