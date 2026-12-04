/* server.js — เซิร์ฟเวอร์ห้องของ D&D Battle Map (ไม่ต้องติดตั้งแพ็กเกจเพิ่ม · ต้องใช้ Node.js 18 ขึ้นไป)
   ทำ 3 อย่าง: (1) ส่งไฟล์เว็บ (2) เป็นตัวกลาง WebSocket ที่ /ws (3) จำห้อง/ผู้เล่น/ตำแหน่งหมุดล่าสุดลงดิสก์
   หลักการ: เครื่อง DM เป็นเจ้าของสถานะเกม เซิร์ฟเวอร์ไม่เห็นความลับของ DM (DM กรองข้อมูลก่อนส่ง)
            เซิร์ฟเวอร์บังคับสิทธิ์ขั้นต่ำเอง: ผู้เล่นขอย้ายได้เฉพาะหมุดที่ DM มอบให้ และเฉพาะตอนห้องไม่ล็อก
   ตั้งค่าผ่านตัวแปรสภาพแวดล้อม: PORT(3000) HOST(0.0.0.0) DATA_DIR(./data) MAX_MSG_MB(12) MAX_ROOMS(50) ROOM_TTL_H(48) ALLOWED_ORIGINS(คั่นด้วย ,) TRUST_PROXY(1 เมื่ออยู่หลังอุโมงค์) MAX_CONN_PER_IP(40) MAX_CONN(400)
   ถ้าเปิดออกอินเทอร์เน็ตผ่านอุโมงค์ ให้ตั้ง HOST=127.0.0.1 */
'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000, HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname, DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const MAX_MSG = (Number(process.env.MAX_MSG_MB) || 12) * 1024 * 1024;
const MAX_ROOMS = Number(process.env.MAX_ROOMS) || 50, ROOM_TTL = (Number(process.env.ROOM_TTL_H) || 48) * 3600e3;
const TRUST_PROXY = process.env.TRUST_PROXY === '1';   // เชื่อหัว X-Forwarded-For / CF-Connecting-IP เฉพาะเมื่ออยู่หลัง proxy/อุโมงค์จริง ๆ
const MAX_CONN_IP = Number(process.env.MAX_CONN_PER_IP) || 40, MAX_CONN = Number(process.env.MAX_CONN) || 400;
const EXTRA_ORIGINS = (process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- ไฟล์เว็บ ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const BLOCKED = new Set(['server.js', 'dockerfile', 'docker-compose.yml', 'package.json', 'package-lock.json']);
const CSP_PAGES = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
function serveStatic(req, res) {
    let p;
    try { p = decodeURIComponent(req.url.split('?')[0].split('#')[0]); } catch (e) { res.writeHead(400); return res.end('bad request'); }
    if (p.includes('\0') || p.includes('\\')) { res.writeHead(400); return res.end('bad request'); }
    if (p === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    if (p === '/') p = fs.existsSync(path.join(ROOT, 'lobby.html')) ? '/lobby.html' : '/index.html';
    const parts = p.split('/').filter(Boolean);
    if (!parts.length || parts.some(s => s === '..' || s === '.' || s.startsWith('.')) || parts.length > 1 || BLOCKED.has(parts[0].toLowerCase())) { res.writeHead(404); return res.end('not found'); }
    const file = path.join(ROOT, parts[0]), ext = path.extname(file).toLowerCase();   // ไฟล์วางแบนที่ root เท่านั้น (ไม่เสิร์ฟโฟลเดอร์ย่อย เช่น data/)
    if (!MIME[ext]) { res.writeHead(404); return res.end('not found'); }
    fs.stat(file, (err, st) => {
        if (err || !st.isFile()) { res.writeHead(404); return res.end('not found'); }
        const h = { 'Content-Type': MIME[ext], 'Content-Length': st.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' };
        if (parts[0] === 'lobby.html' || parts[0] === 'player.html') h['Content-Security-Policy'] = CSP_PAGES;   // หน้าผู้เล่น/ล็อบบี้ไม่มีสคริปต์ฝังในหน้า จึงล็อกให้รันได้เฉพาะสคริปต์จากเซิร์ฟเวอร์นี้
        res.writeHead(200, h);
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(file).pipe(res);
    });
}
const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    serveStatic(req, res);
});

// ---------- WebSocket (RFC 6455 แบบย่อ) ----------
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
server.on('upgrade', (req, socket, head) => {
    if (req.url.split('?')[0] !== '/ws') return socket.destroy();
    const origin = req.headers.origin;
    if (origin) {   // กันเว็บอื่นแอบต่อ WebSocket ด้วยเบราว์เซอร์ของผู้ใช้ (cross-site hijacking)
        let ok = false;
        try { const u = new URL(origin); ok = u.host === req.headers.host || EXTRA_ORIGINS.includes(origin) || EXTRA_ORIGINS.includes(u.host); } catch (e) { }
        if (!ok) { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return socket.destroy(); }
    }
    const key = req.headers['sec-websocket-key'];
    if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return socket.destroy();
    const ip = clientIp(req);
    if (totalConns >= MAX_CONN || (ipConns.get(ip) || 0) >= MAX_CONN_IP) { socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n'); return socket.destroy(); }
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
        crypto.createHash('sha1').update(key + WS_GUID).digest('base64') + '\r\n\r\n');
    const c = new Conn(socket, req, ip);
    if (head && head.length) c.onData(head);
});
const ipConns = new Map(); let totalConns = 0;
function clientIp(req) {
    if (TRUST_PROXY) {
        const cf = req.headers['cf-connecting-ip']; if (cf) return String(cf).trim();
        const xf = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean);
        if (xf.length) return xf[xf.length - 1];   // ตัวท้ายสุด = ที่ proxy ของเราต่อท้ายเอง (ตัวแรกปลอมได้)
    }
    return req.socket.remoteAddress || '?';
}

