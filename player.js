/* player.js — หน้าผู้เล่น: เข้าห้องด้วยรหัส → รอ DM อนุมัติ → เลือกตัวละคร → โต๊ะ (ดูแมพ ย้ายได้เฉพาะหมุดของตัวเอง)
   หน้านี้ไม่มีข้อมูลลับของ DM เลย (DM กรองก่อนส่ง) และไม่แก้ข้อมูลเกมเอง: ส่งแค่ "คำขอย้าย" ให้ DM ตรวจและย้ายให้ */
(function () {
    'use strict';
    const COND = { poisoned: '🤢', charmed: '💘', nauseated: '🤮', stunned: '💫', burning: '🔥', prone: '🛌', blinded: '🙈', unconscious: '💀' };
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const $ = id => document.getElementById(id);

    // ---------- ฟังก์ชันล้วน (ทดสอบได้) ----------
    function snapTo(x, y, size, grid) {   // เหมือน snapPositionToGrid ของแอป DM
        const gs = grid.size || 64, half = (size || 1) * gs / 2, ox = grid.offsetX || 0, oy = grid.offsetY || 0;
        return { x: Math.round((x - ox - half) / gs) * gs + ox + half, y: Math.round((y - oy - half) / gs) * gs + oy + half };
    }
    function hitToken(t, wx, wy, gs) { return Math.hypot(wx - t.x, wy - t.y) <= Math.max(28, (t.size || 1) * gs * 0.55); }
    const isImg = v => typeof v === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(v.slice(0, 64));   // รับเฉพาะรูป data:image (ไม่รับ URL/สคริปต์)
const cleanCode = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    window.mapddPlayerPure = { snapTo, hitToken, cleanCode, isImg };
    if (typeof document === 'undefined' || !document.getElementById) return;

    // ---------- สถานะ ----------
    const q = new URLSearchParams(location.search);
    let code = cleanCode(q.get('room'));
    let name = '', pw = '';
    try { name = localStorage.getItem('mapdd_name') || ''; pw = sessionStorage.getItem('mapdd_join_pw') || ''; } catch (e) { }
    const seatKey = c => 'mapdd_seat_' + c;
    const loadSeat = c => { try { return JSON.parse(localStorage.getItem(seatKey(c))) || null; } catch (e) { return null; } };
    const saveSeat = o => { try { localStorage.setItem(seatKey(code), JSON.stringify(o)); } catch (e) { } };
    let me = { pid: null, secret: null, status: null, role: 'player', tokenId: null };
    let room = null, dmOnline = true, fatal = null, halt = false, errMsg = '', ws = null, conn = 'off', retry = 0, rtimer = 0, everOpen = false, screen = '';
    let game = { tokens: [], grid: { size: 64, offsetX: 0, offsetY: 0, visible: true, color: '#ffffff', opacity: .35 }, w: 1600, h: 1100, mapKey: null, blank: false, fog: {} };
    const maps = Object.create(null), avImgs = Object.create(null); let mapImg = null, curMapKey = undefined, fitted = false;
    const cam = { x: 0, y: 0, z: 1 };
    let userView = false, dragging = null, ghost = null, ghostTimer = 0, panning = null, dirty = true, loopOn = false, toastTimer = 0;
    const ptrs = new Map(); let pinch = null;

    const toast = m => { const t = $('toast'); if (!t) return; t.textContent = m; t.style.opacity = 1; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.style.opacity = 0, 2600); };
    const wsUrl = () => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';

    // ---------- เชื่อมต่อ ----------
    function send(o) { if (ws && ws.readyState === 1) { ws.send(JSON.stringify(o)); return true; } return false; }
    function connect() {
        if (fatal || (ws && (ws.readyState === 0 || ws.readyState === 1))) return;
        clearTimeout(rtimer); conn = 'connecting'; paintTop();
        let sock;
        try { sock = new WebSocket(wsUrl()); } catch (e) { conn = 'off'; fail('ต่อเซิร์ฟเวอร์ไม่ได้'); return; }
        ws = sock;
        sock.onopen = () => {
            everOpen = true; retry = 0; conn = 'on';
            const seat = loadSeat(code) || {};
            send({ t: 'join', code, name, password: pw, pid: seat.pid, secret: seat.secret });
            paintTop();
        };
        sock.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } try { onMsg(m); } catch (e) { console.error(e); } };
        sock.onclose = () => {
            if (ws === sock) ws = null; conn = 'off';
            if (fatal || halt) return paintTop();
            if (!everOpen) return fail('ต่อเซิร์ฟเวอร์ไม่ได้ — ต้องเปิดหน้านี้จากที่อยู่ของเซิร์ฟเวอร์ห้อง');
            retry++; rtimer = setTimeout(connect, Math.min(8000, 700 * Math.pow(2, Math.min(retry, 4)))); paintTop();
        };
        sock.onerror = () => { };
    }
    function fail(msg) { fatal = msg; show('msg'); }
    const FATAL = { no_room: 'ไม่พบห้องรหัสนี้ (ห้องอาจถูกปิดแล้ว)', bad_password: 'รหัสผ่านห้องไม่ถูกต้อง', kicked: 'คุณถูกเชิญออกจากห้องนี้', denied: 'DM ไม่อนุญาตให้เข้าห้อง', room_full: 'ห้องเต็มแล้ว', replaced: 'คุณเปิดห้องนี้จากที่อื่นแล้ว หน้านี้จึงถูกตัดออก' };

    function onMsg(m) {
        switch (m.t) {
            case 'joined':
                me.pid = m.pid; me.secret = m.secret; me.status = m.status; me.role = m.role || 'player'; room = m.room; dmOnline = room.dmOnline;
                saveSeat({ pid: me.pid, secret: me.secret, name }); try { sessionStorage.removeItem('mapdd_join_pw'); } catch (e) { } remember(); route(); break;
            case 'approved': me.status = 'approved'; route(); break;
            case 'denied': fail(FATAL.denied); break;
            case 'kicked': fail(FATAL.kicked); break;
            case 'closed': fail('DM ปิดห้องแล้ว'); break;
            case 'room': room = m.room; dmOnline = room.dmOnline; paintTop(); break;
            case 'dm': dmOnline = !!m.online; paintTop(); break;
            case 'map': if (isImg(m.data)) { maps[String(m.key)] = m.data; syncMap(); } break;
            case 'av': { if (!isImg(m.data)) break; const im = new Image(); im.onload = () => { dirty = true; if (screen === 'pick') drawPick(); }; im.src = m.data; avImgs[String(m.id)] = im; break; }
            case 'fog': game.fog = m.cells || {}; dirty = true; break;
            case 'state':
                game.tokens = m.tokens || []; { const g = m.grid || {}; for (const k of ['size', 'offsetX', 'offsetY', 'visible', 'color', 'opacity']) if (k in g) game.grid[k] = g[k]; } game.w = m.w || game.w; game.h = m.h || game.h;
                game.mapKey = m.mapKey || null; game.blank = !!m.blank; syncMap();
                if (ghost) { ghost = null; clearTimeout(ghostTimer); }
                if (!fitted && screen === 'table') fit();
                dirty = true; if (screen === 'pick') drawPick(); else paintTop(); break;
            case 'assigned': me.tokenId = m.tokenId; if (m.tokenId) me.role = 'player'; route(); break;
            case 'claimfail': toast(m.text || 'เลือกตัวละครนี้ไม่ได้'); break;
            case 'notice': toast(m.text || ''); break;
            case 'error':
                if (m.code === 'bad_password' || m.code === 'no_room') { halt = true; errMsg = FATAL[m.code]; try { sessionStorage.removeItem('mapdd_join_pw'); if (ws) ws.close(); } catch (e) { } me.pid = null; pw = ''; show('join'); }
                else if (FATAL[m.code]) { fatal = FATAL[m.code]; show('msg'); }
                else if (m.code === 'locked') toast('🔒 DM ล็อกการเคลื่อนที่อยู่');
                else if (m.code === 'dm_offline') toast('DM ไม่อยู่ในห้อง');
                else toast(m.msg || 'เกิดข้อผิดพลาด');
                break;
        }
    }
    function remember() {
        try {
            const a = (JSON.parse(localStorage.getItem('mapdd_recent')) || []).filter(x => x.code !== code);
            a.unshift({ code, name: room && room.name, role: 'player', t: Date.now() }); localStorage.setItem('mapdd_recent', JSON.stringify(a.slice(0, 8)));
        } catch (e) { }
    }
    function syncMap() {
        if (game.mapKey === curMapKey) return;
        if (!game.mapKey) { mapImg = null; curMapKey = null; dirty = true; return; }
        if (maps[game.mapKey]) {
            const im = new Image(), key = game.mapKey; curMapKey = key;
            im.onload = () => { if (curMapKey === key) { mapImg = im; dirty = true; } }; im.src = maps[key];
        }
    }

    // ---------- หน้าจอ ----------
    function route() {
        if (fatal) return show('msg');
        if (!me.pid) return show('join');
        if (me.status === 'pending') return show('wait');
        if (me.status === 'approved') return show(me.role === 'spectator' || me.tokenId ? 'table' : 'pick');
        show('join');
    }
    function show(s) {
        screen = s;
        const app = $('app');
        if (s !== 'table') { const t = $('table'); if (t) t.style.display = 'none'; }
        if (s === 'join') app.innerHTML = joinHtml();
        else if (s === 'wait') app.innerHTML = `<div class="center"><div class="box" style="text-align:center"><h1>รอ DM อนุมัติ</h1><p class="sub">ห้อง ${esc(room ? room.name : code)} · รหัส ${esc(code)}</p><div class="spin"></div><p class="sub" id="waitMsg"></p><button class="btn" id="leave">ออก</button></div></div>`;
        else if (s === 'pick') { app.innerHTML = `<div class="center"><div class="box"><h1>เลือกตัวละครของคุณ</h1><p class="sub">ห้อง ${esc(room ? room.name : code)}</p><div class="cards" id="cards"></div><button class="btn" id="spec">ดูเฉย ๆ (ไม่มีตัวละคร)</button></div></div>`; drawPick(); }
        else if (s === 'msg') app.innerHTML = `<div class="center"><div class="box" style="text-align:center"><h1>${esc(fatal || '')}</h1><p class="sub">กลับไปหน้าล็อบบี้เพื่อเข้าห้องใหม่</p><a class="btn primary" href="lobby.html" style="text-decoration:none">ไปหน้าล็อบบี้</a></div></div>`;
        else if (s === 'table') { app.innerHTML = ''; buildTable(); }
        bind(); paintTop();
    }
    const joinHtml = () => `<div class="center"><div class="box"><h1>เข้าห้อง</h1><p class="sub">ใส่รหัสห้องที่ DM ส่งให้</p>
        <label>รหัสห้อง</label><input id="jCode" maxlength="6" autocapitalize="characters" autocomplete="off" value="${esc(code)}" style="letter-spacing:.3em;text-transform:uppercase;font-weight:700">
        <label>ชื่อของคุณ</label><input id="jName" maxlength="24" value="${esc(name)}">
        <label>รหัสผ่านห้อง (ถ้ามี)</label><input id="jPw" maxlength="64" type="password" value="${esc(pw)}">
        <div class="err" id="jErr">${esc(errMsg)}</div><button class="btn primary" id="jGo">เข้าห้อง</button>
        <a class="btn" href="lobby.html" style="text-decoration:none;text-align:center">กลับหน้าล็อบบี้</a></div></div>`;
    function drawPick() {
        const box = $('cards'); if (!box) return;
        const list = game.tokens.filter(t => t.faction === 'player');
        box.innerHTML = list.length ? '' : '<p class="sub">ยังไม่มีตัวละครบนกระดาน ให้ DM วางหมุดของคุณก่อน</p>';
        list.forEach(t => {
            const taken = t.owner && t.owner !== name, b = document.createElement('button');
            b.className = 'tc'; b.disabled = !!taken; b.dataset.id = t.id;
            const av = document.createElement('div'); av.className = 'av'; av.style.borderColor = t.color || '#10b981';
            if (t.av && avImgs[t.id] && avImgs[t.id].complete) { const im = document.createElement('img'); im.src = avImgs[t.id].src; av.appendChild(im); } else av.textContent = t.emoji || (t.name || '?').slice(0, 1);
            const tx = document.createElement('div'); const bb = document.createElement('b'); bb.textContent = t.name || '?'; const sp = document.createElement('span');
            sp.textContent = taken ? 'เลือกแล้วโดย ' + t.owner : [t.cls, t.lv ? 'Lv.' + t.lv : ''].filter(Boolean).join(' · ') || 'ว่าง';
            tx.appendChild(bb); tx.appendChild(sp); b.appendChild(av); b.appendChild(tx); box.appendChild(b);
        });
    }
    function bind() {
        const g = $('jGo'); if (g) g.onclick = () => {
            code = cleanCode($('jCode').value); name = ($('jName').value || '').trim().slice(0, 24); pw = $('jPw').value || '';
            if (code.length !== 6) { $('jErr').textContent = 'รหัสห้องต้องมี 6 ตัวอักษร'; return; }
            if (!name) { $('jErr').textContent = 'ใส่ชื่อของคุณก่อน'; return; }
            try { localStorage.setItem('mapdd_name', name); sessionStorage.setItem('mapdd_join_pw', pw); } catch (e) { }
            errMsg = ''; fatal = null; halt = false; $('jErr').textContent = 'กำลังเข้าห้อง...'; connect();
        };
        const lv = $('leave'); if (lv) lv.onclick = () => { try { localStorage.removeItem(seatKey(code)); } catch (e) { } location.href = 'lobby.html'; };
        const cards = $('cards'); if (cards) cards.onclick = e => { const b = e.target.closest('.tc'); if (b && !b.disabled) send({ t: 'claim', tokenId: b.dataset.id }); };
        const sp = $('spec'); if (sp) sp.onclick = () => { me.role = 'spectator'; me.tokenId = null; send({ t: 'spectate' }); route(); };
    }

    // ---------- โต๊ะ ----------
    function buildTable() {
        let t = $('table');
        if (!t) {
            t = document.createElement('div'); t.id = 'table';
            t.innerHTML = `<div class="top" id="top"></div><div id="stage"><canvas id="cv"></canvas><div class="banner" id="banner"></div>
                <div class="zoom"><button id="zin">+</button><button id="zout">−</button><button id="zfit" style="font-size:13px">พอดี</button></div></div>`;
            document.body.insertBefore(t, $('toast')); wireStage();
        }
        t.style.display = 'flex'; resize();
        if (!fitted) fit();
        dirty = true; if (!loopOn) { loopOn = true; requestAnimationFrame(loop); }
    }
    function paintTop() {
        const top = $('top'); const b = $('banner');
        const mine = game.tokens.find(t => t.id === me.tokenId);
        const col = conn === 'on' ? '#22c55e' : conn === 'connecting' ? '#f59e0b' : '#ef4444';
        if (top && screen === 'table') {
            top.innerHTML = `<span class="grow"><span class="dot" style="background:${col}"></span><b>${esc(room ? room.name : code)}</b> · ${esc(name)}</span>
                <span class="chip ${dmOnline ? '' : 'bad'}">DM ${dmOnline ? 'ออนไลน์' : 'ออฟไลน์'}</span>
                ${room && room.locked ? '<span class="chip warn">🔒 ล็อกการเคลื่อนที่</span>' : ''}
                <span class="chip">${me.role === 'spectator' ? 'ผู้ชม' : esc(mine ? mine.name : 'ยังไม่มีตัวละคร')}</span>
                <button class="btn small" id="chg">${me.role === 'spectator' ? 'เลือกตัวละคร' : 'เปลี่ยนตัวละคร'}</button>`;
            const c = $('chg'); if (c) c.onclick = () => { if (me.role !== 'spectator') send({ t: 'release' }); me.tokenId = null; me.role = 'player'; route(); };
        }
        const wm = $('waitMsg'); if (wm && screen === 'wait') wm.textContent = conn !== 'on' ? 'กำลังเชื่อมต่อ...' : dmOnline ? 'ส่งคำขอแล้ว รอ DM กดอนุญาต' : 'DM ยังไม่อยู่ในห้อง รอ DM กลับมา';
        if (b) {
            const m = conn !== 'on' ? 'ขาดการเชื่อมต่อ กำลังต่อใหม่...' : !dmOnline ? 'DM ไม่อยู่ในห้อง — รอ DM กลับมา (ภาพที่เห็นอาจไม่ใช่ล่าสุด)' : '';
            b.style.display = m ? 'block' : 'none'; b.textContent = m;
        }
    }
    function resize() {
        const cv = $('cv'), st = $('stage'); if (!cv || !st) return;
        const r = st.getBoundingClientRect(), d = window.devicePixelRatio || 1;
        cv.width = Math.max(1, Math.round(r.width * d)); cv.height = Math.max(1, Math.round(r.height * d)); dirty = true;
    }
    function fit() {
        const st = $('stage'); if (!st) return;
        const r = st.getBoundingClientRect(); if (r.width < 10) return;
        const z = Math.max(.2, Math.min((r.width - 20) / game.w, (r.height - 20) / game.h, 1.2));
        cam.z = z; cam.x = (r.width - game.w * z) / 2; cam.y = (r.height - game.h * z) / 2; fitted = true; dirty = true;
    }
    const toWorld = (sx, sy) => ({ x: (sx - cam.x) / cam.z, y: (sy - cam.y) / cam.z });
    function pos(e) { const r = $('stage').getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function zoomAt(f, sx, sy) { userView = true; const w = toWorld(sx, sy), nz = Math.max(.2, Math.min(3, cam.z * f)); cam.z = nz; cam.x = sx - w.x * nz; cam.y = sy - w.y * nz; dirty = true; }
    function wireStage() {
        const st = $('stage');
        $('zin').onclick = () => { const r = st.getBoundingClientRect(); zoomAt(1.25, r.width / 2, r.height / 2); };
        $('zout').onclick = () => { const r = st.getBoundingClientRect(); zoomAt(0.8, r.width / 2, r.height / 2); };
        $('zfit').onclick = () => { userView = false; fit(); };
        window.addEventListener('resize', () => { resize(); });
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => { resize(); if (!userView) fit(); }).observe(st);
        st.addEventListener('wheel', e => { e.preventDefault(); const p = pos(e); zoomAt(e.deltaY < 0 ? 1.1 : 0.9, p.x, p.y); }, { passive: false });
        st.addEventListener('pointerdown', e => {
            if (e.target.closest('.zoom')) return;
            st.setPointerCapture(e.pointerId); const p = pos(e); ptrs.set(e.pointerId, p);
            if (ptrs.size === 2) { dragging = null; panning = null; const a = [...ptrs.values()]; pinch = { d: Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y), z: cam.z }; return; }
            const w = toWorld(p.x, p.y), mine = game.tokens.find(t => t.id === me.tokenId);
            if (mine && me.role === 'player' && hitToken(mine, w.x, w.y, game.grid.size || 64)) {
                if (room && room.locked) { toast('🔒 DM ล็อกการเคลื่อนที่อยู่'); return; }
                if (!dmOnline) { toast('DM ไม่อยู่ในห้อง'); return; }
                dragging = { id: mine.id, ox: w.x - mine.x, oy: w.y - mine.y, x: mine.x, y: mine.y }; ghost = null; dirty = true; return;
            }
            panning = { x: p.x, y: p.y }; userView = true;
        });
        st.addEventListener('pointermove', e => {
            if (!ptrs.has(e.pointerId)) return;
            const p = pos(e); ptrs.set(e.pointerId, p);
            if (ptrs.size === 2 && pinch) { const a = [...ptrs.values()], d = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y); zoomAt((pinch.z * d / pinch.d) / cam.z, (a[0].x + a[1].x) / 2, (a[0].y + a[1].y) / 2); return; }
            if (dragging) { const w = toWorld(p.x, p.y); dragging.x = w.x - dragging.ox; dragging.y = w.y - dragging.oy; dirty = true; return; }
            if (panning) { cam.x += p.x - panning.x; cam.y += p.y - panning.y; panning = { x: p.x, y: p.y }; dirty = true; }
        });
        const up = e => {
            ptrs.delete(e.pointerId); if (ptrs.size < 2) pinch = null;
            if (dragging && ptrs.size === 0) {
                const mine = game.tokens.find(t => t.id === dragging.id);
                if (mine) {
                    const s = snapTo(dragging.x, dragging.y, mine.size, game.grid);
                    if (Math.abs(s.x - mine.x) > .5 || Math.abs(s.y - mine.y) > .5) {
                        if (send({ t: 'move', id: mine.id, x: s.x, y: s.y })) { ghost = { id: mine.id, x: s.x, y: s.y }; clearTimeout(ghostTimer); ghostTimer = setTimeout(() => { ghost = null; dirty = true; }, 2000); }
                        else toast('ขาดการเชื่อมต่อ');
                    }
                }
                dragging = null; dirty = true;
            }
            if (ptrs.size === 0) panning = null;
        };
        st.addEventListener('pointerup', up); st.addEventListener('pointercancel', up);
    }

    // ---------- วาด ----------
    function loop() { if (dirty && screen === 'table') { dirty = false; draw(); } requestAnimationFrame(loop); }
    function draw() {
        const cv = $('cv'); if (!cv) return;
        const g = cv.getContext('2d'), d = window.devicePixelRatio || 1;
        g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, cv.width / d, cv.height / d);
        g.save(); g.translate(cam.x, cam.y); g.scale(cam.z, cam.z);
        const gd = game.grid, gs = gd.size || 64;
        g.shadowColor = 'rgba(0,0,0,.65)'; g.shadowBlur = 30; g.fillStyle = '#151c28'; g.fillRect(0, 0, game.w, game.h); g.shadowBlur = 0;
        if (mapImg && mapImg.complete && mapImg.naturalWidth) g.drawImage(mapImg, 0, 0, game.w, game.h);
        else { g.fillStyle = '#111620'; g.fillRect(0, 0, game.w, game.h); g.strokeStyle = '#28334a'; g.lineWidth = 3; g.strokeRect(2, 2, game.w - 4, game.h - 4); }
        if (gd.visible) {
            g.save(); g.strokeStyle = gd.color || '#fff'; g.globalAlpha = gd.opacity == null ? .35 : gd.opacity; g.lineWidth = 1; g.beginPath();
            for (let x = (gd.offsetX || 0) % gs; x <= game.w; x += gs) { g.moveTo(x, 0); g.lineTo(x, game.h); }
            for (let y = (gd.offsetY || 0) % gs; y <= game.h; y += gs) { g.moveTo(0, y); g.lineTo(game.w, y); }
            g.stroke(); g.restore();
        }
        const order = game.tokens.slice().sort((a, b) => (a.id === me.tokenId) - (b.id === me.tokenId));
        order.forEach(t => {
            let x = t.x, y = t.y;
            if (ghost && ghost.id === t.id) { x = ghost.x; y = ghost.y; }
            if (dragging && dragging.id === t.id) { x = dragging.x; y = dragging.y; }
            drawToken(g, t, x, y, gs, t.id === me.tokenId);
        });
        const cells = game.fog || {};   // เงาวาดทับหมุด เหมือนฝั่ง DM
        for (const k in cells) {
            const i = k.indexOf(','), col = +k.slice(0, i), row = +k.slice(i + 1), x = col * gs + (gd.offsetX || 0), y = row * gs + (gd.offsetY || 0);
            if (cells[k] === 'dark') { g.fillStyle = '#05070c'; g.fillRect(x - .5, y - .5, gs + 1, gs + 1); }
            else if (cells[k] === 'shadow') { g.fillStyle = 'rgba(8,12,24,.48)'; g.fillRect(x, y, gs, gs); g.strokeStyle = 'rgba(148,163,184,.16)'; g.lineWidth = 1; g.strokeRect(x + .5, y + .5, gs - 1, gs - 1); }
        }
        if (dragging) {   // เงาจุดที่จะวาง (เกาะช่อง)
            const mine = game.tokens.find(t => t.id === dragging.id);
            if (mine) { const s = snapTo(dragging.x, dragging.y, mine.size, gd), r = (mine.size || 1) * gs * .43; g.beginPath(); g.arc(s.x, s.y, r, 0, 7); g.strokeStyle = 'rgba(245,158,11,.9)'; g.lineWidth = 3; g.setLineDash([8, 6]); g.stroke(); g.setLineDash([]); }
        }
        g.restore();
    }
    function drawToken(g, t, x, y, gs, isMine) {
        const r = (t.size || 1) * gs * .43;
        g.save();
        if (isMine) { g.beginPath(); g.arc(x, y, r + 6, 0, 7); g.strokeStyle = '#f59e0b'; g.lineWidth = 3; g.setLineDash([6, 4]); g.stroke(); g.setLineDash([]); }
        g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = '#1e293b'; g.fill();
        const im = t.av && avImgs[t.id];
        if (im && im.complete && im.naturalWidth) { g.save(); g.beginPath(); g.arc(x, y, r - 2, 0, 7); g.clip(); g.drawImage(im, x - r, y - r, r * 2, r * 2); g.restore(); }
        else { g.fillStyle = '#f8fafc'; g.font = `bold ${Math.max(14, r * .72)}px Prompt, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t.emoji || (t.name || '?').slice(0, 2).toUpperCase(), x, y + 1); }
        g.beginPath(); g.arc(x, y, r, 0, 7); g.strokeStyle = t.color || '#10b981'; g.lineWidth = Math.max(3, r * .11); g.stroke();
        (t.cond || []).slice(0, 4).forEach((c, i) => { if (!COND[c]) return; const a = -Math.PI / 4 + i * .55; g.font = `${Math.max(12, r * .42)}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(COND[c], x + Math.cos(a) * (r + 6), y + Math.sin(a) * (r + 6)); });
        let cy = y + r + 5;
        if (t.faction === 'player' && t.maxHp > 0) {   // แถบเลือด/มานาเฉพาะฝ่ายผู้เล่น (ศัตรู/NPC ไม่ส่งค่ามา)
            const bw = Math.max(46, r * 2.1), bx = x - bw / 2, p = Math.max(0, Math.min(1, (t.hp || 0) / Math.max(1, t.maxHp)));
            g.fillStyle = 'rgba(15,23,42,.9)'; g.fillRect(bx - 1, cy - 1, bw + 2, 8); g.fillStyle = p > .5 ? '#10b981' : p > .25 ? '#f59e0b' : '#ef4444'; g.fillRect(bx, cy, bw * p, 6); cy += 8;
            if (t.maxMp > 0) { const m = Math.max(0, Math.min(1, (t.mp || 0) / t.maxMp)); g.fillStyle = 'rgba(15,23,42,.9)'; g.fillRect(bx - 1, cy - 1, bw + 2, 6); g.fillStyle = '#38bdf8'; g.fillRect(bx, cy, bw * m, 4); cy += 7; }
        }
        const nm = t.name || '?'; g.font = '600 11px Prompt, sans-serif'; const tw = g.measureText(nm).width + 10;
        g.fillStyle = 'rgba(11,14,20,.85)'; g.beginPath(); if (g.roundRect) g.roundRect(x - tw / 2, cy + 1, tw, 16, 5); else g.rect(x - tw / 2, cy + 1, tw, 16); g.fill();
        g.fillStyle = '#f8fafc'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(nm, x, cy + 9);
        g.restore();
    }

    window.mapddPlayerPure.debug = () => ({ screen, me, game, ghost, dragging, fatal, conn, room, dmOnline, cam });
    // ---------- เริ่ม ----------
    window.addEventListener('beforeunload', () => { try { if (ws) ws.close(); } catch (e) { } });
    if (code && name) { show('wait'); const w = $('waitMsg'); if (w) w.textContent = 'กำลังเข้าห้อง...'; connect(); }
    else show('join');
})();
