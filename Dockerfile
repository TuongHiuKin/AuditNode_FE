# ─────────────────────────────────────────────
# Stage 1: Build
# ─────────────────────────────────────────────
FROM node:24-alpine AS builder

WORKDIR /app

# Install dependencies first (layer caching)
COPY package*.json ./
RUN npm ci --prefer-offline

# Copy source files and build
COPY . .

# Optional: the API origin this image calls when it is not the origin serving the page.
# Left unset, the production bundle calls the origin that served the page.
ARG VITE_API_BASE_URL
RUN npm run build

# ─────────────────────────────────────────────
# Stage 2: Serve
# ─────────────────────────────────────────────
FROM nginx:alpine AS production

# Remove default nginx static assets
RUN rm -rf /usr/share/nginx/html/*

# Copy compiled assets from builder stage
COPY --from=builder /app/dist /usr/share/nginx/html

# Both files are templates: the image entrypoint runs envsubst over /etc/nginx/templates/ and writes
# the result to /etc/nginx/conf.d/. The headers file has to live there too, or its ${API_ORIGIN}
# placeholder survives verbatim into the served policy.
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY nginx-security-headers.conf /etc/nginx/templates/security-headers.conf.template

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