class Conn {
    constructor(socket, req, ip) {
        this.s = socket; this.chunks = []; this.clen = 0; this.need = 2; this.frag = []; this.fragLen = 0; this.fragOp = 0;
        this.ip = ip; totalConns++; ipConns.set(ip, (ipConns.get(ip) || 0) + 1);
        this.room = null; this.role = null; this.pid = null; this.closed = false; this.seen = Date.now(); this.count = 0; this.countAt = Date.now();
        socket.setNoDelay(true);
        socket.on('data', d => this.onData(d));
        socket.on('end', () => { this.onClose(); try { socket.destroy(); } catch (e) { } });   // อีกฝั่งตัดการเชื่อมต่อ (ปิดแท็บ/เน็ตหลุด): http server เปิด half-open ไว้ ต้องปิดเอง ไม่งั้นช่องจะค้าง
        socket.on('end', () => { this.onClose(); try { socket.end(); } catch (e) { } });   // http.Server เปิด allowHalfOpen: ปลายทางตัดการเชื่อมต่อแบบไม่ส่งเฟรมปิดแล้วต้องปิดฝั่งเราเอง ไม่งั้นช่องค้าง
        socket.on('close', () => this.onClose());
        socket.on('error', () => { });
    }
    onData(d) {
        this.seen = Date.now();
        this.chunks.push(d); this.clen += d.length;
        if (this.clen < this.need) return;   // ยังไม่ครบเฟรม: อย่าเพิ่งต่อบัฟเฟอร์ (กัน O(n²) กับข้อความใหญ่)
        let buf = this.chunks.length > 1 ? Buffer.concat(this.chunks) : this.chunks[0];
        try {
            for (;;) {
                const r = parseFrame(buf, this);
                if (r === 0) break;            // ยังไม่ครบ
                buf = buf.subarray(r);
                if (this.closed) return;
            }
        } catch (e) { return this.close(1002); }
        this.chunks = buf.length ? [buf] : []; this.clen = buf.length;
    }
    sendFrame(op, payload) {
        if (this.closed || this.s.destroyed) return;
        const len = payload.length; let h;
        if (len < 126) { h = Buffer.alloc(2); h[1] = len; }
        else if (len < 65536) { h = Buffer.alloc(4); h[1] = 126; h.writeUInt16BE(len, 2); }
        else { h = Buffer.alloc(10); h[1] = 127; h.writeUInt32BE(0, 2); h.writeUInt32BE(len, 6); }
        h[0] = 0x80 | op;
        this.s.write(Buffer.concat([h, payload]));
    }
    sendText(text) { this.sendFrame(1, Buffer.from(text, 'utf8')); }
    send(obj) { this.sendText(JSON.stringify(obj)); }
    close(code) {
        if (this.closed) return;
        try { const b = Buffer.alloc(2); b.writeUInt16BE(code || 1000); this.sendFrame(8, b); this.s.end(); } catch (e) { }
        setTimeout(() => { try { this.s.destroy(); } catch (e) { } }, 500);
        this.onClose();
    }
    onClose() {
        if (this.closed) return;
        this.closed = true; totalConns--; { const k = (ipConns.get(this.ip) || 1) - 1; if (k > 0) ipConns.set(this.ip, k); else ipConns.delete(this.ip); }
        try { detach(this); } catch (e) { console.error(e); }
    }
}
function parseFrame(b, c) {   // คืนจำนวนไบต์ที่ใช้ไป หรือ 0 ถ้ายังไม่ครบ
    if (b.length < 2) { c.need = 2; return 0; }
    { const now = Date.now(); if (now - c.countAt > 1000) { c.countAt = now; c.count = 0; } if (++c.count > 300) throw new Error('flood'); }   // นับทุกเฟรม (รวม ping) กันถูกยิงถี่
    const fin = !!(b[0] & 0x80), op = b[0] & 0x0f, masked = !!(b[1] & 0x80);
    let len = b[1] & 0x7f, off = 2;
    if (len === 126) { if (b.length < 4) { c.need = 4; return 0; } len = b.readUInt16BE(2); off = 4; }
    else if (len === 127) { if (b.length < 10) { c.need = 10; return 0; } if (b.readUInt32BE(2) > 0) throw new Error('too big'); len = b.readUInt32BE(6); off = 10; }
    if (len > MAX_MSG) throw new Error('too big');
    if (!masked) throw new Error('unmasked');
    const total = off + 4 + len;
    if (b.length < total) { c.need = total; return 0; }
    c.need = 2;
    const mask = b.subarray(off, off + 4), payload = Buffer.from(b.subarray(off + 4, total));
    for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
    if (op === 8) { c.close(1000); return total; }
    if (op === 9) { c.sendFrame(10, payload); return total; }
    if (op === 10) return total;
    if (op === 0 || op === 1 || op === 2) {
        if (op !== 0) { c.fragOp = op; c.frag = []; c.fragLen = 0; }
        else if (!c.fragOp) throw new Error('bad continuation');
        c.frag.push(payload); c.fragLen += payload.length;
        if (c.fragLen > MAX_MSG) throw new Error('too big');
        if (fin) {
            const full = Buffer.concat(c.frag), isText = c.fragOp === 1; c.frag = []; c.fragLen = 0; c.fragOp = 0;
            if (isText) onMessage(c, full.toString('utf8'));
        }
        return total;
    }
    throw new Error('bad opcode');
}
setInterval(() => {   // ping ทุก 25 วินาที ตัดคนที่เงียบเกิน 70 วินาที
    const now = Date.now();
    for (const room of rooms.values()) for (const c of conns(room)) {
        if (now - c.seen > 70000) c.close(1001); else c.sendFrame(9, Buffer.alloc(0));
    }
}, 25000).unref();

