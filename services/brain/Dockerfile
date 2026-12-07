# AI Frontline Worker – worker engine (agents, tools, memory, routines, approvals, channels)
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY playbooks ./playbooks
COPY eval ./eval
USER node
EXPOSE 8070
CMD ["node", "src/server.mjs"]
