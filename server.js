/* server.js — เซิร์ฟเวอร์ห้องออนไลน์ของ D&D Battle Map (Node 18+ ล้วน ไม่มีแพ็กเกจเพิ่ม)
   รัน: node server.js  (ตั้งค่าผ่าน env: PORT, HOST, DATA_DIR, MAX_MSG_MB, MAX_ROOMS, ROOM_TTL_H, ALLOWED_ORIGINS, TRUST_PROXY) */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Math.max(1, Math.min(65535, Number(process.env.PORT) || 3000));
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const MAX_MSG = Math.max(256 * 1024, (Number(process.env.MAX_MSG_MB) || 12) * 1024 * 1024);
const MAX_ROOMS = Math.max(1, Number(process.env.MAX_ROOMS) || 50);
const ROOM_TTL = Math.max(1, Number(process.env.ROOM_TTL_H) || 48) * 3600e3;
const MAX_CONN_IP = Math.max(4, Number(process.env.MAX_CONN_PER_IP) || 40);
const MAX_CONN = Math.max(20, Number(process.env.MAX_CONN) || 400);
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
const EXTRA_ORIGINS = new Set((process.env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean));
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

fs.mkdirSync(DATA_DIR, { recursive: true });
const randCode = n => Array.from(crypto.randomBytes(n), b => ALPH[b % ALPH.length]).join('');
const randHex = n => crypto.randomBytes(n).toString('hex');
const eq = (a, b) => {
    const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
    return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
};
const cleanStr = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, n);
const RESERVED = new Set(['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf']);
const cleanId = v => { const s = String(v || ''); return (/^[A-Za-z0-9_-]{1,64}$/.test(s) && !RESERVED.has(s)) ? s : ''; };
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const getP = (r, id) => (id && hasOwn(r.players, id)) ? r.players[id] : null;   // กัน pid แปลก ๆ เช่น __proto__ / toString
const ownerOf = (r, id) => (id && hasOwn(r.owners, id)) ? r.owners[id] : undefined;
const jsonLen = v => { try { return JSON.stringify(v).length; } catch (e) { return Infinity; } };
const MAX_ROOMS_PER_IP = Math.max(1, Number(process.env.MAX_ROOMS_PER_IP) || 3);
const MAX_AV_PER_ROOM = 200;
const imgOk = (s, max) => typeof s === 'string' && s.length <= max && /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(s);

function hashPw(pw) {
    const salt = randHex(16);
    return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
}
function checkPw(pw, stored) {
    if (!stored) return true;
    const [salt, h] = stored.split(':');
    return !!h && eq(crypto.scryptSync(String(pw || ''), salt, 32).toString('hex'), h);
}

// ---------- ห้อง & การเก็บลงดิสก์ ----------
const rooms = new Map();
const rFile = c => path.join(DATA_DIR, c + '.json');
function saveRoom(r) {
    const o = { code: r.code, name: r.name, max: r.max, policy: r.policy, locked: r.locked, pwHash: r.pwHash,
        dmKey: r.dmKey, created: r.created, dmSeen: r.dmSeen, players: r.players, owners: r.owners, state: r.state, rules: r.rules || null };
    const tmp = rFile(r.code) + '.tmp';
    try { fs.writeFileSync(tmp, JSON.stringify(o)); fs.renameSync(tmp, rFile(r.code)); }
    catch (e) { try { fs.unlinkSync(tmp); } catch (_) { } console.error('saveRoom:', e.message); }
}
function saveRoomSoon(r) {
    if (r._st) return;
    r._st = setTimeout(() => { r._st = null; if (rooms.get(r.code) === r) saveRoom(r); }, 1500);
    if (r._st.unref) r._st.unref();
}
function flushAll() { rooms.forEach(r => { if (r._st) { clearTimeout(r._st); r._st = null; } saveRoom(r); }); }
for (const f of fs.readdirSync(DATA_DIR)) {
    if (!/^[A-Z0-9]{6}\.json$/.test(f)) continue;
    try {
        const d = JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), 'utf8'));
        if (!d || !d.code || !d.dmKey || Date.now() - (d.dmSeen || d.created || 0) > ROOM_TTL) { fs.unlinkSync(path.join(DATA_DIR, f)); continue; }
        rooms.set(d.code, { ...d, dm: null, clients: new Map(), map: null, fog: null, av: new Map(), rolls: [] });
    } catch (e) { }
}

