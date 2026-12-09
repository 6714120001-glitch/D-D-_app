# D&D Battle Map — เซิร์ฟเวอร์ห้อง (Node ล้วน ไม่มีแพ็กเกจเพิ่ม)
FROM node:22-slim
WORKDIR /app
# โค้ดเป็นของ root และอ่านอย่างเดียวสำหรับ user node (ถ้ามีช่องโหว่ ผู้โจมตีแก้โค้ดตัวเองไม่ได้)
COPY *.html *.js *.css ./
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DATA_DIR=/data NODE_OPTIONS=--max-old-space-size=384
# เฉพาะโฟลเดอร์ข้อมูลที่ node เขียนได้
RUN mkdir -p /data && chown node:node /data && chmod -R a-w /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