// ---------- ห้อง ----------
const rooms = new Map();
const CODE_CH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const safeEq = (a, b) => { const A = Buffer.from(String(a)), B = Buffer.from(String(b)); return A.length === B.length && crypto.timingSafeEqual(A, B); };
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');
const rid = n => crypto.randomBytes(n).toString('hex');
function genCode() { for (;;) { let c = ''; for (let i = 0; i < 6; i++) c += CODE_CH[crypto.randomInt(CODE_CH.length)]; if (!rooms.has(c)) return c; } }
const ID_RE = /^[\w.:-]{1,64}$/, okId = v => typeof v === 'string' && ID_RE.test(v) && v !== '__proto__' && v !== 'constructor' && v !== 'prototype';   // รหัสหมุดต้องผ่านการล้างแล้วจากฝั่ง DM (safeId)
const IMG_RE = /^data:image\/[a-z0-9.+-]+;base64,/i, okImg = v => typeof v === 'string' && IMG_RE.test(v.slice(0, 64));
const nullObj = o => Object.assign(Object.create(null), o || {});
const cleanName = (s, d) => { s = String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 24); return s || d; };
const num = (v, a, b, d) => { v = Math.round(Number(v)); return Number.isFinite(v) ? Math.max(a, Math.min(b, v)) : d; };
const conns = room => [room.dm, ...[...room.players.values()].map(p => p.client)].filter(c => c && !c.closed);
const pubInfo = r => ({ code: r.code, name: r.name, max: r.max, policy: r.policy, locked: !!r.locked, hasPw: !!r.pw, dmOnline: !!(r.dm && !r.dm.closed) });
const rosterOf = r => [...r.players.values()].map(p => ({ pid: p.pid, name: p.name, status: p.status, role: p.role, online: !!(p.client && !p.client.closed) }));
const approvedPlayers = r => [...r.players.values()].filter(p => p.status === 'approved');
const tokenOf = (r, pid) => { for (const id in r.owners) if (r.owners[id] === pid) return id; return null; };