const roomInfo = r => ({ code: r.code, name: r.name, max: r.max, policy: r.policy, locked: r.locked, hasPw: !!r.pwHash, dmOnline: !!r.dm });
const pubPlayers = r => Object.values(r.players).map(p => ({ pid: p.pid, name: p.name, status: p.status, role: p.role, online: r.clients.has(p.pid) }));
const send = (ws, o) => { if (ws && ws.open) ws.send(JSON.stringify(o)); };
const bcast = (r, o, onlyApproved) => { const s = JSON.stringify(o); r.clients.forEach((ws, pid) => { if (!onlyApproved || (r.players[pid] && r.players[pid].status === 'approved')) ws.send(s); }); };
const bcastRoster = r => { const o = { t: 'roster', players: pubPlayers(r) }; send(r.dm, o); bcast(r, o, true); };

function kickPid(r, pid, reason) {
    const ws = r.clients.get(pid);
    if (ws) { send(ws, { t: 'kicked', reason }); ws.close(); r.clients.delete(pid); }
    delete r.players[pid];
    for (const tid of Object.keys(r.owners)) if (r.owners[tid] === pid) delete r.owners[tid];
}
function closeRoom(r, reason) {
    bcast(r, { t: 'closed', reason });
    r.clients.forEach(ws => ws.close());
    if (r.dm) { send(r.dm, { t: 'closed', reason }); r.dm.close(); }
    rooms.delete(r.code);
    try { fs.unlinkSync(rFile(r.code)); } catch (e) { }
}
setInterval(() => {
    const now = Date.now();
    rooms.forEach(r => { if (!r.dm && now - r.dmSeen > ROOM_TTL) closeRoom(r, 'expired'); });
    ipBuckets.forEach((b, k) => { if (now - b.t > 120e3) ipBuckets.delete(k); });
}, 60e3).unref();

// ---------- HTTP (ไฟล์คงที่ + /healthz) ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const ALLOWED_EXT = new Set(Object.keys(MIME));
// อนุญาตเสิร์ฟเฉพาะไฟล์ที่มีอยู่ในโฟลเดอร์แอปตอนเริ่มเซิร์ฟเวอร์ (ไม่รวม server.js และไฟล์ที่ขึ้นต้นด้วย .)
const PUBLIC_FILES = new Set(fs.readdirSync(ROOT).filter(f =>
    /^[A-Za-z0-9._-]+$/.test(f) && !f.startsWith('.') && f.toLowerCase() !== 'server.js' && ALLOWED_EXT.has(path.extname(f).toLowerCase())));

function clientIp(req) {
    if (TRUST_PROXY) {
        // Cloudflare เป็นคนตั้ง CF-Connecting-IP เอง (ปลอมจากฝั่งผู้เล่นไม่ได้) ส่วน X-Forwarded-For "ตัวแรก" ผู้โจมตีใส่เองได้
        const cf = req.headers['cf-connecting-ip'];
        if (cf) return String(cf).trim().slice(0, 64);
        const x = req.headers['x-forwarded-for'];
        if (x) { const parts = String(x).split(',').map(v => v.trim()).filter(Boolean); if (parts.length) return parts[parts.length - 1].slice(0, 64); }
    }
    return req.socket.remoteAddress || '';
}
const ipBuckets = new Map();
function rateOk(ip, cost, cap) {
    const now = Date.now();
    let b = ipBuckets.get(ip);
    if (!b) { b = { n: cap, t: now }; ipBuckets.set(ip, b); }
    b.n = Math.min(cap, b.n + ((now - b.t) / 1000) * (cap / 10)); b.t = now;
    if (b.n < cost) return false;
    b.n -= cost; return true;
}

