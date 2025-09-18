FROM node:20-bullseye

# Install fluidsynth and a GM soundfont
RUN apt-get update && \
    apt-get install -y fluidsynth fluid-soundfont-gm && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY src ./src

ENV PORT=3001
EXPOSE 3001
CMD ["node", "src/server.js"]


