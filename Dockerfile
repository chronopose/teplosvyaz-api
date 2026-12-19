FROM node:24-alpine
WORKDIR /app
ENV HOST=0.0.0.0 PORT=3210
COPY --chown=node:node package.json server.mjs word-model.mjs ./
COPY --chown=node:node docs/openapi.json ./docs/
COPY --chown=node:node models/tayga.tv ./models/
USER node
EXPOSE 3210
CMD ["node", "server.mjs"]