function handleHttp(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    let urlPath;
    try { urlPath = decodeURIComponent((req.url || '/').split('?')[0]); }
    catch (e) { res.writeHead(400); return res.end(); }          // URL เสีย เช่น /%E0%A4%A  (เดิมทำให้เซิร์ฟเวอร์ crash)
    if (urlPath === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
    if (urlPath === '/public-url') {   // ลิงก์สาธารณะปัจจุบัน (ตัวเปิดโปรแกรมเขียนไว้ใน data/public_url.txt) ให้หน้า DM ที่เปิดผ่าน localhost ใช้สร้างลิงก์เชิญผู้เล่น
        try {
            const t = fs.readFileSync(path.join(DATA_DIR, 'public_url.txt'), 'utf8').trim();
            if (/^https:\/\/[a-z0-9-]{1,80}\.trycloudflare\.com$/.test(t)) { res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); return res.end(t); }
        } catch (e) { }
        res.writeHead(404); return res.end();
    }
    const rel = urlPath === '/' ? 'lobby.html' : urlPath.replace(/^\/+/, '');
    if (!PUBLIC_FILES.has(rel)) { res.writeHead(404); return res.end(); }
    const ext = path.extname(rel).toLowerCase();
    fs.readFile(path.join(ROOT, rel), (err, buf) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': MIME[ext], 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300' });
        res.end(req.method === 'HEAD' ? undefined : buf);
    });
}
const server = http.createServer((req, res) => {
    try { handleHttp(req, res); }
    catch (e) { console.error('http:', e.message); try { if (!res.headersSent) res.writeHead(500); res.end(); } catch (_) { } }
});
server.requestTimeout = 15e3; server.headersTimeout = 10e3; server.keepAliveTimeout = 5e3; server.maxHeadersCount = 50;
server.on('clientError', (err, socket) => { try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch (e) { socket.destroy(); } });

// ---------- WebSocket (RFC 6455 ขั้นต่ำ ไม่มีแพ็กเกจเพิ่ม) ----------
const ipConns = new Map();
let totalConns = 0;
// จำกัดอัตราข้อความต่อการเชื่อมต่อ (กันถล่มเซิร์ฟเวอร์ด้วย state/JSON ใหญ่ ๆ รัว ๆ)
function wsRate(ws) {
    const now = Date.now(), b = ws.bk || (ws.bk = { n: 800, t: now });
    b.n = Math.min(800, b.n + ((now - b.t) / 1000) * 60); b.t = now;
    if (b.n < 1) return false;
    b.n -= 1; return true;
}
// ขนาดข้อความสูงสุดตามสถานะ: ยังไม่เข้าห้อง 16KB / ผู้เล่น 512KB / DM เต็มที่
const frameLimit = ws => (ws.role === 'dm' ? MAX_MSG : ws.role === 'player' ? 512 * 1024 : 16 * 1024);