// อัตราการใช้งานต่อ IP (กันเดารหัส/สแปม)
const buckets = new Map();
function allow(ip, key, limit, windowMs) {
    const k = ip + '|' + key, now = Date.now(); let b = buckets.get(k);
    if (!b || now - b.t > windowMs) { b = { t: now, n: 0 }; buckets.set(k, b); }
    return ++b.n <= limit;
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now - b.t > 3600e3) buckets.delete(k); }, 600e3).unref();

// ---------- เก็บลงดิสก์ ----------
let dirtyMeta = false, dirtyMap = new Set(), saveTimer = 0;
function touch(room, mapToo) { room.updatedAt = Date.now(); dirtyMeta = true; if (mapToo) dirtyMap.add(room.code); if (!saveTimer) saveTimer = setTimeout(save, 1500); }
function writeAtomic(file, data) { const tmp = file + '.tmp'; fs.writeFileSync(tmp, data); fs.renameSync(tmp, file); }
function save() {
    saveTimer = 0;
    try {
        fs.mkdirSync(path.join(DATA_DIR, 'maps'), { recursive: true });
        if (dirtyMeta) {
            dirtyMeta = false;
            const out = [...rooms.values()].map(r => ({
                code: r.code, name: r.name, max: r.max, policy: r.policy, pw: r.pw, dmKeyHash: r.dmKeyHash, locked: r.locked, owners: r.owners,
                players: [...r.players.values()].map(p => ({ pid: p.pid, name: p.name, secretHash: p.secretHash, status: p.status, role: p.role })),
                state: r.state, fog: r.fog, mapKey: r.map ? r.map.key : null, createdAt: r.createdAt, updatedAt: r.updatedAt
            }));
            writeAtomic(path.join(DATA_DIR, 'rooms.json'), JSON.stringify({ v: 1, rooms: out }));
        }
        for (const code of dirtyMap) {
            const r = rooms.get(code), f = path.join(DATA_DIR, 'maps', code + '.json');
            if (r) writeAtomic(f, JSON.stringify({ map: r.map, avs: r.avs })); else { try { fs.unlinkSync(f); } catch (e) { } }
        }
        dirtyMap.clear();
    } catch (e) { console.error('save failed:', e.message); }
}
function load() {
    try {
        const j = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'rooms.json'), 'utf8'));
        for (const o of (j.rooms || [])) {
            if (!/^[A-Z2-9]{6}$/.test(o.code)) continue;
            const r = { code: o.code, name: o.name, max: o.max, policy: o.policy, pw: o.pw, dmKeyHash: o.dmKeyHash, locked: !!o.locked, owners: nullObj(o.owners), dm: null, dmSeen: o.updatedAt || Date.now(),
                players: new Map(), state: o.state || null, fog: o.fog || null, map: null, avs: nullObj(), createdAt: o.createdAt, updatedAt: o.updatedAt };
            (o.players || []).forEach(p => r.players.set(p.pid, { pid: p.pid, name: p.name, secretHash: p.secretHash, status: p.status, role: p.role, client: null }));
            try { const m = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'maps', o.code + '.json'), 'utf8')); r.map = m.map && okImg(m.map.data) ? m.map : null; for (const id of Object.keys(m.avs || {})) if (okId(id) && okImg(m.avs[id].data)) r.avs[id] = m.avs[id]; } catch (e) { }
            rooms.set(r.code, r);
        }
        log('โหลดห้องที่จำไว้', rooms.size, 'ห้อง');
    } catch (e) { if (e.code !== 'ENOENT') console.error('load failed:', e.message); }
}
setInterval(() => {   // ลบห้องที่ DM ไม่กลับมานานเกินกำหนด และผู้เล่นที่รออนุมัติแล้วหายไป
    const now = Date.now();
    for (const r of [...rooms.values()]) {
        if (!(r.dm && !r.dm.closed) && now - (r.dmSeen || r.updatedAt || 0) > ROOM_TTL) { rooms.delete(r.code); dirtyMap.add(r.code); dirtyMeta = true; log('ลบห้องหมดอายุ', r.code); }
        for (const p of r.players.values()) if (p.status === 'pending' && !(p.client && !p.client.closed) && now - (p.leftAt || now) > 300e3) { r.players.delete(p.pid); toDM(r); }
    }
    if (dirtyMeta && !saveTimer) saveTimer = setTimeout(save, 100);
}, 600e3).unref();

