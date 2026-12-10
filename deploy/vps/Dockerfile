# Bản chạy trên VPS: dist đã build sẵn ở máy phát triển, chỉ cài thư viện chạy (nhẹ RAM cho VPS 2 GB).
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm install --omit=dev --legacy-peer-deps --no-audit --no-fund && npm cache clean --force
COPY server.ts ./
COPY server ./server
COPY src ./src
COPY dist ./dist
COPY private ./private
EXPOSE 3000
USER node
CMD ["node", "--import", "tsx", "server.ts"]