function attachWs(req, socket) {
    const ip = clientIp(req);
    const cur = ipConns.get(ip) || 0;
    if (totalConns >= MAX_CONN || cur >= MAX_CONN_IP) { socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n'); return socket.destroy(); }
    ipConns.set(ip, cur + 1); totalConns++;

    const key = req.headers['sec-websocket-key'];
    const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');

    let buf = Buffer.alloc(0), frag = [], fragOp = 0, alive = true;
    const ws = {
        open: true, ip, room: null, role: null, pid: null,
        send(str) {
            if (!ws.open) return;
            const p = Buffer.from(str);
            let h;
            if (p.length < 126) { h = Buffer.alloc(2); h[0] = 0x81; h[1] = p.length; }
            else if (p.length < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(p.length, 2); }
            else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
            try { socket.write(Buffer.concat([h, p])); } catch (e) { ws.close(); }
        },
        ping() { if (ws.open) try { socket.write(Buffer.from([0x89, 0])); } catch (e) { ws.close(); } },
        close(code) {
            if (!ws.open) return;
            ws.open = false;
            try { const b = Buffer.alloc(4); b[0] = 0x88; b[1] = 2; b.writeUInt16BE(code || 1000, 2); socket.end(b); } catch (e) { socket.destroy(); }
        }
    };

    const pingIv = setInterval(() => { if (!alive) return ws.close(1001); alive = false; ws.ping(); }, 25e3);
    const hsTimer = setTimeout(() => { if (!ws.room) ws.close(1008); }, 30e3);   // เชื่อมต่อแล้วไม่ทำอะไรใน 30 วิ = ตัดทิ้ง
    const cleanup = () => {
        ws.open = false; clearInterval(pingIv); clearTimeout(hsTimer);
        totalConns = Math.max(0, totalConns - 1);
        const n = (ipConns.get(ip) || 1) - 1; if (n <= 0) ipConns.delete(ip); else ipConns.set(ip, n);
        onDisconnect(ws);
    };
    socket.on('close', cleanup); socket.on('error', () => ws.close());

    socket.on('data', chunk => {
        if (!ws.open) return;
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
            const b0 = buf[0], b1 = buf[1], fin = (b0 & 0x80) !== 0, op = b0 & 0x0f, masked = (b1 & 0x80) !== 0;
            let len = b1 & 0x7f, off = 2;
            if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
            else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
            const lim = frameLimit(ws);
            if (!masked || len > lim) return ws.close(1009);
            if (buf.length < off + 4 + len) return;
            const mask = buf.subarray(off, off + 4), raw = buf.subarray(off + 4, off + 4 + len);
            buf = buf.subarray(off + 4 + len);
            const out = Buffer.allocUnsafe(len);
            for (let i = 0; i < len; i++) out[i] = raw[i] ^ mask[i & 3];

            if (op === 8) return ws.close(1000);
            if (op === 9) { try { socket.write(Buffer.concat([Buffer.from([0x8a, out.length]), out])); } catch (e) { } continue; }
            if (op === 10) { alive = true; continue; }
            if (op === 1 || op === 2) { frag = [out]; fragOp = op; }
            else if (op === 0 && fragOp) { frag.push(out); if (frag.reduce((a, x) => a + x.length, 0) > lim) return ws.close(1009); }
            else return ws.close(1002);
            if (fin && fragOp) {
                const msg = Buffer.concat(frag); frag = []; const was = fragOp; fragOp = 0;
                if (was === 1) { try { onText(ws, msg.toString('utf8')); } catch (e) { console.error('onText:', e && e.message); } }
            }
        }
    });
}

server.on('upgrade', (req, socket) => {
    const wkey = String(req.headers['sec-websocket-key'] || '');
    if ((req.url || '').split('?')[0] !== '/ws' || !/^[A-Za-z0-9+/]{22}==$/.test(wkey) || String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || req.headers['sec-websocket-version'] !== '13') { socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); return socket.destroy(); }
    socket.on('error', () => { });
    const origin = req.headers.origin, host = req.headers.host;
    let ok = !origin;
    if (origin) {
        try { const u = new URL(origin); ok = u.host === host || EXTRA_ORIGINS.has(origin); } catch (e) { ok = false; }
    }
    if (!ok) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
    attachWs(req, socket);
});

// ---------- ตรรกะห้อง ----------
function onDisconnect(ws) {
    const r = ws.room; if (!r) return;
    if (ws.role === 'dm' && r.dm === ws) {
        r.dm = null; r.dmSeen = Date.now(); saveRoom(r);
        bcast(r, { t: 'dm', online: false }, true);
    } else if (ws.role === 'player' && ws.pid && r.clients.get(ws.pid) === ws) {
        r.clients.delete(ws.pid);
        bcastRoster(r);
    }
}

