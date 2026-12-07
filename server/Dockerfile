FROM node:22-bookworm-slim
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci
COPY server/ ./
ENV NODE_ENV=development
EXPOSE 5000
CMD ["npm","run","dev"]