// ---------- ส่งข้อมูล ----------
const toDM = r => { if (r.dm && !r.dm.closed) r.dm.send({ t: 'roster', players: rosterOf(r) }); };
function pushRoomInfo(r) { const m = { t: 'room', room: pubInfo(r) }; conns(r).forEach(c => c.send(m)); }
function pushAll(r, p) {   // ส่งข้อมูลทั้งหมดให้ผู้เล่นที่ได้รับอนุมัติ (ตอนเข้า/ต่อกลับ)
    const c = p.client; if (!c || c.closed) return;
    c.send({ t: 'room', room: pubInfo(r) });
    if (r.map) c.send({ t: 'map', key: r.map.key, data: r.map.data });
    for (const id in r.avs) c.send({ t: 'av', id, key: r.avs[id].key, data: r.avs[id].data });
    if (r.fog) c.send({ t: 'fog', key: r.fog.key, cells: r.fog.cells });
    if (r.state) c.sendText(r.state);
    c.send({ t: 'assigned', tokenId: p.role === 'player' ? tokenOf(r, p.pid) : null });
}
function broadcastPlayers(r, text) { for (const p of approvedPlayers(r)) if (p.client && !p.client.closed) p.client.sendText(text); }
const err = (c, code, msg) => c.send({ t: 'error', code, msg });

function detach(c) {
    const r = c.room; if (!r) return;
    if (c.role === 'dm' && r.dm === c) {
        r.dm = null; r.dmSeen = Date.now(); touch(r);
        broadcastPlayers(r, JSON.stringify({ t: 'dm', online: false })); pushPending(r);
    } else if (c.pid) {
        const p = r.players.get(c.pid);
        if (p && p.client === c) { p.client = null; p.leftAt = Date.now(); toDM(r); }
    }
}
function pushPending(r) { for (const p of r.players.values()) if (p.status === 'pending' && p.client && !p.client.closed) p.client.send({ t: 'dm', online: false }); }