// ทำความสะอาดพรีเซตกฎที่ DM ส่งมา: จำกัดขนาด/ความลึก/ชนิดข้อมูล (สูตรจะถูกตรวจซ้ำที่เครื่องผู้เล่นก่อนใช้งานเสมอ)
function rulesClean(v, depth) {
    depth = depth || 0;
    if (typeof v === 'string') return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, 400);
    if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
    if (typeof v === 'boolean') return v;
    if (v == null || depth >= 5) return null;
    if (Array.isArray(v)) return v.slice(0, 30).map(x => rulesClean(x, depth + 1));
    if (typeof v === 'object') {
        const o = {}; let n = 0;
        for (const k of Object.keys(v)) {
            if (RESERVED.has(k) || !/^[A-Za-z0-9_]{1,24}$/.test(k)) continue;
            if (++n > 40) break;
            o[k] = rulesClean(v[k], depth + 1);
        }
        return o;
    }
    return null;
}

function sendFullToPlayer(r, ws, pid) {
    const p = r.players[pid];
    send(ws, { t: 'joined', pid, token: p.token, room: roomInfo(r), players: pubPlayers(r), owners: r.owners });
    if (r.map) send(ws, { t: 'map', key: r.map.key, data: r.map.data });
    if (r.fog) send(ws, { t: 'fog', key: r.fog.key, cells: r.fog.cells });
    r.av.forEach((v, id) => send(ws, { t: 'av', id, key: v.key, data: v.data }));
    if (r.rules) send(ws, { t: 'rules', rules: r.rules });
    if (r.state) send(ws, Object.assign({ t: 'state' }, r.state));
    if (r.rolls && r.rolls.length) send(ws, { t: 'rolls', list: r.rolls });
}

