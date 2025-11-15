FROM node:20-bullseye
RUN apt-get update && apt-get install -y python3 python3-pip ffmpeg && rm -rf /var/lib/apt/lists/*
RUN pip3 install --no-cache-dir yt-dlp
WORKDIR /app
COPY api/package.json api/package-lock.json ./api/
RUN npm ci --prefix api --only=production || npm install --prefix api --only=production
COPY api ./api
WORKDIR /app/api
ENV PORT=3001
EXPOSE 3001
CMD ["node", "server.js"]