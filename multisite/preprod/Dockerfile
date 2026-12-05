FROM node:20-alpine
WORKDIR /opt/app
RUN apk add --no-cache libc6-compat && mkdir -p public/uploads && chown -R node:node /opt/app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY dist/ ./
COPY multisite ./multisite
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 STRAPI_TELEMETRY_DISABLED=true
USER node
EXPOSE 8080
CMD ["/bin/sh", "multisite/preprod/start.sh"]
