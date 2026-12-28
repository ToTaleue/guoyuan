FROM node:24.24.0-alpine AS build
WORKDIR /app
RUN npm install --global pnpm@11.2.2
COPY package.json pnpm-lock.yaml ./
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY . .
ARG VITE_GRAFANA_URL
ARG VITE_OPENMETADATA_URL
ARG VITE_FEATURES_ENABLED=false
RUN pnpm build

FROM nginx:1.30.9-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist/ /usr/share/nginx/html/