function onText(ws, raw) {
    if (!wsRate(ws)) return;
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (!m || typeof m !== 'object' || typeof m.t !== 'string') return;
    const t = m.t;

    if (t === 'create') {
        if (ws.room) return;
        if (!rateOk(ws.ip, 5, 10)) return send(ws, { t: 'error', code: 'rate', msg: 'สร้างห้องถี่เกินไป รอสักครู่' });
        if (rooms.size >= MAX_ROOMS) return send(ws, { t: 'error', code: 'full', msg: 'เซิร์ฟเวอร์มีห้องเต็มแล้ว' });
        let mine = 0; rooms.forEach(x => { if (x.ownerIp === ws.ip) mine++; });
        if (mine >= MAX_ROOMS_PER_IP) return send(ws, { t: 'error', code: 'full', msg: 'คุณเปิดห้องครบโควตาแล้ว ปิดห้องเก่าก่อน' });
        let code; do { code = randCode(6); } while (rooms.has(code));
        const pw = cleanStr(m.password, 64);
        const r = {
            code, name: cleanStr(m.name, 40) || 'ห้องผจญภัย',
            max: Math.max(1, Math.min(16, Math.round(Number(m.max)) || 6)),
            policy: m.policy === 'open' ? 'open' : 'approve', locked: false,
            pwHash: pw ? hashPw(pw) : '', dmKey: randHex(24),
            created: Date.now(), dmSeen: Date.now(), ownerIp: ws.ip,
            players: {}, owners: {}, state: null, rules: null, dm: ws, clients: new Map(), map: null, fog: null, av: new Map(), rolls: []
        };
        rooms.set(code, r); saveRoom(r);
        ws.room = r; ws.role = 'dm';
        return send(ws, { t: 'created', code, dmKey: r.dmKey, room: roomInfo(r), players: [] });
    }

    if (t === 'resume') {
        if (ws.room) return;
        const r = rooms.get(cleanStr(m.code, 8).toUpperCase());
        if (!r || !eq(m.dmKey, r.dmKey)) return send(ws, { t: 'error', code: 'resume_failed', msg: 'ไม่พบห้องเดิมหรือกุญแจไม่ถูกต้อง' });
        if (r.dm && r.dm !== ws) { send(r.dm, { t: 'error', code: 'replaced', msg: 'เปิดห้องนี้จากแท็บอื่นแล้ว' }); r.dm.close(); }
        r.dm = ws; r.dmSeen = Date.now(); r.ownerIp = ws.ip; ws.room = r; ws.role = 'dm';
        saveRoom(r);
        send(ws, { t: 'resumed', room: roomInfo(r), players: pubPlayers(r), owners: r.owners });
        return bcast(r, { t: 'dm', online: true }, true);
    }

    if (t === 'join') {
        if (ws.room) return;
        const r = rooms.get(cleanStr(m.code, 8).toUpperCase());
        if (!r) {
            if (!rateOk(ws.ip, 1, 20)) return send(ws, { t: 'error', code: 'rate', msg: 'ลองถี่เกินไป' });   // กันไล่เดารหัสห้อง
            return send(ws, { t: 'error', code: 'not_found', msg: 'ไม่พบรหัสห้องนี้' });
        }
        const pid = cleanId(m.pid), tok = cleanStr(m.token, 64);
        let p = getP(r, pid);
        if (p && eq(tok, p.token)) {
            if (m.name) p.name = cleanStr(m.name, 24) || p.name;
        } else {
            if (!rateOk(ws.ip, 2, 12)) return send(ws, { t: 'error', code: 'rate', msg: 'ลองเข้าห้องถี่เกินไป' });
            if (!checkPw(m.password, r.pwHash)) return send(ws, { t: 'error', code: 'bad_pw', msg: 'รหัสผ่านห้องไม่ถูกต้อง' });
            const active = Object.values(r.players).filter(x => x.status !== 'denied').length;
            if (active >= r.max) return send(ws, { t: 'error', code: 'room_full', msg: 'ห้องเต็มแล้ว' });
            const name = cleanStr(m.name, 24);
            if (!name) return send(ws, { t: 'error', code: 'no_name', msg: 'ใส่ชื่อก่อนเข้าห้อง' });
            const newId = 'p_' + randHex(8);
            p = { pid: newId, token: randHex(20), name, status: r.policy === 'open' ? 'approved' : 'pending', role: 'player' };
            r.players[newId] = p;
        }
        const prev = r.clients.get(p.pid);
        if (prev && prev !== ws) { prev.room = null; prev.close(1000); }
        ws.room = r; ws.role = 'player'; ws.pid = p.pid;
        r.clients.set(p.pid, ws); saveRoom(r);
        if (p.status === 'approved') { sendFullToPlayer(r, ws, p.pid); bcastRoster(r); }
        else { send(ws, { t: 'pending', pid: p.pid, token: p.token, room: roomInfo(r) }); send(r.dm, { t: 'request', pid: p.pid, name: p.name }); bcastRoster(r); }
        return;
    }

    const r = ws.room; if (!r) return;

    if (ws.role === 'dm') {
        r.dmSeen = Date.now();
        if (t === 'approve') {
            const p = getP(r, cleanId(m.pid)); if (!p) return;
            if (m.ok) {
                p.status = 'approved'; saveRoom(r);
                const c = r.clients.get(p.pid); if (c) sendFullToPlayer(r, c, p.pid);
                bcastRoster(r);
            } else { kickPid(r, p.pid, 'denied'); saveRoom(r); bcastRoster(r); }
        } else if (t === 'kick') {
            const pid = cleanId(m.pid); if (!getP(r, pid)) return;
            kickPid(r, pid, 'kicked'); saveRoom(r); bcastRoster(r);
        } else if (t === 'owners') {
            if (!m.owners || typeof m.owners !== 'object') return;
            const next = {};
            for (const [tid, pid] of Object.entries(m.owners)) {
                const a = cleanId(tid), b = cleanId(pid);
                const pb = getP(r, b);
                if (a && b && pb && pb.status === 'approved') next[a] = b;
            }
            r.owners = next; saveRoom(r);
            bcast(r, { t: 'owners', owners: r.owners }, true);
        } else if (t === 'rules') {
            if (!m.rules || typeof m.rules !== 'object' || Array.isArray(m.rules) || jsonLen(m.rules) > 24 * 1024) return send(ws, { t: 'error', code: 'bad_rules', msg: 'ข้อมูลกฎใหญ่เกินกำหนด' });
            r.rules = rulesClean(m.rules);
            saveRoomSoon(r);
            bcast(r, { t: 'rules', rules: r.rules }, true);
        } else if (t === 'settings') {
            if (typeof m.locked === 'boolean') r.locked = m.locked;
            if (m.policy === 'open' || m.policy === 'approve') r.policy = m.policy;
            if (m.max != null) r.max = Math.max(1, Math.min(16, Math.round(Number(m.max)) || r.max));
            saveRoom(r);
            const o = { t: 'room', room: roomInfo(r) }; send(r.dm, o); bcast(r, o, true);
        } else if (t === 'map') {
            if (!m.key) { r.map = null; bcast(r, { t: 'map', key: null }, true); }
            else if (imgOk(m.data, MAX_MSG - 4096)) { r.map = { key: cleanStr(m.key, 80), data: m.data }; bcast(r, { t: 'map', key: r.map.key, data: r.map.data }, true); }
            else send(ws, { t: 'error', code: 'bad_map', msg: 'รูปแมพใหญ่เกินกำหนดหรือไม่ใช่รูปภาพ' });
        } else if (t === 'av') {
            const id = cleanId(m.id);
            if (id && (r.av.has(id) || r.av.size < MAX_AV_PER_ROOM) && imgOk(m.data, 256 * 1024)) { const v = { key: cleanStr(m.key, 80), data: m.data }; r.av.set(id, v); bcast(r, { t: 'av', id, key: v.key, data: v.data }, true); }
        } else if (t === 'fog') {
            if (!m.cells || typeof m.cells !== 'object' || Array.isArray(m.cells)) return;
            const clean = {}; let n = 0;
            for (const [k, v] of Object.entries(m.cells)) {
                if (n++ > 40000) break;
                if (/^-?\d{1,4},-?\d{1,4}$/.test(k) && (v === 'dark' || v === 'shadow')) clean[k] = v;
            }
            r.fog = { key: cleanStr(m.key, 80), cells: clean };
            bcast(r, { t: 'fog', key: r.fog.key, cells: clean }, true);
        } else if (t === 'state') {
            const toks = Array.isArray(m.tokens) ? m.tokens.slice(0, 500) : [];
            const aoeL = Array.isArray(m.aoe) ? m.aoe.slice(0, 100) : [];
            if (jsonLen(toks) > 4 * 1024 * 1024 || jsonLen(aoeL) > 128 * 1024) return send(ws, { t: 'error', code: 'bad_state', msg: 'ข้อมูลกระดานใหญ่เกินกำหนด' });
            r.state = { rev: Number(m.rev) || 0, tokens: toks,
                aoe: aoeL,
                grid: m.grid && typeof m.grid === 'object' && !Array.isArray(m.grid) && jsonLen(m.grid) <= 2048 ? m.grid : {},
                w: Number(m.w) || 1600, h: Number(m.h) || 1100, mapKey: m.mapKey ? cleanStr(m.mapKey, 80) : null, blank: !!m.blank };
            const ids = new Set(r.state.tokens.map(x => x && x.id));
            r.av.forEach((_, id) => { if (!ids.has(id)) r.av.delete(id); });
            saveRoomSoon(r);
            bcast(r, Object.assign({ t: 'state' }, r.state), true);
        } else if (t === 'roll') {
            if (!m.entry || typeof m.entry !== 'object' || jsonLen(m.entry) > 4096) return;
            r.rolls = r.rolls || [];
            r.rolls.push(m.entry);
            if (r.rolls.length > 200) r.rolls.shift();
            bcast(r, { t: 'roll', entry: m.entry, dice: Array.isArray(m.dice) ? m.dice.slice(0, 12) : null, label: cleanStr(m.label, 80), text: cleanStr(m.text, 80) }, true);
        } else if (t === 'tell') {
            const c = r.clients.get(cleanId(m.pid));
            if (c && m.msg && typeof m.msg === 'object' && (m.msg.t === 'claimfail' || m.msg.t === 'notice')) send(c, { t: m.msg.t, text: cleanStr(m.msg.text, 120) });
        } else if (t === 'close') {
            closeRoom(r, 'closed');
        }
        return;
    }

    if (ws.role === 'player') {
        const p = getP(r, ws.pid); if (!p || p.status !== 'approved') return;
        if (!rateOk(ws.ip, 1, 30)) return;
        if (t === 'claim') {
            const tid = cleanId(m.tokenId);
            if (tid && r.dm) send(r.dm, { t: 'claim', pid: p.pid, tokenId: tid });
        } else if (t === 'release') {
            if (r.dm) send(r.dm, { t: 'release', pid: p.pid });
        } else if (t === 'move') {
            if (r.locked) return;
            const id = cleanId(m.id), x = Number(m.x), y = Number(m.y);
            if (!id || ownerOf(r, id) !== p.pid || !Number.isFinite(x) || !Number.isFinite(y)) return;
            if (r.dm) send(r.dm, { t: 'move', pid: p.pid, id, x, y });
        } else if (t === 'aoe') {
            const tpl = (m.tpl && typeof m.tpl === 'object' && !Array.isArray(m.tpl) && jsonLen(m.tpl) <= 1024) ? m.tpl : null;
            if (r.dm) send(r.dm, { t: 'aoe', pid: p.pid, op: cleanStr(m.op, 12), tpl, id: cleanId(m.id) });
        } else if (t === 'import') {
            if (!rateOk(ws.ip, 5, 30)) return;
            if (r.dm && m.char && typeof m.char === 'object' && !Array.isArray(m.char)) {
                if (JSON.stringify(m.char).length <= 350 * 1024) {
                    send(r.dm, { t: 'import', pid: p.pid, char: m.char });
                }
            }
        } else if (t === 'av') {
            if (!rateOk(ws.ip, 5, 30)) return;
            const id = cleanId(m.id);
            if (id && ownerOf(r, id) === p.pid && imgOk(m.data, 256 * 1024)) {
                if (r.dm) send(r.dm, { t: 'av', pid: p.pid, id, data: m.data });
            }
        } else if (t === 'edit') {
            const id = cleanId(m.id);
            if (!id || ownerOf(r, id) !== p.pid) return;
            if (!m.patch || typeof m.patch !== 'object' || Array.isArray(m.patch) || jsonLen(m.patch) > 64 * 1024) return;
            if (r.dm) send(r.dm, { t: 'edit', pid: p.pid, id, patch: m.patch });
        } else if (t === 'roll') {
            if (r.dm && m.entry && typeof m.entry === 'object' && !Array.isArray(m.entry) && jsonLen(m.entry) <= 2048) send(r.dm, { t: 'roll', pid: p.pid, entry: m.entry, dice: Array.isArray(m.dice) ? m.dice.slice(0, 12) : null, label: cleanStr(m.label, 80), text: cleanStr(m.text, 80) });
        }
    }
}

process.on('uncaughtException', e => console.error('uncaught:', e && e.stack || e));
process.on('unhandledRejection', e => console.error('unhandled:', e && e.stack || e));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { flushAll(); } catch (e) { } process.exit(0); });

server.listen(PORT, HOST, () => console.log(`D&D Battle Map server: http://${HOST}:${PORT} (data: ${DATA_DIR})`));