// ---------- ข้อความจากไคลเอนต์ ----------
function onMessage(c, text) {
    let m;
    try { m = JSON.parse(text); } catch (e) { return err(c, 'bad_json', 'ข้อความไม่ถูกต้อง'); }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return err(c, 'bad_msg', 'ข้อความไม่ถูกต้อง');
    try { handle(c, m, text); } catch (e) { console.error('handler error', m.t, e); err(c, 'server', 'เซิร์ฟเวอร์ขัดข้อง'); }
}
function handle(c, m, raw) {
    switch (m.t) {
        case 'ping': return c.send({ t: 'pong' });
        case 'create': return doCreate(c, m);
        case 'resume': return doResume(c, m);
        case 'join': return doJoin(c, m);
    }
    const r = c.room; if (!r) return err(c, 'no_room', 'ยังไม่ได้เข้าห้อง');
    if (c.role === 'dm' && r.dm === c) return handleDM(c, r, m, raw);
    if (c.role === 'player') return handlePlayer(c, r, m);
    err(c, 'forbidden', 'ไม่มีสิทธิ์');
}
function doCreate(c, m) {
    if (c.room) return err(c, 'busy', 'เชื่อมต่อห้องอยู่แล้ว');
    if (!allow(c.ip, 'create', 6, 600e3)) return err(c, 'rate', 'สร้างห้องถี่เกินไป รอสักครู่');
    if (rooms.size >= MAX_ROOMS) return err(c, 'full_server', 'เซิร์ฟเวอร์มีห้องเต็มแล้ว');
    const salt = rid(8), pw = m.password ? String(m.password).slice(0, 64) : '';
    const dmKey = rid(24);
    const r = { code: genCode(), name: cleanName(m.name, 'ห้องผจญภัย'), max: num(m.max, 1, 12, 6), policy: m.policy === 'open' ? 'open' : 'approve',
        pw: pw ? { salt, hash: hashPw(pw, salt) } : null, dmKeyHash: sha(dmKey), locked: false, owners: nullObj(), dm: c, dmSeen: Date.now(),
        players: new Map(), state: null, fog: null, map: null, avs: nullObj(), createdAt: Date.now(), updatedAt: Date.now() };
    rooms.set(r.code, r); c.room = r; c.role = 'dm'; touch(r, true);
    c.send({ t: 'created', code: r.code, dmKey, room: pubInfo(r), players: rosterOf(r) });
    log('สร้างห้อง', r.code, r.name);
}
function doResume(c, m) {
    if (c.room) return err(c, 'busy', 'เชื่อมต่อห้องอยู่แล้ว');
    if (!allow(c.ip, 'resume', 20, 600e3)) return err(c, 'rate', 'ลองถี่เกินไป');
    const r = rooms.get(String(m.code || '').toUpperCase());
    if (!r || !safeEq(sha(m.dmKey || ''), r.dmKeyHash)) return err(c, 'resume_failed', 'ต่อห้องเดิมไม่ได้ (ห้องหมดอายุหรือกุญแจไม่ตรง)');
    if (r.dm && !r.dm.closed && r.dm !== c) { const old = r.dm; r.dm = null; old.send({ t: 'error', code: 'replaced', msg: 'มีการเปิดห้องนี้จากที่อื่น' }); old.close(1000); }
    r.dm = c; r.dmSeen = Date.now(); c.room = r; c.role = 'dm';
    c.send({ t: 'resumed', room: pubInfo(r), players: rosterOf(r), owners: r.owners });
    broadcastPlayers(r, JSON.stringify({ t: 'dm', online: true })); pushPending(r); pushRoomInfo(r);
    for (const p of r.players.values()) if (p.status === 'pending' && p.client) p.client.send({ t: 'dm', online: true });
    log('DM ต่อห้องเดิม', r.code);
}
function doJoin(c, m) {
    if (c.room) return err(c, 'busy', 'เชื่อมต่อห้องอยู่แล้ว');
    if (!allow(c.ip, 'join', 30, 60e3)) return err(c, 'rate', 'ลองถี่เกินไป รอสักครู่');
    const code = String(m.code || '').toUpperCase().trim(), r = rooms.get(code);
    if (!r) return err(c, 'no_room', 'ไม่พบห้องรหัสนี้');
    // ผู้เล่นเดิมต่อกลับด้วย pid + secret (ไม่ต้องใส่รหัสผ่านห้องอีก)
    let p = m.pid && r.players.get(String(m.pid));
    if (p && !safeEq(sha(m.secret || ''), p.secretHash)) p = null;
    if (p) {
        if (p.status === 'kicked') return err(c, 'kicked', 'คุณถูกเชิญออกจากห้องนี้');
        if (p.status === 'denied') return err(c, 'denied', 'DM ไม่อนุญาตให้เข้าห้อง');
        if (p.client && !p.client.closed) { const old = p.client; p.client = null; old.send({ t: 'error', code: 'replaced', msg: 'เปิดห้องนี้จากที่อื่นแล้ว' }); old.close(1000); }
        p.client = c; p.leftAt = 0; c.room = r; c.role = 'player'; c.pid = p.pid;
        c.send({ t: 'joined', pid: p.pid, secret: String(m.secret), status: p.status, role: p.role, room: pubInfo(r), rejoin: true });
        if (p.status === 'approved') pushAll(r, p); else c.send({ t: 'dm', online: !!(r.dm && !r.dm.closed) });
        toDM(r); return;
    }
    if (r.pw) {
        if (!allow(c.ip, 'pw:' + code, 8, 600e3)) return err(c, 'rate', 'ใส่รหัสผิดหลายครั้ง รอสักครู่');
        if (!safeEq(hashPw(String(m.password || '').slice(0, 64), r.pw.salt), r.pw.hash)) return err(c, 'bad_password', 'รหัสผ่านห้องไม่ถูกต้อง');
    }
    const live = [...r.players.values()].filter(x => x.status === 'approved' || x.status === 'pending');
    if (live.length >= Math.max(r.max, 1) + 8) return err(c, 'room_full', 'ห้องเต็มแล้ว');
    if (live.filter(x => x.status === 'approved').length >= r.max && r.policy === 'open') return err(c, 'room_full', 'ห้องเต็มแล้ว');
    const secret = rid(16);
    p = { pid: rid(4), name: cleanName(m.name, 'ผู้เล่น'), secretHash: sha(secret), status: r.policy === 'open' ? 'approved' : 'pending', role: 'player', client: c, leftAt: 0 };
    r.players.set(p.pid, p); c.room = r; c.role = 'player'; c.pid = p.pid; touch(r);
    c.send({ t: 'joined', pid: p.pid, secret, status: p.status, role: p.role, room: pubInfo(r) });
    if (p.status === 'approved') pushAll(r, p); else c.send({ t: 'dm', online: !!(r.dm && !r.dm.closed) });
    if (r.dm && !r.dm.closed) { r.dm.send({ t: 'request', pid: p.pid, name: p.name }); }
    toDM(r);
}
function handleDM(c, r, m, raw) {
    switch (m.t) {
        case 'state': {   // สถานะที่ DM กรองแล้ว: เก็บไว้ให้คนเข้าใหม่ แล้วส่งต่อให้ผู้เล่น (ส่งข้อความเดิมโดยไม่แปลงซ้ำ)
            if (!Array.isArray(m.tokens) || m.tokens.length > 500 || raw.length > 4 * 1024 * 1024) return err(c, 'bad_msg', 'state ไม่ถูกต้อง');
            if (m.tokens.some(t => !t || !okId(t.id))) return err(c, 'bad_msg', 'รหัสหมุดไม่ถูกต้อง');
            r.state = raw; touch(r); broadcastPlayers(r, raw); return;
        }
        case 'fog': {
            if (!m.cells || typeof m.cells !== 'object') return err(c, 'bad_msg', 'fog ไม่ถูกต้อง');
            r.fog = { key: String(m.key || ''), cells: m.cells }; touch(r); broadcastPlayers(r, raw); return;
        }
        case 'map': {
            if (m.key == null) r.map = null;
            else if (okImg(m.data) && m.data.length <= MAX_MSG) r.map = { key: String(m.key), data: m.data };
            else return err(c, 'bad_msg', 'map ไม่ถูกต้อง');
            touch(r, true); broadcastPlayers(r, raw); return;
        }
        case 'av': {
            const id = m.id;
            if (!okId(id) || !okImg(m.data) || m.data.length > 400000) return;
            if (Object.keys(r.avs).length > 200 && !r.avs[id]) return;
            r.avs[id] = { key: String(m.key || ''), data: m.data }; touch(r, true); broadcastPlayers(r, raw); return;
        }
        case 'owners': {   // แผนที่เจ้าของหมุด: tokenId -> pid (เซิร์ฟเวอร์ใช้ตรวจสิทธิ์การย้ายเอง)
            if (!m.owners || typeof m.owners !== 'object') return;
            const next = nullObj();
            for (const id of Object.keys(m.owners).slice(0, 200)) { const pid = m.owners[id]; if (okId(id) && typeof pid === 'string' && r.players.has(pid) && r.players.get(pid).status === 'approved') next[id] = pid; }
            const before = {}; for (const p of r.players.values()) before[p.pid] = tokenOf(r, p.pid);
            r.owners = next; touch(r);
            for (const p of r.players.values()) { const now = tokenOf(r, p.pid); if (now !== before[p.pid] && p.client && !p.client.closed) p.client.send({ t: 'assigned', tokenId: p.role === 'player' ? now : null }); }
            return;
        }
        case 'approve': {
            const p = r.players.get(String(m.pid)); if (!p || p.status === 'kicked') return;
            p.status = m.ok ? 'approved' : 'denied'; touch(r);
            if (p.client && !p.client.closed) {
                if (m.ok) { p.client.send({ t: 'approved' }); pushAll(r, p); }
                else { p.client.send({ t: 'denied' }); p.client.close(1000); }
            }
            toDM(r); return;
        }
        case 'kick': {
            const p = r.players.get(String(m.pid)); if (!p) return;
            p.status = 'kicked'; for (const id of Object.keys(r.owners)) if (r.owners[id] === p.pid) delete r.owners[id]; touch(r);
            if (p.client && !p.client.closed) { p.client.send({ t: 'kicked' }); p.client.close(1000); }
            toDM(r); return;
        }
        case 'settings': {
            if (m.name != null) r.name = cleanName(m.name, r.name);
            if (m.max != null) r.max = num(m.max, 1, 12, r.max);
            if (m.policy === 'open' || m.policy === 'approve') r.policy = m.policy;
            if (m.locked != null) r.locked = !!m.locked;
            touch(r); pushRoomInfo(r); return;
        }
        case 'tell': {   // DM ตอบผู้เล่นรายคน (เฉพาะชนิดข้อความที่อนุญาต)
            const p = r.players.get(String(m.pid)); if (!p || !p.client || p.client.closed) return;
            if (m.msg && (m.msg.t === 'claimfail' || m.msg.t === 'notice')) p.client.send({ t: m.msg.t, text: String(m.msg.text || '').slice(0, 200) });
            return;
        }
        case 'close': {
            broadcastPlayers(r, JSON.stringify({ t: 'closed' }));
            for (const p of r.players.values()) if (p.client) p.client.close(1000);
            rooms.delete(r.code); dirtyMap.add(r.code); dirtyMeta = true; if (!saveTimer) saveTimer = setTimeout(save, 100);
            r.dm = null; c.room = null; c.send({ t: 'closed' }); log('ปิดห้อง', r.code); return;
        }
        default: return err(c, 'unknown', 'ไม่รู้จักคำสั่ง ' + m.t.slice(0, 20));
    }
}
function handlePlayer(c, r, m) {
    const p = r.players.get(c.pid); if (!p || p.client !== c) return;
    if (p.status !== 'approved') return err(c, 'not_approved', 'ยังไม่ได้รับอนุญาต');
    const dmOn = r.dm && !r.dm.closed;
    switch (m.t) {
        case 'claim': {
            if (!dmOn) return err(c, 'dm_offline', 'DM ไม่อยู่ในห้อง');
            if (!okId(m.tokenId)) return;
            p.role = 'player'; touch(r); r.dm.send({ t: 'claim', pid: p.pid, name: p.name, tokenId: m.tokenId }); toDM(r); return;
        }
        case 'release': {
            if (!dmOn) return err(c, 'dm_offline', 'DM ไม่อยู่ในห้อง');
            r.dm.send({ t: 'release', pid: p.pid }); return;
        }
        case 'spectate': {
            p.role = 'spectator'; for (const id of Object.keys(r.owners)) if (r.owners[id] === p.pid) delete r.owners[id];
            touch(r); c.send({ t: 'assigned', tokenId: null });
            if (dmOn) { r.dm.send({ t: 'release', pid: p.pid }); } toDM(r); return;
        }
        case 'move': {
            if (!allow(c.ip + ':' + p.pid, 'move', 40, 1000)) return;
            if (p.role !== 'player') return err(c, 'forbidden', 'ผู้ชมย้ายหมุดไม่ได้');
            if (r.locked) return err(c, 'locked', 'DM ล็อกการเคลื่อนที่อยู่');
            const id = okId(m.id) ? m.id : '', x = Number(m.x), y = Number(m.y);
            if (r.owners[id] !== p.pid) return err(c, 'not_yours', 'นี่ไม่ใช่หมุดของคุณ');
            if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) return;
            if (!dmOn) return err(c, 'dm_offline', 'DM ไม่อยู่ในห้อง');
            r.dm.send({ t: 'move', pid: p.pid, id, x, y }); return;
        }
        default: return err(c, 'unknown', 'ไม่รู้จักคำสั่ง ' + m.t.slice(0, 20));
    }
}

// ---------- เริ่ม/หยุด ----------
function shutdown() { try { if (saveTimer) clearTimeout(saveTimer); dirtyMeta = true; for (const r of rooms.values()) dirtyMap.add(r.code); save(); } catch (e) { } process.exit(0); }
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
if (require.main === module) {
    load();
    server.listen(PORT, HOST, () => log(`D&D Battle Map server: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (ข้อมูล: ${DATA_DIR})`));
} else module.exports = { server, rooms, load, save, shutdown, clientIp, okId, okImg };
