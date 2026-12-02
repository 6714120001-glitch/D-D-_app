# D&D Battle Map — เซิร์ฟเวอร์ห้อง (Node ล้วน ไม่มีแพ็กเกจเพิ่ม)
FROM node:22-slim
WORKDIR /app
COPY *.html *.js *.css ./
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DATA_DIR=/data
RUN mkdir -p /data && chown -R node:node /data /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
