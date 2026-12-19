ARG BUILD_FROM
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY app/src ./src

CMD ["node", "src/index.js"]

LABEL io.hass.type="addon" io.hass.arch="aarch64|amd64"
