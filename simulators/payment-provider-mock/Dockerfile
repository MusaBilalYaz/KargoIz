FROM node:22-alpine
WORKDIR /app
COPY simulators/payment-provider-mock/server.mjs ./
USER node
EXPOSE 4000
CMD ["node", "server.mjs"]
