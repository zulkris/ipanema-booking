FROM node:22-slim

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public

ENV NODE_ENV=production
ENV PORT=8080
ENV DB_PATH=/data/booking.sqlite

EXPOSE 8080
CMD ["node", "src/server.mjs"]
