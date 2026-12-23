FROM node:20-alpine

WORKDIR /app

# Install dependencies. This repository currently has no package-lock.json,
# so use npm install rather than npm ci.
COPY package*.json ./
RUN npm install

# Copy the application source and build the Next.js app.
COPY . .
ENV NODE_ENV=production
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

RUN npm run build

EXPOSE 3000

CMD ["npm", "start"]
