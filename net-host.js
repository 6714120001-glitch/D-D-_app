/* js/features/net-host.js — ฝั่ง DM ของระบบห้องออนไลน์ (โหลดก่อน ui-layout.js)
   - ต่อ WebSocket ไปยังเซิร์ฟเวอร์ที่ส่งหน้านี้มา (server.js) เปิดห้อง/ต่อห้องเดิม รับคำขอเข้าห้องของผู้เล่น
   - ส่ง "สถานะที่กรองแล้ว" ให้ผู้เล่น: ไม่ส่งหมุดที่ซ่อน/ซุ่ม, กำแพง, จุดเกิด; ศัตรู/NPC ส่งสเตตัสเฉพาะตัวที่ DM อนุญาต (publicSheet)
   - ผู้เล่นย้าย/แก้ไขได้เฉพาะหมุดที่ DM มอบให้ หรือนำเข้าตัวละครของตัวเองเข้ามา
   - ข้อมูลลับอยู่แค่ในเบราว์เซอร์ของ DM เซิร์ฟเวอร์ไม่เห็นเลย
   ใช้ API ภายนอกผ่าน window.mapddNet */
(function () {
    'use strict';
    const KEY = 'mapdd_net_v1';
    const $ = id => document.getElementById(id);
    let S = { code: null, dmKey: null, owners: {}, active: false };
    try { const r = JSON.parse(localStorage.getItem(KEY)); if (r && typeof r === 'object') S = Object.assign(S, r); } catch (e) { }
    if (!S.owners || typeof S.owners !== 'object') S.owners = {};
    const saveS = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { } };
    const toast = m => { try { showToast(m); } catch (e) { } };
    // escape ครบ & < > " ' ` (ไม่พึ่ง escapeHtml ภายนอก)
    const esc = s => String(s == null ? '' : s).replace(/[&<>"'`]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' }[c]));
    // ล้างข้อความจากผู้เล่น: ตัดอักขระควบคุมและ < > " ` ทิ้งตั้งแต่ขาเข้า (กัน XSS ชั้นที่สอง ต่อให้จุดแสดงผลลืม escape)
    const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>"`]/g, '').trim().slice(0, n);
    // ล้างอ็อบเจ็กต์ที่ผู้เล่นส่งมา: ตัดคีย์อันตราย (__proto__ ฯลฯ) จำกัดความลึก/จำนวน/ความยาว
    const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
    function cleanObj(v, depth) {
        depth = depth || 0;
        if (v == null) return null;
        if (typeof v === 'string') return v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f<>]/g, '').slice(0, 400);
        if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
        if (typeof v === 'boolean') return v;
        if (depth >= 3) return null;
        if (Array.isArray(v)) return v.slice(0, 20).map(x => cleanObj(x, depth + 1));
        if (typeof v === 'object') {
            const o = {}; let n = 0;
            for (const k of Object.keys(v)) {
                if (BAD_KEYS.has(k) || !/^[A-Za-z0-9_]{1,24}$/.test(k)) continue;
                if (++n > 30) break;
                o[k] = cleanObj(v[k], depth + 1);
            }
            return o;
        }
        return null;
    }
    const cleanList = v => (Array.isArray(v) ? v : []).filter(x => x && typeof x === 'object' && !Array.isArray(x)).slice(0, 80).map(x => cleanObj(x, 0));
    const importAt = {};   // เวลานำเข้าตัวละครล่าสุดของผู้เล่นแต่ละคน (กันสแปม)
    const MAX_TOKENS = 200;

    let ws = null, st = 'off', room = null, roster = [], retry = 0, rtimer = 0, hint = '', wantCreate = null, everOpen = false, stopped = false;
    let panel = null, panelOpen = false, rev = 0, syncTimer = 0;
    let sent = { fog: null, map: undefined, av: {} };
    let lastDiceDetail = null;
    const wsUrl = () => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    const isPlayerTok = t => (t.faction || 'player') === 'player';
    const hidden = t => !!(window.mapddViewOf && window.mapddViewOf(t, 'player') === 'none');

    // ---------- การเชื่อมต่อ ----------
    function send(o) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(o)); return true; } return false; }
    function connect() {
        if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
        clearTimeout(rtimer); stopped = false; st = 'connecting'; paint();
        let sock;
        try { sock = new WebSocket(wsUrl()); } catch (e) { st = 'off'; hint = 'เปิดการเชื่อมต่อไม่ได้'; paint(); return; }
        ws = sock;
        sock.onopen = () => {
            everOpen = true; retry = 0; st = 'on'; hint = '';
            if (wantCreate) { const w = wantCreate; wantCreate = null; send(Object.assign({ t: 'create' }, w)); }
            else if (S.active && S.code && S.dmKey) send({ t: 'resume', code: S.code, dmKey: S.dmKey });
            paint();
        };
        sock.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } try { onMsg(m); } catch (e) { console.error('net-host:', e); } };
        sock.onclose = () => {
            if (ws === sock) ws = null;
            st = 'off';
            if (!everOpen) hint = 'ต่อเซิร์ฟเวอร์ไม่ได้ — ต้องเปิดหน้านี้จากที่อยู่ของเซิร์ฟเวอร์ห้อง (ไม่ใช่ GitHub Pages)';
            if (!stopped && (S.active || wantCreate) && everOpen) { retry++; rtimer = setTimeout(connect, Math.min(8000, 800 * Math.pow(2, Math.min(retry, 4)))); }
            paint();
        };
        sock.onerror = () => { };
    }
    function createRoom(opts) {
        opts = opts || {};
        wantCreate = { name: opts.name, max: opts.max, policy: opts.policy, password: opts.password || undefined };
        if (ws && ws.readyState === 1) { const w = wantCreate; wantCreate = null; send(Object.assign({ t: 'create' }, w)); } else connect();
    }
    function forget() {
        S = { code: null, dmKey: null, owners: {}, active: false }; saveS(); room = null; roster = []; stopped = true;
        if (ws) { try { ws.close(); } catch (e) { } ws = null; } st = 'off'; paint();
    }
    function remember(code, name) {
        try {
            const a = (JSON.parse(localStorage.getItem('mapdd_recent')) || []).filter(x => x.code !== code);
            a.unshift({ code, name, role: 'dm', t: Date.now() }); localStorage.setItem('mapdd_recent', JSON.stringify(a.slice(0, 8)));
        } catch (e) { }
    }

    // ---------- ข้อความจากเซิร์ฟเวอร์ ----------
    function onMsg(m) {
        switch (m.t) {
            case 'created':
                S = { code: m.code, dmKey: m.dmKey, owners: {}, active: true }; saveS();
                room = m.room; roster = m.players || []; remember(m.code, room.name); fullSync(); panelOpen = true; paint();
                toast('เปิดห้องแล้ว รหัส ' + m.code); break;
            case 'resumed':
                room = m.room; roster = m.players || []; send({ t: 'owners', owners: S.owners }); fullSync(); paint(); break;
            case 'roster': roster = m.players || []; pruneOwners(); paint(); break;
            case 'request': toast(`${txt(m.name, 24)} ขอเข้าห้อง`); panelOpen = true; paint(); break;
            case 'room': room = m.room; paint(); break;
            case 'claim': doClaim(m); break;
            case 'release': setOwner(m.pid, null); break;
            case 'move': applyMove(m, 0); break;
            case 'aoe': applyPlayerAoe(m); break;
            case 'import': applyPlayerImport(m); break;
            case 'av': applyPlayerAvatar(m); break;
            case 'edit': applyPlayerEdit(m); break;
            case 'roll': applyPlayerRoll(m); break;
            case 'closed': forget(); toast('ปิดห้องแล้ว'); break;
            case 'error':
                if (m.code === 'resume_failed') { S.active = false; S.code = null; S.dmKey = null; saveS(); room = null; stopped = true; hint = 'ห้องเดิมหมดอายุหรือต่อไม่ได้ — สร้างห้องใหม่ได้'; }
                else if (m.code === 'replaced') { S.active = false; saveS(); room = null; stopped = true; hint = 'มีการเปิดห้องนี้จากที่อื่นแล้ว'; }
                else toast(m.msg || 'เกิดข้อผิดพลาด');
                paint(); break;
        }
    }

    // ---------- สถานะที่กรองแล้ว ----------
    const ownerName = id => { const pid = S.owners[id]; if (!pid) return ''; const p = roster.find(x => x.pid === pid); return p ? p.name : ''; };
    function pubToken(t) {
        if (hidden(t)) return null;
        const pl = isPlayerTok(t);
        const canSeeSheet = pl || !!t.publicSheet;
        const o = { id: t.id, name: t.name, faction: t.faction || 'player', x: t.x, y: t.y, size: t.size || 1, color: t.color || '#10b981',
            emoji: t.emoji || '', av: t.avatar ? 1 : 0, cond: Array.isArray(t.conditions) ? t.conditions.slice(0, 6) : [],
            canSee: canSeeSheet, lockEdit: !!t.lockEdit };
        if (canSeeSheet) {
            o.hp = t.hp; o.maxHp = t.maxHp; o.mp = t.mp; o.maxMp = t.maxMp;
            o.ac = t.ac; o.baseAc = t.baseAc; o.cls = t.charClass || ''; o.lv = t.level || 1;
            o.owner = pl ? ownerName(t.id) : '';
            o.hr = t.hr ? JSON.parse(JSON.stringify(t.hr)) : null;
            o.cx = t.cx ? JSON.parse(JSON.stringify(t.cx)) : null;
        }
        return o;
    }
    const hashStr = s => { let h = 5381; const step = Math.max(1, Math.floor(s.length / 2000)); for (let i = 0; i < s.length; i += step) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
    const mapKeyNow = () => state.mapImageSrc ? state.mapImageSrc.length + ':' + hashStr(state.mapImageSrc) : null;
    const avKey = t => t.avatar.length + ':' + hashStr(t.avatar);
    function thumb(t) {
        try {
            const im = avatarCache[t.avatar]; if (!im || !im.complete || !im.naturalWidth) return null;
            const cv = document.createElement('canvas'); cv.width = cv.height = 128;
            const g = cv.getContext('2d'), s = Math.min(im.naturalWidth, im.naturalHeight);
            g.drawImage(im, (im.naturalWidth - s) / 2, (im.naturalHeight - s) / 2, s, s, 0, 0, 128, 128);
            return cv.toDataURL('image/jpeg', 0.82);
        } catch (e) { return null; }
    }
    function sendRules() {   // ส่งกฎที่ใช้อยู่ให้เซิร์ฟเวอร์ แล้วเซิร์ฟเวอร์ส่งต่อผู้เล่นทุกคน (และคนที่เข้าห้องทีหลัง)
        if (!(S.active && room) || !window.mapddRules) return;
        send({ t: 'rules', rules: window.mapddRules.exportActive() });
    }
    window.addEventListener('mapdd:rules', () => sendRules());
    function fullSync() { sent = { fog: null, map: undefined, av: {} }; sendRules(); syncNow(); }
    function schedule() { if (!(S.active && room)) return; clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 120); }
    function syncNow() {
        if (!(ws && ws.readyState === 1 && S.active && room)) return;
        const mk = mapKeyNow();
        if (mk !== sent.map) { if (mk) send({ t: 'map', key: mk, data: state.mapImageSrc }); else send({ t: 'map', key: null }); sent.map = mk; }
        state.tokens.forEach(t => {
            if (!t.avatar || hidden(t)) return;
            const k = avKey(t);
            if (sent.av[t.id] === k) return;
            const d = thumb(t); if (d) { send({ t: 'av', id: t.id, key: k, data: d }); sent.av[t.id] = k; }
        });
        const cells = (state.fog && state.fog.cells) || {}, sig = JSON.stringify(cells);
        if (sig !== sent.fog) { send({ t: 'fog', key: hashStr(sig) + ':' + sig.length, cells }); sent.fog = sig; }
        const g = state.grid;
        const aoe = (state.aoeTemplates || []).map(a => ({ id: a.id, shape: a.shape, color: a.color, radiusFeet: a.radiusFeet, x: a.x, y: a.y, label: a.label || '' }));
        send({ t: 'state', rev: ++rev, tokens: state.tokens.map(pubToken).filter(Boolean), aoe,
            grid: { size: g.size, offsetX: g.offsetX, offsetY: g.offsetY, visible: g.visible, color: g.color, opacity: g.opacity },
            w: state.mapWidth, h: state.mapHeight, mapKey: mk, blank: !!state.isBlankMap });
    }

    // ---------- เจ้าของหมุด ----------
    const approvedPid = pid => roster.some(p => p.pid === pid && p.status === 'approved');
    function pruneOwners() {
        let ch = false;
        for (const id of Object.keys(S.owners)) if (!approvedPid(S.owners[id]) || !state.tokens.some(t => t.id === id)) { delete S.owners[id]; ch = true; }
        if (ch) { saveS(); send({ t: 'owners', owners: S.owners }); schedule(); }
    }
    function setOwner(pid, tokenId) {
        for (const id of Object.keys(S.owners)) if (S.owners[id] === pid) delete S.owners[id];
        if (tokenId) S.owners[tokenId] = pid;
        saveS(); send({ t: 'owners', owners: S.owners }); schedule(); paint();
    }
    const tell = (pid, text) => send({ t: 'tell', pid, msg: { t: 'claimfail', text } });
    function doClaim(m) {
        const t = state.tokens.find(x => x.id === m.tokenId);
        if (!t || !isPlayerTok(t) || hidden(t)) return tell(m.pid, 'เลือกตัวละครนี้ไม่ได้');
        const cur = S.owners[t.id];
        if (cur && cur !== m.pid) return tell(m.pid, 'ตัวละครนี้มีเจ้าของแล้ว');
        setOwner(m.pid, t.id);
        const p = roster.find(x => x.pid === m.pid);
        toast(`${p ? txt(p.name, 24) : 'ผู้เล่น'} เลือก ${txt(t.name, 40)}`);
    }

    // ---------- คำสั่งจากผู้เล่น (ย้าย / AoE / นำเข้า / รูปหมุด / แก้ไขตัวละคร / ทอยเต๋า) ----------
    function applyMove(m, tries) {
        if (S.owners[m.id] !== m.pid) return;
        if (room && room.locked) return;
        const t = state.tokens.find(x => x.id === m.id); if (!t) return;
        if (typeof draggingToken !== 'undefined' && draggingToken) {
            if (tries < 30) setTimeout(() => applyMove(m, tries + 1), 150);
            return;
        }
        const x = Number(m.x), y = Number(m.y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > state.mapWidth || y > state.mapHeight) return;
        const p = snapPositionToGrid(x, y, t.size || 1);
        t.x = p.x; t.y = p.y;
        if (window.mapddSyncRevealPos) window.mapddSyncRevealPos(t);
        renderAll(); saveToLocalStorage();
        if (window.mapddRevealToken) window.mapddRevealToken(t);
        if (window.mapddAmbushCheck && isPlayerTok(t)) window.mapddAmbushCheck([t]);
    }

    function applyPlayerAoe(m) {
        if (!Array.isArray(state.aoeTemplates)) state.aoeTemplates = [];
        if (m.op === 'add' && m.tpl && typeof m.tpl === 'object') {
            if (state.aoeTemplates.length >= 100) return;
            const shape = m.tpl.shape === 'square' ? 'square' : 'circle';
            const radiusFeet = Math.min(500, Math.max(5, Math.round(Number(m.tpl.radiusFeet) || 20)));
            const x = Math.max(0, Math.min(state.mapWidth, Number(m.tpl.x) || 0));
            const y = Math.max(0, Math.min(state.mapHeight, Number(m.tpl.y) || 0));
            const color = safeColor(m.tpl.color, '#ef4444');
            const label = txt(m.tpl.label, 40);
            state.aoeTemplates.push({ id: 'aoe-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), shape, color, radiusFeet, x, y, label });
            renderAll(); saveToLocalStorage();
        } else if (m.op === 'del' && m.id) {
            state.aoeTemplates = state.aoeTemplates.filter(a => a.id !== m.id);
            if (selectedAoeId === m.id) { selectedAoeId = null; updateSelectedAoeBar(); }
            renderAll(); saveToLocalStorage();
        }
    }

    function applyPlayerImport(m) {
        const p = roster.find(x => x.pid === m.pid);
        if (!p || p.status !== 'approved') return;
        const ch = m.char;
        if (!ch || typeof ch !== 'object' || Array.isArray(ch)) return;
        if (ownsLocked(m.pid)) return notice(m.pid, 'DM ล็อกตัวละครของคุณไว้ นำเข้าตัวละครใหม่ไม่ได้');
        if (Date.now() - (importAt[m.pid] || 0) < 10000) return toast('นำเข้าถี่เกินไป รอสักครู่');   // 1 ครั้ง / 10 วินาที / คน
        if (state.tokens.length >= MAX_TOKENS) return toast('หมุดบนกระดานเต็มแล้ว นำเข้าเพิ่มไม่ได้');
        importAt[m.pid] = Date.now();
        const st = ch.st || ch.stats || {};
        const RL = window.mapddRules, RS = RL.stat;
        const g = k => { const v = Number(st[k] ?? st[k.toLowerCase()] ?? RS.def); return Number.isFinite(v) ? Math.max(RS.min, Math.min(RS.max, Math.round(v))) : RS.def; };
        const stObj = {}; RL.KEYS.forEach(k => { stObj[k] = g(k); });
        const lv = Math.max(1, Math.min(RL.levelMax, Math.round(Number(ch.lv ?? ch.level ?? 1)) || 1));
        const hpA = Array.isArray(ch.hp) ? ch.hp : [ch.hp, ch.hp];
        const mpA = Array.isArray(ch.mp) ? ch.mp : [ch.mp, ch.mp];
        const baseHp = Math.max(1, Number(hpA[1]) || 10);
        const baseMp = Math.max(0, Number(mpA[1]) || 0);
        const maxHp = RL.hpMax(baseHp, lv, stObj);
        const maxMp = RL.mpMax(baseMp, lv, stObj);
        const hp = Math.min(maxHp, hpA[0] == null ? maxHp : Math.max(0, Number(hpA[0]) || 0));
        const mp = Math.min(maxMp, mpA[0] == null ? maxMp : Math.max(0, Number(mpA[0]) || 0));
        const checks = {}; RL.KEYS.forEach(k => { checks[k] = RL.check(k, g(k)); });
        const ac = Number(ch.ac) > 0 ? Number(ch.ac) : RL.ac(stObj, lv, 0, 0);
        const lst = cleanList;
        const cx = {
            eq: lst(ch.eq), ab: lst(ch.ab), mg: lst(ch.mg), bag: lst(ch.bag), buff: lst(ch.buff),
            gold: Math.max(0, Math.min(9999999, Math.round(Number(ch.gold)) || 0)),
            acMod: ch.acMod != null ? Math.max(-20, Math.min(50, Math.round(Number(ch.acMod)) || 0)) : 0,
            defMod: ch.defMod != null ? Math.max(-20, Math.min(50, Math.round(Number(ch.defMod)) || 0)) : 0,
            extra: {}
        };
        const rawAv = ch.img || ch.avatar || ch.image || (ch.hr && ch.hr.avatar) || '';
        const avatar = safeImg(rawAv);
        const r = container.getBoundingClientRect();
        const center = screenToWorld(r.width / 2, r.height / 2);
        const pos = snapPositionToGrid(center.x, center.y, 1);
        const t = ensureTokenRpgData({
            id: 'tok-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
            name: txt(ch.name || p.name || 'ผู้เล่น', 40) || 'ผู้เล่น',
            faction: 'player', charClass: txt(ch.class || ch.charClass || '', 40), level: lv,
            baseAc: ac, ac, hp, maxHp, mp, maxMp, size: 1, color: safeColor(ch.color, '#10b981'),
            emoji: avatar ? '' : '⚔️', avatar, x: pos.x, y: pos.y,
            conditions: [], skills: [], inventory: [], cx,
            hr: { st: stObj, dmg: RL.phys(stObj, lv).stPart, checks, baseHp, baseMp }
        });
        if (avatar) {
            const im = new Image();
            im.onload = () => { avatarCache[avatar] = im; renderAll(); schedule(); };
            im.src = avatar;
            avatarCache[avatar] = im;
        }
        if (window.mapddPlaceAtSpawn) window.mapddPlaceAtSpawn(t);
        state.tokens.push(t);
        setOwner(m.pid, t.id);
        renderAll(); saveToLocalStorage();
        toast(`${txt(p.name, 24)} นำเข้าตัวละคร "${txt(t.name, 40)}" ลงกระดานแล้ว`);
    }

    // ---------- ล็อกข้อมูลตัวละครของผู้เล่น (DM กดที่แผงหมุด) ----------
    // ล็อกแล้วผู้เล่นแก้ไม่ได้: ชื่อ คลาส เลเวล สี รูป สเตตัส รายการอุปกรณ์/สกิล/เวท/บัฟ ค่าปรับ AC/DEF และนำเข้าตัวละครใหม่
    // ยังทำได้: ปรับ HP/MP/เงิน, ทอยเต๋า/เช็ก, ใช้ไอเทมและสกิล (จำนวนของในกระเป๋าลดลงได้อย่างเดียว)
    const notice = (pid, text) => send({ t: 'tell', pid, msg: { t: 'notice', text } });
    const ownsLocked = pid => state.tokens.some(x => S.owners[x.id] === pid && x.lockEdit);
    const LOCK_TEXT = 'DM ล็อกข้อมูลตัวละครนี้ไว้ แก้ส่วนนี้ไม่ได้';

    function applyPlayerAvatar(m) {
        if (S.owners[m.id] !== m.pid) return;
        const t = state.tokens.find(x => x.id === m.id);
        if (t && t.lockEdit) { notice(m.pid, LOCK_TEXT); return; }
        if (!t || typeof m.data !== 'string' || !m.data.startsWith('data:image/')) return;
        const avatar = safeImg(m.data);
        if (!avatar) return;
        const im = new Image();
        im.onload = () => {
            avatarCache[avatar] = im;
            t.avatar = avatar;
            t.emoji = '';
            delete sent.av[t.id];
            renderAll();
            saveToLocalStorage();
            if (typeof renderInspector === 'function' && getSelectedToken && getSelectedToken()?.id === t.id) renderInspector();
        };
        im.src = avatar;
    }

    function applyPlayerEdit(m) {
        if (S.owners[m.id] !== m.pid) return;
        const t = state.tokens.find(x => x.id === m.id);
        if (!t || !m.patch || typeof m.patch !== 'object') return;
        const p = m.patch;
        const locked = !!t.lockEdit; let blocked = false;
        if (locked) {   // ตัดฟิลด์ "ตั้งค่า" ทิ้งก่อน เหลือแต่ฟิลด์ที่ใช้เล่น (HP/MP/สถานะ/เงิน/ใช้ของ)
            ['name', 'charClass', 'level', 'color', 'emoji', 'st'].forEach(k => { if (p[k] != null) { delete p[k]; blocked = true; } });
        }
        if (p.name != null) t.name = txt(p.name, 40) || t.name;
        if (p.charClass != null) t.charClass = txt(p.charClass, 40);
        if (p.level != null) { t.level = Math.max(1, Math.min(window.mapddRules.levelMax, Math.round(Number(p.level)) || 1)); if (window.mapddRecalcStats) window.mapddRecalcStats(t, true); }
        if (p.hp != null) t.hp = Math.max(0, Math.min(t.maxHp, Math.round(Number(p.hp)) || 0));
        if (p.mp != null) t.mp = Math.max(0, Math.min(t.maxMp, Math.round(Number(p.mp)) || 0));
        if (p.color != null) t.color = safeColor(p.color, t.color);
        if (p.emoji != null) t.emoji = txt(p.emoji, 8);
        if (Array.isArray(p.conditions)) t.conditions = p.conditions.map(x => txt(x, 24)).filter(Boolean).slice(0, 12);
        if (p.st && typeof p.st === 'object') {
            const RS = window.mapddRules.stat;
            if (!t.hr) { const d = {}; window.mapddRules.KEYS.forEach(k => { d[k] = RS.def; }); t.hr = { st: d, dmg: 0, checks: {}, baseHp: t.maxHp, baseMp: t.maxMp }; }
            ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'].forEach(k => {
                if (p.st[k] != null) t.hr.st[k] = Math.max(RS.min, Math.min(RS.max, Math.round(Number(p.st[k]) || 0)));
            });
            if (window.mapddRecalcStats) window.mapddRecalcStats(t, true);
        }
        if (p.cx && typeof p.cx === 'object') {
            const c = window.mapddEnsureCx ? window.mapddEnsureCx(t) : (t.cx || {});
            ['eq', 'ab', 'mg', 'bag', 'buff'].forEach(l => {
                if (!Array.isArray(p.cx[l])) return;
                const nxt = cleanList(p.cx[l]);
                if (!locked) { c[l] = nxt; return; }
                // ล็อกอยู่: ยอมรับเฉพาะ "ใช้ของในกระเป๋า" = จำนวนและชื่อเท่าเดิม แต่ตัวเลขจำนวนลดลง
                const cur = Array.isArray(c[l]) ? c[l] : [];
                if (l !== 'bag' || nxt.length !== cur.length) { blocked = true; return; }
                nxt.forEach((it, i) => {
                    const o = cur[i]; if (!o) return;
                    if (cleanObj(String(it.a ?? it.name ?? '')) !== cleanObj(String(o.a ?? o.name ?? ''))) { blocked = true; return; }
                    const qk = o.q != null ? 'q' : (o.qty != null ? 'qty' : 'q');
                    const oq = Number(o[qk] ?? 1) || 0, nq = Number(it.q ?? it.qty);
                    if (Number.isFinite(nq) && nq >= 0 && nq < oq) o[qk] = Math.round(nq);
                    else if (Number.isFinite(nq) && nq > oq) blocked = true;
                });
            });
            if (p.cx.gold != null) c.gold = Math.max(0, Math.min(9999999, Math.round(Number(p.cx.gold)) || 0));
            if (p.cx.acMod != null) { if (locked) blocked = true; else c.acMod = Math.max(-20, Math.min(50, Math.round(Number(p.cx.acMod)) || 0)); }
            if (p.cx.defMod != null) { if (locked) blocked = true; else c.defMod = Math.max(-20, Math.min(50, Math.round(Number(p.cx.defMod)) || 0)); }
        }
        renderAll(); saveToLocalStorage();
        if (blocked) { notice(m.pid, LOCK_TEXT); schedule(); }   // ส่งสถานะจริงกลับไปให้หน้าจอผู้เล่นคืนค่าที่พิมพ์ไว้
    }

    function applyPlayerRoll(m) {
        if (!m.entry || typeof m.entry !== 'object') return;
        const e = m.entry;
        const tok = e.tid ? state.tokens.find(x => x.id === e.tid) : null;
        if (tok && hidden(tok)) return;
        const cleanEntry = {
            ts: Date.now(), tid: tok ? tok.id : '',
            who: tok ? tok.name : (txt(e.who, 40) || 'ผู้เล่น'),
            faction: tok ? (tok.faction || 'player') : 'player',
            color: safeColor(tok ? tok.color : e.color, '#10b981'),
            what: txt(e.what, 60) || 'ทอยเต๋า',
            kind: ['attack', 'heal', 'check', 'initiative'].includes(e.kind) ? e.kind : '',
            dice: Array.isArray(e.dice) ? e.dice.slice(0, 12).filter(d => d && typeof d === 'object').map(d => ({ s: Math.max(2, Math.min(100, Math.round(Number(d.s)) || 20)), r: Math.max(1, Math.min(100, Math.round(Number(d.r)) || 1)), dim: !!d.dim })) : [],
            mod: Math.round(Number(e.mod)) || 0,
            total: Math.round(Number(e.total)) || 0
        };
        if (window.mapddRollLog) window.mapddRollLog(cleanEntry, true);
        const lbl = txt(m.label, 80) || txt(cleanEntry.who, 80), txtm = txt(m.text, 80);
        if (cleanEntry.dice.length) {
            window.dispatchEvent(new CustomEvent('mapdd:roll', { detail: { dice: cleanEntry.dice, label: lbl, text: txtm } }));
        }
        send({ t: 'roll', entry: cleanEntry, dice: cleanEntry.dice, label: lbl, text: txtm });
    }

    // ---------- ดักจับการทอยจากฝั่ง DM เพื่อส่งต่อให้ผู้เล่น ----------
    window.addEventListener('mapdd:roll', e => {
        if (e.detail && Array.isArray(e.detail.dice)) lastDiceDetail = { dice: e.detail.dice, label: e.detail.label, text: e.detail.text };
    }, true);
    setTimeout(() => {
        const origLog = window.mapddRollLog;
        if (typeof origLog === 'function') {
            window.mapddRollLog = function (entry, fromNet) {
                origLog.call(this, entry);
                if (fromNet || !(S.active && room)) return;
                const tok = entry && entry.tid ? state.tokens.find(x => x.id === entry.tid) : null;
                const isHide = tok && hidden(tok);
                const pubEntry = {
                    ts: Date.now(), tid: isHide ? '' : (entry.tid || ''),
                    who: isHide ? '(ตัวที่ซ่อน)' : String(entry.who || '?').slice(0, 40),
                    faction: isHide ? 'enemy' : (entry.faction || 'player'),
                    color: isHide ? '#94a3b8' : safeColor(entry.color, '#94a3b8'),
                    what: String(entry.what || 'ทอยเต๋า').slice(0, 60),
                    kind: entry.kind || '',
                    dice: Array.isArray(entry.dice) ? entry.dice : [],
                    mod: Number(entry.mod) || 0, total: Number(entry.total) || 0
                };
                const d = lastDiceDetail; lastDiceDetail = null;
                send({ t: 'roll', entry: pubEntry, dice: isHide ? null : (d && d.dice), label: isHide ? '(ตัวที่ซ่อน)' : (d && d.label), text: d && d.text });
            };
        }
    }, 50);

    // ---------- ปุ่มอนุญาตให้ผู้เล่นดูข้อมูลศัตรู/NPC ในแผงหมุด DM ----------
    window.mapddTogglePublicSheet = function (id) {
        const t = state.tokens.find(x => x.id === id); if (!t) return;
        t.publicSheet = !t.publicSheet;
        saveToLocalStorage(); renderInspector();
        toast(t.publicSheet ? `เปิดเผยสเตตัสของ ${txt(t.name, 40)} ให้ผู้เล่นดูแล้ว` : `ซ่อนสเตตัสของ ${txt(t.name, 40)} จากผู้เล่นแล้ว`);
    };
    const origInspector = window.renderInspector;
    window.renderInspector = function () {
        origInspector.apply(this, arguments);
        const t = getSelectedToken();
        if (!t) return;
        if (isPlayerTok(t)) {
            if (!(S.active && room)) return;
            const lk = !!t.lockEdit;
            document.getElementById('inspectorContent').insertAdjacentHTML('afterbegin', `
            <div class="bg-vtt-card border border-amber-500/40 rounded-2xl p-2.5 space-y-2" data-dm="1">
                <div class="flex items-center justify-between gap-2">
                    <div>
                        <div class="text-[11px] font-bold text-amber-300">🔒 ล็อกข้อมูลตัวละคร (ผู้เล่นออนไลน์)</div>
                        <div class="text-[10px] text-slate-400">${lk ? 'ผู้เล่นแก้ชื่อ/เลเวล/สเตตัส/ของ/สกิลไม่ได้ (ยังปรับ HP/MP ทอย และใช้ไอเทมได้)' : 'ผู้เล่นแก้ข้อมูลตัวละครของตัวเองได้'}</div>
                    </div>
                    <button data-lockedit="${esc(t.id)}" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold shrink-0 ${lk ? 'bg-amber-500 text-slate-950' : 'bg-vtt-bg border border-vtt-border text-slate-300 hover:bg-slate-800'}">${lk ? '🔒 ล็อกอยู่' : '🔓 ปลดล็อกอยู่'}</button>
                </div>
                <div class="flex gap-1.5">
                    <button data-lockall="1" class="flex-1 py-1 rounded-lg text-[10px] font-semibold bg-vtt-bg border border-vtt-border text-slate-300 hover:bg-slate-800">🔒 ล็อกผู้เล่นทุกคน</button>
                    <button data-lockall="0" class="flex-1 py-1 rounded-lg text-[10px] font-semibold bg-vtt-bg border border-vtt-border text-slate-300 hover:bg-slate-800">🔓 ปลดล็อกทุกคน</button>
                </div>
            </div>`);
            return;
        }
        const pub = !!t.publicSheet;
        document.getElementById('inspectorContent').insertAdjacentHTML('afterbegin', `
        <div class="bg-vtt-card border border-sky-500/40 rounded-2xl p-2.5 flex items-center justify-between gap-2" data-dm="1">
            <div>
                <div class="text-[11px] font-bold text-sky-300">🌐 สิทธิ์ดูสเตตัส (ผู้เล่นออนไลน์)</div>
                <div class="text-[10px] text-slate-400">${pub ? 'ผู้เล่นกดดู HP/AC/สเตตัสตัวนี้ได้' : 'ผู้เล่นเห็นแค่ชื่อกับรูป (ปกปิดสเตตัส)'}</div>
            </div>
            <button data-pubsheet="${esc(t.id)}" class="px-2.5 py-1.5 rounded-xl text-[11px] font-bold shrink-0 ${pub ? 'bg-emerald-600 text-white' : 'bg-vtt-bg border border-vtt-border text-slate-300 hover:bg-slate-800'}">${pub ? '👁️ เปิดเผยอยู่' : '🔒 ปกปิดอยู่'}</button>
        </div>`);
    };

    window.mapddToggleLockEdit = function (id) {
        const t = state.tokens.find(x => x.id === id); if (!t) return;
        t.lockEdit = !t.lockEdit;
        saveToLocalStorage(); renderInspector(); schedule();
        toast(t.lockEdit ? `ล็อกข้อมูลของ ${txt(t.name, 40)} แล้ว` : `ปลดล็อกข้อมูลของ ${txt(t.name, 40)} แล้ว`);
    };
    window.mapddSetLockAll = function (on) {
        let n = 0; state.tokens.forEach(t => { if (isPlayerTok(t)) { t.lockEdit = !!on; n++; } });
        saveToLocalStorage(); renderInspector(); schedule();
        toast(on ? `ล็อกข้อมูลผู้เล่น ${n} ตัวแล้ว` : `ปลดล็อกข้อมูลผู้เล่น ${n} ตัวแล้ว`);
    };
    document.addEventListener('click', e => {
        const q = sel => e.target.closest && e.target.closest(sel);
        let b = q('[data-pubsheet]'); if (b) return window.mapddTogglePublicSheet(b.getAttribute('data-pubsheet'));
        b = q('[data-lockedit]'); if (b) return window.mapddToggleLockEdit(b.getAttribute('data-lockedit'));
        b = q('[data-lockall]'); if (b) return window.mapddSetLockAll(b.getAttribute('data-lockall') === '1');
    });

    // ---------- แผงห้อง ----------
    const DOT = { on: '#22c55e', connecting: '#f59e0b', off: '#ef4444' };
    // DM เปิดหน้านี้ผ่าน http://localhost:3000 (โดเมนคงที่ ข้อมูลในเบราว์เซอร์ไม่หายเวลารีสตาร์ต) แต่ลิงก์เชิญต้องเป็นโดเมนสาธารณะของ Cloudflare
    // ตัวเปิดโปรแกรมเขียนลิงก์ล่าสุดไว้ให้เซิร์ฟเวอร์ที่ /public-url (ตรวจรูปแบบอีกชั้นก่อนใช้)
    let publicBase = '';
    const loadPublicBase = () => fetch('/public-url', { cache: 'no-store' }).then(r => (r.ok ? r.text() : '')).then(t => {
        t = String(t || '').trim();
        const next = /^https:\/\/[a-z0-9-]{1,80}\.trycloudflare\.com$/.test(t) ? t : '';
        if (next !== publicBase) { publicBase = next; try { if (typeof paint === 'function') paint(); } catch (e) { } }
    }).catch(() => { });
    loadPublicBase(); setInterval(loadPublicBase, 30000);
    const link = () => (publicBase || location.origin) + '/player.html?room=' + (S.code || '');
    function paint() {
        const b = $('uiRoomBtn');
        if (b) b.innerHTML = `<span style="display:inline-block;width:8px;height:8px;border-radius:9999px;margin-right:6px;background:${room ? DOT[st] : '#64748b'}"></span>ห้อง${room ? ' ' + esc(room.code) : ''}${roster.some(p => p.status === 'pending') ? ' ❗' : ''}`;
        if (panel && panelOpen) { panel.classList.remove('hidden'); render(); }
    }
    function ensurePanel() {
        if (panel) return;
        panel = document.createElement('div');
        panel.id = 'uiRoomPanel';
        panel.className = 'hidden fixed z-50 w-80 max-w-[94vw] bg-vtt-panel border border-sky-500/50 rounded-2xl shadow-2xl p-3 space-y-2 overflow-y-auto';
        panel.style.cssText = 'top:64px;right:8px;max-height:calc(100vh - 80px)';
        document.body.appendChild(panel);
        panel.addEventListener('click', onClick); panel.addEventListener('change', onChange);
    }
    const inp = 'w-full bg-vtt-bg border border-vtt-border rounded-lg px-2 py-1.5 text-xs text-white focus:outline-none focus:border-sky-400';
    const btn = (act, label, cls, extra) => `<button data-act="${act}" ${extra || ''} class="px-2.5 py-1.5 rounded-lg text-[11px] font-bold ${cls || 'bg-vtt-card border border-vtt-border text-slate-200 hover:bg-slate-800'}">${label}</button>`;
    function render() {
        if (!panel) return;
        const msg = st === 'on' ? (room ? '' : 'เชื่อมต่อเซิร์ฟเวอร์แล้ว') : st === 'connecting' ? 'กำลังเชื่อมต่อ...' : 'ยังไม่ได้เชื่อมต่อ';
        let h = `<div class="flex items-center justify-between"><h3 class="text-sm font-bold text-sky-300">🌐 ห้องออนไลน์</h3><button data-act="close" class="text-slate-400 hover:text-white px-1">✕</button></div>`;
        if (msg || hint) h += `<p class="text-[11px] ${hint ? 'text-rose-300' : 'text-slate-400'}">${esc(hint || msg)}</p>`;
        if (!room) {
            if (S.active && S.code) h += `<div class="text-[11px] text-slate-300">กำลังต่อห้อง <b>${esc(S.code)}</b> ...</div>${btn('forget', 'ลืมห้องนี้')}`;
            else {
                let nm = ''; try { nm = localStorage.getItem('mapdd_name') || ''; } catch (e) { }
                h += `<div class="space-y-1.5">
                    <input id="nrName" class="${inp}" maxlength="40" placeholder="ชื่อห้อง" value="${esc(nm ? 'ห้องของ ' + nm : 'ห้องผจญภัย')}">
                    <div class="grid grid-cols-2 gap-1.5">
                        <select id="nrMax" class="${inp}">${[2, 3, 4, 5, 6, 8, 10, 12].map(n => `<option value="${n}" ${n === 6 ? 'selected' : ''}>ผู้เล่นสูงสุด ${n}</option>`).join('')}</select>
                        <select id="nrPol" class="${inp}"><option value="approve">DM อนุมัติทีละคน</option><option value="open">เข้าได้เลย</option></select>
                    </div>
                    <input id="nrPw" class="${inp}" maxlength="64" placeholder="รหัสผ่านห้อง (ไม่บังคับ)">
                    ${btn('create', 'สร้างห้อง', 'bg-sky-500 hover:bg-sky-400 text-slate-950 w-full')}</div>`;
            }
        } else {
            h += `<div class="bg-vtt-card border border-vtt-border rounded-xl p-2 text-center">
                <div class="text-[10px] text-slate-400">รหัสห้อง</div><div class="text-2xl font-bold tracking-[.25em] text-amber-400">${esc(room.code)}</div>
                <div class="text-[10px] text-slate-500 break-all">${esc(link())}</div>
                <div class="flex gap-1.5 justify-center mt-1.5">${btn('copycode', 'คัดลอกรหัส')}${btn('copylink', 'คัดลอกลิงก์ผู้เล่น')}</div></div>`;
            h += `<div class="grid grid-cols-2 gap-1.5 text-[11px] text-slate-300">
                <select data-set="policy" class="${inp}"><option value="approve" ${room.policy === 'approve' ? 'selected' : ''}>DM อนุมัติทีละคน</option><option value="open" ${room.policy === 'open' ? 'selected' : ''}>เข้าได้เลย</option></select>
                <select data-set="max" class="${inp}">${[2, 3, 4, 5, 6, 8, 10, 12].map(n => `<option value="${n}" ${n === room.max ? 'selected' : ''}>สูงสุด ${n} คน</option>`).join('')}</select></div>
                <label class="flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer"><input data-set="locked" type="checkbox" ${room.locked ? 'checked' : ''} class="accent-amber-500"> 🔒 ล็อกการเคลื่อนที่ของผู้เล่น</label>`;
            const pend = roster.filter(p => p.status === 'pending'), appr = roster.filter(p => p.status === 'approved');
            if (pend.length) h += `<div class="space-y-1"><div class="text-[11px] font-bold text-amber-300">รออนุมัติ (${pend.length})</div>` + pend.map(p => `<div class="flex items-center justify-between gap-1 bg-vtt-card border border-amber-500/40 rounded-lg px-2 py-1.5"><span class="text-xs text-white truncate">${esc(p.name)}</span><span class="flex gap-1">${btn('approve', 'อนุญาต', 'bg-emerald-700 hover:bg-emerald-600 text-white', `data-pid="${esc(p.pid)}"`)}${btn('deny', 'ปฏิเสธ', 'bg-rose-950 border border-rose-800 text-rose-300', `data-pid="${esc(p.pid)}"`)}</span></div>`).join('') + '</div>';
            h += `<div class="space-y-1"><div class="text-[11px] font-bold text-slate-300">ผู้เล่นในห้อง (${appr.length}/${room.max})</div>`;
            const toks = state.tokens.filter(t => isPlayerTok(t));
            h += appr.map(p => {
                const mine = Object.keys(S.owners).find(id => S.owners[id] === p.pid) || '';
                const opts = `<option value="">— ยังไม่มีตัวละคร —</option>` + toks.map(t => { const o = S.owners[t.id]; return `<option value="${esc(t.id)}" ${mine === t.id ? 'selected' : ''} ${o && o !== p.pid ? 'disabled' : ''}>${esc(t.name)}${o && o !== p.pid ? ' (มีเจ้าของ)' : ''}</option>`; }).join('');
                return `<div class="bg-vtt-card border border-vtt-border rounded-lg px-2 py-1.5 space-y-1">
                    <div class="flex items-center justify-between"><span class="text-xs text-white truncate"><span style="color:${p.online ? '#22c55e' : '#64748b'}">●</span> ${esc(p.name)}${p.role === 'spectator' ? ' <span class="text-[10px] text-slate-400">(ผู้ชม)</span>' : ''}</span>${btn('kick', 'เตะ', 'bg-rose-950 border border-rose-800 text-rose-300', `data-pid="${esc(p.pid)}"`)}</div>
                    <select data-own="${esc(p.pid)}" class="${inp}">${opts}</select></div>`;
            }).join('') || '<p class="text-[10px] text-slate-600">ยังไม่มีผู้เล่น ส่งรหัสห้องให้เพื่อน</p>';
            h += `</div><p class="text-[10px] text-slate-500">ผู้เล่นไม่เห็นตัวที่ซ่อน/ซุ่ม กำแพง จุดเกิด และค่าสถานะของศัตรู/NPC (ยกเว้นตัวที่กดเปิดเผย) · เครื่องนี้ต้องเปิดค้างไว้ระหว่างเล่น</p>`;
            h += btn('closeroom', 'ปิดห้อง', 'bg-rose-950 hover:bg-rose-900 border border-rose-800 text-rose-300 w-full');
        }
        panel.innerHTML = h;
    }
    function copy(text, ok) {
        const done = () => toast(ok);
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, () => toast('คัดลอกไม่ได้ ลองเลือกข้อความเอง'));
        else toast('คัดลอกไม่ได้ ลองเลือกข้อความเอง');
    }
    function onClick(e) {
        const b = e.target.closest('[data-act]'); if (!b) return;
        const a = b.dataset.act, pid = b.dataset.pid;
        if (a === 'close') { panelOpen = false; panel.classList.add('hidden'); }
        else if (a === 'create') createRoom({ name: ($('nrName') || {}).value, max: ($('nrMax') || {}).value, policy: ($('nrPol') || {}).value, password: ($('nrPw') || {}).value });
        else if (a === 'forget') forget();
        else if (a === 'copycode') copy(S.code, 'คัดลอกรหัสห้องแล้ว');
        else if (a === 'copylink') copy(link(), 'คัดลอกลิงก์ผู้เล่นแล้ว');
        else if (a === 'approve') send({ t: 'approve', pid, ok: true });
        else if (a === 'deny') send({ t: 'approve', pid, ok: false });
        else if (a === 'kick') { if (confirm('เชิญผู้เล่นคนนี้ออกจากห้อง?')) send({ t: 'kick', pid }); }
        else if (a === 'closeroom') { if (confirm('ปิดห้องนี้? ผู้เล่นทุกคนจะถูกตัดออก')) send({ t: 'close' }); }
    }
    function onChange(e) {
        const s = e.target.closest('[data-set]'), o = e.target.closest('[data-own]');
        if (s) { const k = s.dataset.set; send({ t: 'settings', [k]: k === 'locked' ? s.checked : s.value }); }
        else if (o) setOwner(o.dataset.own, o.value || null);
    }
    function togglePanel() { ensurePanel(); panelOpen = !panelOpen; panel.classList.toggle('hidden', !panelOpen); if (panelOpen) { render(); if (S.active && st === 'off') connect(); } }

    // ---------- เริ่มต้น ----------
    const origSave = window.saveToLocalStorage;
    window.saveToLocalStorage = function () { const r = origSave.apply(this, arguments); schedule(); return r; };
    window.mapddNet = {
        create: createRoom, approve: (pid, ok) => send({ t: 'approve', pid, ok: ok !== false }), kick: pid => send({ t: 'kick', pid }),
        setOwner, settings: o => send(Object.assign({ t: 'settings' }, o)), closeRoom: () => send({ t: 'close' }), forget, connect,
        status: () => ({ st, room, roster, code: S.code, owners: Object.assign({}, S.owners) }),
        _onMsg: onMsg, _applyMove: applyMove, _pubToken: pubToken, _syncNow: syncNow, _fullSync: fullSync
    };
    setTimeout(() => {
        const b = $('uiRoomBtn'); if (b) b.onclick = togglePanel;
        paint();
        let req = null;
        try { if (new URLSearchParams(location.search).get('host') === '1') { req = JSON.parse(sessionStorage.getItem('mapdd_host_req')); sessionStorage.removeItem('mapdd_host_req'); } } catch (e) { }
        if (req) { ensurePanel(); panelOpen = true; panel.classList.remove('hidden'); render(); createRoom(req); }
        else if (S.active && S.code) connect();
    }, 200);
})();
