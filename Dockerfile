# Multi-stage production build for Pawsitive Web Dashboard
FROM node:22-alpine AS builder

WORKDIR /app

# Cache dependencies
COPY package.json package-lock.json* ./
RUN npm ci

# Build production assets
COPY . .
RUN npm run build

# --- Runtime Stage ---
FROM nginx:stable-alpine

COPY --from=builder /app/dist /usr/share/nginx/html

# Clean hardened SPA nginx config with strict security headers
RUN printf 'server {\n\
  listen 80;\n\
  server_name localhost;\n\
  server_tokens off;\n\
  root /usr/share/nginx/html;\n\
  index index.html;\n\
\n\
  add_header Content-Security-Policy "default-src '\''self'\''; script-src '\''self'\''; style-src '\''self'\'' '\''unsafe-inline'\'' https://fonts.googleapis.com; font-src '\''self'\'' https://fonts.gstatic.com data:; img-src '\''self'\'' data: blob:; connect-src '\''self'\'' https: wss: ws:; frame-ancestors '\''none'\''; base-uri '\''self'\''; form-action '\''self'\'';" always;\n\
  add_header X-Content-Type-Options "nosniff" always;\n\
  add_header Referrer-Policy "strict-origin-when-cross-origin" always;\n\
  add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()" always;\n\
  add_header X-Frame-Options "DENY" always;\n\
\n\
  location / {\n\
    try_files $uri $uri/ /index.html;\n\
  }\n\
  location ~* \\.(?:css|js|woff2?|svg|png|jpg|ico)$ {\n\
    expires 1y;\n\
    add_header Cache-Control "public, immutable" always;\n\
    add_header Content-Security-Policy "default-src '\''self'\''; script-src '\''self'\''; style-src '\''self'\'' '\''unsafe-inline'\'' https://fonts.googleapis.com; font-src '\''self'\'' https://fonts.gstatic.com data:; img-src '\''self'\'' data: blob:; connect-src '\''self'\'' https: wss: ws:; frame-ancestors '\''none'\''; base-uri '\''self'\''; form-action '\''self'\'';" always;\n\
    add_header X-Content-Type-Options "nosniff" always;\n\
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;\n\
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()" always;\n\
    add_header X-Frame-Options "DENY" always;\n\
  }\n\
}\n' > /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://localhost/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
