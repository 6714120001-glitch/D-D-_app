/* player.js — ฝั่งผู้เล่นของระบบห้องออนไลน์ (D&D Battle Map)
   - เครื่องมือ: เลือก/ย้ายหมุด, เลื่อนฉาก, วัดระยะทาง, พื้นที่สกิล (AoE)
   - นำเข้าไฟล์ตัวละคร (.JSON) จากแอปคู่หูลงกระดานเป็นหมุดของตัวเอง พร้อมอัปโหลดรูปหมุดเองได้
   - ประวัติการทอยเต๋า + ลูกเต๋า 3D ลอยทับจอ (dice-roller.js)
   - ดูข้อมูลหมุด: ตัวเอง (ดู+แก้ไข/ทอย/ใช้สกิลได้ครบ), ผู้เล่นอื่น (ดูสเตตัสได้), ศัตรู/NPC (ดูได้เมื่อ DM กดอนุญาต) */
(function () {
    'use strict';
    const $ = id => document.getElementById(id);
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const code = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (!code) { location.replace('lobby.html'); return; }
    const SKEY = 'mapdd_pl_' + code;
    let sess = {}; try { sess = JSON.parse(localStorage.getItem(SKEY)) || {}; } catch (e) { }
    const saveSess = () => { try { localStorage.setItem(SKEY, JSON.stringify(sess)); } catch (e) { } };

    // ---------- สถานะหลัก ----------
    let ws = null, room = null, players = [], owners = {}, myId = null;
    let tokens = [], aoeList = [], grid = { size: 64, offsetX: 0, offsetY: 0, visible: true, color: '#ffffff', opacity: 0.35 };
    let mapW = 1600, mapH = 1100, blank = false, mapImg = null, mapKey = null, fog = {}, avMap = new Map();
    let cam = { x: 0, y: 0, z: 1 }, fitted = false, ghost = null, bannerTxt = '', retry = 0, rtimer = 0, pickOpen = false;
    let tool = 'select', selectedId = null, selectedAoeId = null;
    let aoeDraft = { shape: 'circle', color: '#ef4444', radiusFeet: 20, label: '' };
    let ruler = null, rolls = [], rollOpen = false, sheetOpen = false;

    const KEYS = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
    const LISTS = ['eq', 'ab', 'mg', 'bag', 'buff'];
    const LABEL = { eq: '🗡️ อุปกรณ์ / อาวุธ', ab: '✨ ความสามารถ', mg: '🔮 เวทมนตร์', bag: '🎒 กระเป๋า', buff: '🌀 บัฟ / ดีบัฟ' };
    const SIDES = [4, 6, 8, 10, 12, 20];
    const RL = () => window.mapddRules;   // สูตรทั้งหมดมาจาก rules.js (กฎที่ DM เลือกส่งมาให้ทั้งห้อง)
    const sg = n => (n >= 0 ? '+' : '') + n;
    // บังคับค่าที่จะใส่ใน HTML ให้เป็น "ตัวเลข" เสมอ (กัน XSS จากข้อมูลตัวละครที่ผู้เล่นคนอื่นนำเข้า)
    const n0 = v => { v = Number(v); return Number.isFinite(v) ? v : 0; };

    function toast(msg) {
        const el = $('toast'); el.textContent = msg; el.classList.add('on');
        clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.remove('on'), 2800);
    }

    function resizeAvatar(file, cb) {
        if (!file || !file.type.startsWith('image/')) return toast('กรุณาเลือกไฟล์รูปภาพ');
        const r = new FileReader();
        r.onload = ev => {
            const im = new Image();
            im.onload = () => {
                const c = document.createElement('canvas');
                c.width = c.height = 160;
                const g = c.getContext('2d'), s = Math.min(im.width, im.height);
                g.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, 160, 160);
                cb(c.toDataURL('image/webp', 0.82));
            };
            im.onerror = () => toast('อ่านไฟล์รูปภาพไม่สำเร็จ');
            im.src = ev.target.result;
        };
        r.readAsDataURL(file);
    }

    const cv = $('cv'), ctx = cv.getContext('2d'), stage = $('stage');
    function resize() {
        const r = stage.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
        cv.width = Math.max(1, Math.round(r.width * dpr)); cv.height = Math.max(1, Math.round(r.height * dpr));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    window.addEventListener('resize', resize);
    const toWorld = (sx, sy) => ({ x: (sx - cam.x) / cam.z, y: (sy - cam.y) / cam.z });
    function fit() {
        const r = stage.getBoundingClientRect();
        cam.z = Math.max(0.1, Math.min((r.width - 32) / mapW, (r.height - 32) / mapH, 2));
        cam.x = (r.width - mapW * cam.z) / 2; cam.y = (r.height - mapH * cam.z) / 2;
        $('zLbl').textContent = Math.round(cam.z * 100) + '%'; fitted = true;
    }
    function zoomBy(d, cx, cy) {
        const r = stage.getBoundingClientRect(); cx = cx ?? r.width / 2; cy = cy ?? r.height / 2;
        const nz = Math.max(0.1, Math.min(4, cam.z + d)), k = nz / cam.z;
        cam.x = cx - (cx - cam.x) * k; cam.y = cy - (cy - cam.y) * k; cam.z = nz;
        $('zLbl').textContent = Math.round(cam.z * 100) + '%';
    }
    $('zIn').onclick = () => zoomBy(0.2); $('zOut').onclick = () => zoomBy(-0.2); $('zFit').onclick = fit;

    // ---------- สลับเครื่องมือ ----------
    function setTool(t) {
        tool = t;
        document.querySelectorAll('#toolGroup .tbtn').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
        $('aoeBar').classList.toggle('hidden', t !== 'aoe' && !selectedAoeId);
        if (t !== 'ruler') { ruler = null; $('rulerBadge').classList.add('hidden'); }
        cv.style.cursor = t === 'pan' ? 'grab' : (t === 'aoe' ? 'crosshair' : 'default');
    }
    document.querySelectorAll('#toolGroup .tbtn').forEach(b => b.onclick = () => setTool(b.dataset.tool));

    // แถบควบคุมพื้นที่สกิล (AoE)
    $('aoeCircleBtn').onclick = () => { aoeDraft.shape = 'circle'; $('aoeCircleBtn').classList.add('on'); $('aoeSquareBtn').classList.remove('on'); };
    $('aoeSquareBtn').onclick = () => { aoeDraft.shape = 'square'; $('aoeSquareBtn').classList.add('on'); $('aoeCircleBtn').classList.remove('on'); };
    document.querySelectorAll('#aoeColors .cdot').forEach(el => el.onclick = () => {
        aoeDraft.color = el.dataset.c;
        document.querySelectorAll('#aoeColors .cdot').forEach(x => x.classList.toggle('on', x === el));
    });
    $('aoeFeet').oninput = e => { aoeDraft.radiusFeet = Math.min(500, Math.max(5, Math.round(Number(e.target.value) || 20))); };
    $('aoeLabel').oninput = e => { aoeDraft.label = e.target.value; };
    $('aoeDelSelBtn').onclick = () => {
        if (!selectedAoeId) return;
        send({ t: 'aoe', op: 'del', id: selectedAoeId });
        selectedAoeId = null; $('aoeDelSelBtn').classList.add('hidden');
        if (tool !== 'aoe') $('aoeBar').classList.add('hidden');
    };

    // ---------- นำเข้าไฟล์ตัวละคร (.JSON) ----------
    $('importCharFile').onchange = e => {
        const f = e.target.files[0]; e.target.value = '';
        if (!f) return;
        const r = new FileReader();
        r.onload = ev => {
            try {
                const d = JSON.parse(ev.target.result);
                const ch = Array.isArray(d.chars) ? d.chars[0] : (Array.isArray(d) ? d[0] : d);
                if (!ch || typeof ch !== 'object') return toast('ไม่พบข้อมูลตัวละครในไฟล์ JSON');
                const rawAv = ch.img || ch.avatar || ch.image || (ch.hr && ch.hr.avatar) || '';
                if (typeof rawAv === 'string' && rawAv.startsWith('data:image/') && rawAv.length > 220 * 1024) {
                    const im = new Image();
                    im.onload = () => {
                        const c = document.createElement('canvas'); c.width = c.height = 160;
                        const g = c.getContext('2d'), s = Math.min(im.width, im.height);
                        g.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, 160, 160);
                        ch.img = c.toDataURL('image/webp', 0.82);
                        send({ t: 'import', char: ch });
                        toast('ส่งข้อมูลตัวละครให้ DM นำเข้ากระดานแล้ว...');
                    };
                    im.src = rawAv;
                } else {
                    if (rawAv && !ch.img) ch.img = rawAv;
                    send({ t: 'import', char: ch });
                    toast('ส่งข้อมูลตัวละครให้ DM นำเข้ากระดานแล้ว...');
                }
            } catch (err) { toast('อ่านไฟล์ JSON ไม่สำเร็จ'); }
        };
        r.readAsText(f);
    };

    // ---------- การเชื่อมต่อ WebSocket ----------
    const send = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
    const wsUrl = () => (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
    const setDot = c => { $('dot').className = 'dot ' + (c || ''); };
    const setBanner = t => { bannerTxt = t || ''; $('banner').textContent = bannerTxt; $('banner').classList.toggle('hidden', !bannerTxt); };
    const showBox = html => { $('box').innerHTML = html; $('overlay').classList.remove('hidden'); };
    const hideBox = () => $('overlay').classList.add('hidden');
    const myTok = () => { const id = Object.keys(owners).find(k => owners[k] === sess.pid); return tokens.find(t => t.id === id) || null; };
    const isMine = t => !!t && owners[t.id] === sess.pid;
    const isPlayerTok = t => (t.faction || 'player') === 'player';

    function updateHdr() {
        $('rname').textContent = room ? room.name : 'ห้อง ' + code;
        const m = myTok();
        $('meTag').textContent = m ? `${m.name} · HP ${m.hp}/${m.maxHp}` : (sess.name || 'ผู้ชม');
        $('lockTag').classList.toggle('hidden', !(room && room.locked));
        $('rollCount').textContent = rolls.length;
        if (!room) setBanner('');
        else if (!room.dmOnline) setBanner('DM ไม่อยู่ในห้อง — รอ DM กลับมา');
        else if (room.locked) setBanner('DM ล็อกการเคลื่อนที่ชั่วคราว');
        else setBanner('');
    }
    function remember(c, n) {
        try {
            const a = (JSON.parse(localStorage.getItem('mapdd_recent')) || []).filter(x => x.code !== c);
            a.unshift({ code: c, name: n, role: 'player', t: Date.now() }); localStorage.setItem('mapdd_recent', JSON.stringify(a.slice(0, 8)));
        } catch (e) { }
    }

    function connect(pw) {
        clearTimeout(rtimer); setDot('warn');
        let sock; try { sock = new WebSocket(wsUrl()); } catch (e) { setDot('bad'); showBox('<h2>เชื่อมต่อไม่ได้</h2><p>เปิดหน้านี้จากลิงก์ที่ DM ส่งให้</p>'); return; }
        ws = sock;
        sock.onopen = () => {
            retry = 0; setDot('on');
            const m = { t: 'join', code, name: sess.name };
            if (sess.pid && sess.token) { m.pid = sess.pid; m.token = sess.token; }
            if (pw !== undefined) m.password = pw;
            send(m);
        };
        sock.onmessage = ev => { let m; try { m = JSON.parse(ev.data); } catch (e) { return; } onMsg(m); };
        sock.onclose = () => {
            if (ws !== sock) return;
            ws = null; setDot('bad');
            if (room) setBanner('หลุดการเชื่อมต่อ กำลังต่อใหม่...');
            retry++; rtimer = setTimeout(() => connect(), Math.min(8000, 800 * Math.pow(2, Math.min(retry, 4))));
        };
    }

    function askName(errMsg, needPw) {
        let def = sess.name || ''; try { if (!def) def = localStorage.getItem('mapdd_name') || ''; } catch (e) { }
        showBox(`<h2>เข้าห้อง ${esc(code)}</h2>
            <p>${errMsg ? `<span style="color:#fda4af">${esc(errMsg)}</span>` : 'ใส่ชื่อที่แสดงให้ DM และเพื่อนเห็น'}</p>
            <label>ชื่อที่แสดง</label><input id="inName" maxlength="24" value="${esc(def)}">
            ${needPw ? '<label>รหัสผ่านห้อง</label><input id="inPw" type="password" maxlength="64">' : ''}
            <button class="btn primary" id="go">เข้าห้อง</button>
            <button class="btn" onclick="location.href='lobby.html'">กลับหน้าล็อบบี้</button>`);
        $('go').onclick = () => {
            const n = $('inName').value.trim().slice(0, 24); if (!n) return;
            const pwVal = needPw ? $('inPw').value : undefined;
            sess.name = n; saveSess(); try { localStorage.setItem('mapdd_name', n); } catch (e) { }
            showBox('<h2>กำลังเข้าห้อง...</h2><div class="spinner"></div>');
            connect(pwVal);
        };
    }

    function openPicker(force) {
        const list = tokens.filter(t => isPlayerTok(t));
        const mine = myTok();
        if (!force && (mine || !list.length)) return;
        pickOpen = true;
        const rows = list.map(t => {
            const o = owners[t.id], taken = o && o !== sess.pid, av = avMap.get(t.id);
            const who = taken ? (players.find(p => p.pid === o)?.name || 'มีเจ้าของแล้ว') : (o === sess.pid ? 'ตัวละครของคุณ' : 'ว่าง — กดเลือก');
            return `<div class="pick ${taken ? 'taken' : ''}" data-tid="${esc(t.id)}">
                <div class="av" style="background:${esc(t.color || '#10b981')}">${av ? `<img src="${esc(av.src)}">` : esc(t.emoji || (t.name || '?')[0])}</div>
                <div style="flex:1;min-width:0"><div style="font-weight:700;font-size:14px">${esc(t.name)}</div><div style="font-size:11px;color:#94a3b8">${esc(who)}</div></div>
            </div>`;
        }).join('');
        showBox(`<h2>เลือกตัวละครของคุณ</h2><p>เลือกตัวละครที่ว่างอยู่ หรือนำเข้าไฟล์ตัวละคร (.JSON) ของคุณเอง</p>${rows || '<p>ยังไม่มีตัวละครผู้เล่นบนแมพ</p>'}
            <button class="btn primary" id="pickImportBtn">+ นำเข้าตัวละครจากไฟล์ (.JSON)</button>
            <button class="btn" id="specBtn">เล่นเป็นผู้ชม (ยังไม่เลือกตัวละคร)</button>`);
        $('pickImportBtn').onclick = () => { pickOpen = false; hideBox(); $('importCharFile').click(); };
        $('box').querySelectorAll('.pick:not(.taken)').forEach(el => el.onclick = () => {
            send({ t: 'claim', tokenId: el.dataset.tid }); pickOpen = false; hideBox();
        });
        $('specBtn').onclick = () => { if (mine) send({ t: 'release' }); pickOpen = false; hideBox(); };
    }

    function onMsg(m) {
        switch (m.t) {
            case 'pending':
                sess.pid = m.pid; sess.token = m.token; saveSess(); room = m.room;
                showBox(`<h2>รอ DM อนุญาต</h2><p>ส่งคำขอเข้าห้อง <b>${esc(room.name)}</b> (${esc(code)}) แล้ว</p><div class="spinner"></div><button class="btn" onclick="location.href='lobby.html'">ยกเลิก</button>`);
                break;
            case 'joined':
                sess.pid = m.pid; sess.token = m.token; saveSess();
                room = m.room; players = m.players || []; owners = m.owners || {};
                remember(code, room.name); hideBox(); updateHdr(); break;
            case 'roster': players = m.players || []; updateHdr(); break;
            case 'room': room = m.room; updateHdr(); break;
            case 'dm': if (room) room.dmOnline = !!m.online; updateHdr(); break;
            case 'rules':   // กฎที่ DM เลือก (ตรวจ/ทำความสะอาดอีกชั้นใน rules.js ก่อนใช้)
                if (m.rules && RL().setRemote(m.rules)) { if (sheetOpen) renderSheet(); }
                break;
            case 'owners': owners = m.owners || {}; updateHdr(); if (!myTok() && !pickOpen) openPicker(false); break;
            case 'claimfail': toast(m.text || 'เลือกตัวละครไม่ได้'); openPicker(true); break;
            case 'notice': toast(String(m.text || '').slice(0, 120)); break;
            case 'map':
                mapKey = m.key || null;
                if (!m.data) { mapImg = null; break; }
                { const im = new Image(); im.onload = () => { mapImg = im; }; im.src = m.data; }
                break;
            case 'av':
                if (m.id && m.data) { const im = new Image(); im.onload = () => avMap.set(m.id, im); im.src = m.data; }
                break;
            case 'fog': fog = m.cells || {}; break;
            case 'state':
                tokens = Array.isArray(m.tokens) ? m.tokens : []; aoeList = Array.isArray(m.aoe) ? m.aoe : [];
                if (m.grid && typeof m.grid === 'object') { const G = {}; ['size', 'offsetX', 'offsetY', 'opacity'].forEach(k => { if (Number.isFinite(Number(m.grid[k]))) G[k] = Number(m.grid[k]); }); if (typeof m.grid.visible === 'boolean') G.visible = m.grid.visible; if (typeof m.grid.color === 'string' && /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9., %]{3,40}\))$/.test(m.grid.color)) G.color = m.grid.color; grid = Object.assign(grid, G); }
                mapW = m.w || 1600; mapH = m.h || 1100; blank = !!m.blank;
                if (!m.mapKey) mapImg = null;
                if (ghost && tokens.some(t => t.id === ghost.id && Math.hypot(t.x - ghost.x, t.y - ghost.y) < 4)) ghost = null;
                if (!fitted) fit();
                updateHdr();
                if (!myTok() && !pickOpen && !myId) { myId = 1; openPicker(false); }
                if (sheetOpen && selectedId) renderSheet();
                break;
            case 'rolls':
                rolls = Array.isArray(m.list) ? m.list : [];
                updateHdr(); if (rollOpen) renderRolls();
                break;
            case 'roll':
                if (m.entry) {
                    rolls.push(m.entry);
                    if (rolls.length > 200) rolls.shift();
                    updateHdr(); if (rollOpen) renderRolls();
                }
                if (Array.isArray(m.dice) && m.dice.length) {
                    const sig = m.entry ? rollSig(m.dice, m.entry.total) : null;
                    const k = sig ? recentLocalRolls.findIndex(x => x.sig === sig && Date.now() - x.t < 15000) : -1;
                    if (k >= 0) recentLocalRolls.splice(k, 1);   // ผลทอยของเราเอง เล่นไปแล้ว ข้ามรอบสอง
                    else window.dispatchEvent(new CustomEvent('mapdd:roll', { detail: { dice: m.dice, label: m.label || '', text: m.text || '' } }));
                }
                break;
            case 'kicked':
                delete sess.pid; delete sess.token; saveSess(); clearTimeout(rtimer); if (ws) ws.close();
                showBox(`<h2>${m.reason === 'denied' ? 'DM ปฏิเสธคำขอ' : 'ถูกเชิญออกจากห้อง'}</h2><button class="btn primary" onclick="location.href='lobby.html'">กลับหน้าล็อบบี้</button>`);
                break;
            case 'closed':
                delete sess.pid; delete sess.token; saveSess(); clearTimeout(rtimer); if (ws) ws.close();
                showBox('<h2>ห้องถูกปิดแล้ว</h2><p>DM ปิดห้องนี้แล้ว</p><button class="btn primary" onclick="location.href=\'lobby.html\'">กลับหน้าล็อบบี้</button>');
                break;
            case 'error':
                if (m.code === 'bad_pw') askName('รหัสผ่านห้องไม่ถูกต้อง', true);
                else if (m.code === 'not_found') { clearTimeout(rtimer); showBox('<h2>ไม่พบห้อง</h2><p>รหัสห้องไม่ถูกต้องหรือห้องปิดไปแล้ว</p><button class="btn primary" onclick="location.href=\'lobby.html\'">กลับหน้าล็อบบี้</button>'); }
                else if (m.code === 'room_full') showBox('<h2>ห้องเต็มแล้ว</h2><button class="btn primary" onclick="location.href=\'lobby.html\'">กลับหน้าล็อบบี้</button>');
                else askName(m.msg || 'เข้าห้องไม่ได้', false);
                break;
        }
    }

    $('pickBtn').onclick = () => openPicker(true);
    $('leaveBtn').onclick = () => { if (confirm('ออกจากห้อง?')) location.href = 'lobby.html'; };

    // ---------- ประวัติการทอยเต๋า ----------
    $('rollHistBtn').onclick = () => { rollOpen = !rollOpen; $('rollDrawer').classList.toggle('hidden', !rollOpen); if (rollOpen) renderRolls(); };
    $('closeRollBtn').onclick = () => { rollOpen = false; $('rollDrawer').classList.add('hidden'); };
    $('clearRollBtn').onclick = () => { rolls = []; updateHdr(); renderRolls(); };
    function renderRolls() {
        const box = $('rollList');
        if (!rolls.length) { box.innerHTML = '<p style="text-align:center;color:#64748b;font-size:12px;padding:24px 0">ยังไม่มีประวัติการทอยเต๋า</p>'; return; }
        box.innerHTML = rolls.slice().reverse().map(r => {
            const dStr = (r.dice || []).map(d => `${d.r}/${d.s}`).join(', ');
            const modStr = r.mod ? ` ${sg(r.mod)}` : '';
            const tm = r.ts ? new Date(r.ts).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '';
            return `<div class="rItem">
                <div style="display:flex;justify-content:space-between;align-items:center">
                    <span style="font-weight:700;color:${esc(r.color || '#10b981')}">${esc(r.who || '?')}</span>
                    <span style="font-size:10px;color:#64748b">${esc(tm)}</span>
                </div>
                <div style="color:#cbd5e1;margin:2px 0">${esc(r.what || '')}</div>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-top:3px">
                    <span style="font-size:10px;color:#94a3b8">[${esc(dStr)}]${esc(modStr)}</span>
                    <span style="font-size:13px;font-weight:800;color:#fbbf24">= ${esc(r.total)}</span>
                </div>
            </div>`;
        }).join('');
    }

    // ---------- สูตรคำนวณค่าต่อสู้ฝั่งผู้เล่น (ตรงกับ DM) ----------
    function calcCombat(t) {
        const R = RL(), st = (t.hr && t.hr.st) || {}, lv = Math.max(1, Math.round(Number(t.level) || 1));
        const cx = t.cx || { eq: [], ab: [], mg: [], bag: [], buff: [], acMod: 0, defMod: 0, gold: 0 };
        const scan = pat => {
            let sum = 0;
            const rx = new RegExp(`(?:^|[^A-Za-zก-๙0-9])(?:${pat})\\s*([+-]\\s*\\d+)`, 'gi');
            ['eq', 'ab', 'buff'].forEach(k => (cx[k] || []).forEach(it => {
                const txt = `${it.a ?? it.name ?? ''} ${it.b ?? it.desc ?? ''}`;
                let m; rx.lastIndex = 0;
                while ((m = rx.exec(txt)) !== null) sum += parseInt(m[1].replace(/\s+/g, ''), 10) || 0;
            }));
            return sum;
        };
        const ac = R.ac(st, lv, scan('AC|DC'), Number(cx.acMod) || 0);
        const def = R.defParts(st, lv, scan('DEF|เกราะ'), Number(cx.defMod) || 0).def;
        const ph = R.phys(st, lv);
        const tagDmg = scan('DMG|ดาเมจ|โจมตี');
        const physDmg = ph.stPart + ph.autoPart + tagDmg;
        const checkTotal = k => R.check(k, Number(st[k] ?? R.stat.def)) + scan(`${k}|เช็ก|CHECK`);
        return { ac, def, physDmg, tagDmg, checkTotal };
    }

    // ---------- แผงดู / แก้ไขข้อมูลตัวละคร ----------
    $('sheetBtn').onclick = () => {
        if (!selectedId) { const m = myTok(); if (m) selectedId = m.id; }
        sheetOpen = !sheetOpen; $('sheetDrawer').classList.toggle('hidden', !sheetOpen);
        if (sheetOpen) renderSheet();
    };
    $('closeSheetBtn').onclick = () => { sheetOpen = false; $('sheetDrawer').classList.add('hidden'); };

    function sendEdit(t, patch) {
        send({ t: 'edit', id: t.id, patch });
    }

    // แก้แอนิเมชันเด้ง 2 รอบ: ทอยเสร็จเราเล่นแอนิเมชันเองทันที แล้ว DM ส่งผลเดิมกลับมาให้ "ทุกคน" รวมถึงคนทอยด้วย
    // จึงจำลายเซ็นของการทอยของเราไว้ แล้วข้ามแอนิเมชันตอนผลเดียวกันย้อนกลับมา (ประวัติทอยยังบันทึกตามปกติ)
    const recentLocalRolls = [];
    const rollSig = (dice, total) => (Array.isArray(dice) ? dice.map(d => Number(d.s) + ':' + Number(d.r)).join(',') : '') + '=' + Number(total);
    function playerRollAction(t, what, kind, diceSpec, mod, extraPatch) {
        const rollsOut = [], diceArr = [];
        let sum = 0;
        diceSpec.forEach(d => {
            for (let i = 0; i < d.n; i++) {
                const r = 1 + Math.floor(Math.random() * d.s);
                rollsOut.push(r); sum += r; diceArr.push({ s: d.s, r });
            }
        });
        const total = sum + mod;
        const label = `${t.name} · ${what}`;
        const text = `${what}: ${total}`;
        window.dispatchEvent(new CustomEvent('mapdd:roll', { detail: { dice: diceArr, label, text } }));
        recentLocalRolls.push({ sig: rollSig(diceArr, total), t: Date.now() });
        if (recentLocalRolls.length > 10) recentLocalRolls.shift();
        send({
            t: 'roll',
            entry: { tid: t.id, who: t.name, faction: t.faction || 'player', color: t.color, what, kind, dice: diceArr, mod, total },
            dice: diceArr, label, text
        });
        if (extraPatch) sendEdit(t, extraPatch);
        toast(`${t.name} ${what}: [${rollsOut.join('+')}] ${mod ? sg(mod) : ''} = ${total}`);
    }

    function renderSheet() {
        const body = $('sheetBody');
        const t = tokens.find(x => x.id === selectedId) || myTok();
        if (!t) {
            $('sheetTitle').textContent = 'ข้อมูลตัวละคร';
            body.innerHTML = '<p style="text-align:center;color:#64748b;font-size:12px;padding:24px 0">คลิกที่หมุดตัวละครบนแมพเพื่อดูข้อมูล</p>';
            return;
        }
        selectedId = t.id;
        const mine = isMine(t);
        const canSee = !!t.canSee || isPlayerTok(t);
        $('sheetTitle').textContent = `${t.name} ${mine ? '(ตัวละครของคุณ)' : (canSee ? '(ดูข้อมูล)' : '(ปกปิด)')}`;

        if (!canSee) {
            body.innerHTML = `<div class="sec" style="text-align:center;padding:24px 12px">
                <div style="font-size:28px;margin-bottom:8px">🔒</div>
                <div style="font-weight:700;font-size:14px;color:#fff">${esc(t.name)}</div>
                <p style="font-size:12px;color:#94a3b8;margin-top:6px">DM ยังไม่อนุญาตให้ดูสเตตัสและพลังชีวิตของตัวละครนี้</p>
            </div>`;
            return;
        }

        const cb = calcCombat(t);
        const st = (t.hr && t.hr.st) || {};
        const cx = t.cx || { eq: [], ab: [], mg: [], bag: [], buff: [], gold: 0, acMod: 0, defMod: 0 };

        const locked = mine && !!t.lockEdit;   // DM ล็อกข้อมูลตัวละครนี้
        let h = '';
        if (locked) h += `<div class="sec" style="border-color:#f59e0b80;background:rgba(245,158,11,.08)">
            <div style="font-size:12px;font-weight:700;color:#fbbf24">🔒 DM ล็อกข้อมูลตัวละครนี้ไว้</div>
            <div style="font-size:11px;color:#cbd5e1;margin-top:3px">แก้ชื่อ เลเวล สเตตัส รูป และรายการอุปกรณ์/สกิล/บัฟไม่ได้ · ยังปรับ HP/MP เงิน ทอยเต๋า และใช้ไอเทมได้</div>
        </div>`;
        // 1. ข้อมูลพื้นฐาน + HP/MP
        h += `<div class="sec">
            <h4>ข้อมูลตัวละคร & พลังชีวิต</h4>
            ${mine ? `<div class="row2" style="margin-bottom:6px">
                <div><label style="font-size:10px;color:#94a3b8">ชื่อ</label><input class="inp" id="shName" value="${esc(t.name)}"></div>
                <div><label style="font-size:10px;color:#94a3b8">คลาส / เผ่า</label><input class="inp" id="shCls" value="${esc(t.charClass || '')}"></div>
            </div>` : `<div style="font-size:12px;color:#cbd5e1;margin-bottom:6px">${esc(t.charClass || '-')} · Lv.${n0(t.level) || 1}</div>`}
            <div class="row3" style="text-align:center;margin-bottom:8px">
                <div style="background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:6px">
                    <div style="font-size:10px;color:#94a3b8">AC</div>
                    <div style="font-size:16px;font-weight:800;color:#fbbf24">${cb.ac}</div>
                </div>
                <div style="background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:6px">
                    <div style="font-size:10px;color:#94a3b8">DEF</div>
                    <div style="font-size:16px;font-weight:800;color:#38bdf8">${cb.def}</div>
                </div>
                <div style="background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:6px">
                    <div style="font-size:10px;color:#94a3b8">ดาเมจ</div>
                    <div style="font-size:16px;font-weight:800;color:#fda4af">${sg(cb.physDmg)}</div>
                </div>
            </div>
            <div class="row2">
                <div style="background:var(--bg);border:1px solid #881337;border-radius:10px;padding:6px">
                    <div style="display:flex;justify-content:space-between;font-size:11px;color:#fda4af;font-weight:700"><span>HP</span><span>${n0(t.hp)}/${n0(t.maxHp)}</span></div>
                    ${mine ? `<div style="display:flex;gap:4px;margin-top:4px">
                        <button class="sbtn" data-hp="-1">−1</button>
                        <input type="number" class="inp" id="shHp" value="${n0(t.hp)}" style="text-align:center;padding:2px">
                        <button class="sbtn" data-hp="1">+1</button>
                    </div>` : ''}
                </div>
                <div style="background:var(--bg);border:1px solid #0c4a6e;border-radius:10px;padding:6px">
                    <div style="display:flex;justify-content:space-between;font-size:11px;color:#7dd3fc;font-weight:700"><span>MP</span><span>${n0(t.mp)}/${n0(t.maxMp)}</span></div>
                    ${mine ? `<div style="display:flex;gap:4px;margin-top:4px">
                        <button class="sbtn" data-mp="-1">−1</button>
                        <input type="number" class="inp" id="shMp" value="${n0(t.mp)}" style="text-align:center;padding:2px">
                        <button class="sbtn" data-mp="1">+1</button>
                    </div>` : ''}
                </div>
            </div>
            ${mine ? `<div style="display:flex;align-items:center;gap:6px;margin-top:8px">
                <span style="font-size:11px;color:#94a3b8">Lv.</span><input type="number" class="inp" id="shLv" value="${n0(t.level) || 1}" min="1" max="30" style="width:52px;text-align:center">
                <span style="font-size:11px;color:#94a3b8">💰 เงิน</span><input type="number" class="inp" id="shGold" value="${n0(cx.gold)}" min="0" style="width:84px;text-align:center">
                <input type="color" id="shColor" value="${esc(t.color || '#10b981')}" style="width:30px;height:28px;border:none;background:none;cursor:pointer" title="สีขอบหมุด">
                <label class="sbtn em" style="cursor:pointer;margin-left:auto" title="อัปโหลดรูปโปรไฟล์หมุด">
                    🖼️ รูปหมุด<input type="file" id="shAvFile" accept="image/*" style="display:none">
                </label>
            </div>` : ''}
        </div>`;

        // 2. ค่าสเตตัส STR-CHA
        h += `<div class="sec">
            <h4>ค่าสเตตัส (กฎ: ${esc(RL().activeName)})</h4>
            <div class="row3">
                ${KEYS.map(k => {
                    const v = n0(st[k] ?? RL().stat.def), cVal = cb.checkTotal(k);
                    return `<div style="background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:5px;text-align:center">
                        <div style="font-size:10px;font-weight:700;color:#94a3b8">${k}</div>
                        ${mine ? `<input type="number" class="inp" data-stat="${k}" value="${v}" min="${RL().stat.min}" max="${RL().stat.max}" style="text-align:center;font-weight:800;padding:2px;margin:2px 0">`
                               : `<div style="font-size:14px;font-weight:800;color:#fff;margin:2px 0">${v}</div>`}
                        ${mine ? `<button class="sbtn" data-rollck="${k}" style="width:100%;font-size:10px;color:#fcd34d;padding:3px">เช็ก ${sg(cVal)} 🎲</button>`
                               : `<div style="font-size:10px;color:#fcd34d">เช็ก ${sg(cVal)}</div>`}
                    </div>`;
                }).join('')}
            </div>
        </div>`;

        // 3. อุปกรณ์ / ความสามารถ / เวทมนตร์ / กระเป๋า / บัฟ
        LISTS.forEach(l => {
            const arr = cx[l] || [];
            h += `<div class="sec"><h4>${LABEL[l]}</h4>`;
            if (!arr.length) h += '<div style="font-size:10px;color:#64748b">ว่าง</div>';
            arr.forEach((it, idx) => {
                const d = Array.isArray(it.d) && it.d[0] >= 1 && it.d[1] >= 1 ? it.d : null;
                const q = Number(it.q ?? it.qty ?? 1) || 0;
                const usable = mine && l !== 'buff' && d && !(l === 'bag' && q <= 0);
                h += `<div class="itemRow">
                    <div style="min-width:0">
                        <div style="font-weight:600;color:#fff">${esc(it.a || it.name || '?')} ${d ? `<span style="color:#fbbf24">${n0(d[0])}d${n0(d[1])}</span>` : ''} ${it.c ? `<span style="color:#38bdf8">${n0(it.c)} MP</span>` : ''} ${l === 'bag' ? `<span style="color:#6ee7b7">x${n0(q)}</span>` : ''}</div>
                        ${it.b ? `<div style="font-size:10px;color:#94a3b8">${esc(it.b)}</div>` : ''}
                    </div>
                    <div style="display:flex;gap:4px;shrink:0">
                        ${usable ? `<button class="sbtn gold" data-use="${l}:${idx}">ใช้</button>` : ''}
                        ${mine ? `<button class="sbtn rose" data-del="${l}:${idx}">✕</button>` : ''}
                    </div>
                </div>`;
            });
            h += '</div>';
        });

        // 4. เพิ่มรายการใหม่ (เฉพาะเจ้าของตัวละคร)
        if (mine) {
            h += `<div class="sec">
                <h4>+ เพิ่มอุปกรณ์ / สกิล / ไอเทม / บัฟ</h4>
                <div class="row2" style="margin-bottom:5px">
                    <select class="inp" id="addCat">${LISTS.map(l => `<option value="${l}">${LABEL[l].slice(3)}</option>`).join('')}</select>
                    <input class="inp" id="addName" placeholder="ชื่อรายการ...">
                </div>
                <input class="inp" id="addDesc" placeholder="คำอธิบาย / บัฟ เช่น AC +2, ดาเมจ +3" style="margin-bottom:5px">
                <div class="row3" style="margin-bottom:5px">
                    <input type="number" class="inp" id="addMp" placeholder="MP ที่ใช้" min="0">
                    <input type="number" class="inp" id="addN" placeholder="จำนวนเต๋า" min="1" max="20">
                    <select class="inp" id="addS">${SIDES.map(s => `<option value="${s}">d${s}</option>`).join('')}</select>
                </div>
                <div class="row3">
                    <select class="inp" id="addU"><option value="">โจมตี</option><option value="hp">ฟื้น HP</option><option value="mp">ฟื้น MP</option><option value="check">เช็กสเตตัส</option></select>
                    <select class="inp" id="addCk">${KEYS.map(k => `<option value="${k}">${k}</option>`).join('')}</select>
                    <button class="sbtn gold" id="addItemBtn">+ เพิ่ม</button>
                </div>
            </div>`;
        }

        body.innerHTML = h;
        if (!mine) return;
        if (locked) {   // ปิดช่องที่เป็น "การตั้งค่า" (DM ตรวจซ้ำอีกชั้นฝั่งเขา ปุ่มนี้แค่กันกดพลาด)
            body.querySelectorAll('#shName,#shCls,#shLv,#shColor,#shAvFile,[data-stat],[data-del],#addCat,#addName,#addDesc,#addMp,#addN,#addS,#addU,#addCk,#addItemBtn').forEach(el => { el.disabled = true; el.style.opacity = '.45'; });
            const avl = $('shAvFile') && $('shAvFile').closest('label'); if (avl) { avl.style.pointerEvents = 'none'; avl.style.opacity = '.45'; }
        }

        // ผูกเหตุการณ์แก้ไขตัวละครตัวเอง
        $('shName').onchange = e => sendEdit(t, { name: e.target.value });
        $('shCls').onchange = e => sendEdit(t, { charClass: e.target.value });
        $('shLv').onchange = e => sendEdit(t, { level: Number(e.target.value) });
        $('shColor').onchange = e => sendEdit(t, { color: e.target.value });
        $('shAvFile').onchange = e => {
            const f = e.target.files[0]; e.target.value = '';
            if (!f) return;
            resizeAvatar(f, dataUrl => {
                const im = new Image();
                im.onload = () => avMap.set(t.id, im);
                im.src = dataUrl;
                send({ t: 'av', id: t.id, data: dataUrl });
                toast('อัปโหลดรูปหมุดแล้ว');
            });
        };
        $('shGold').onchange = e => sendEdit(t, { cx: { gold: Number(e.target.value) } });
        $('shHp').onchange = e => sendEdit(t, { hp: Number(e.target.value) });
        $('shMp').onchange = e => sendEdit(t, { mp: Number(e.target.value) });
        body.querySelectorAll('[data-hp]').forEach(b => b.onclick = () => sendEdit(t, { hp: (Number(t.hp) || 0) + Number(b.dataset.hp) }));
        body.querySelectorAll('[data-mp]').forEach(b => b.onclick = () => sendEdit(t, { mp: (Number(t.mp) || 0) + Number(b.dataset.mp) }));
        body.querySelectorAll('[data-stat]').forEach(inp => inp.onchange = () => {
            const patchSt = {}; patchSt[inp.dataset.stat] = Number(inp.value);
            sendEdit(t, { st: patchSt });
        });
        body.querySelectorAll('[data-rollck]').forEach(b => b.onclick = () => {
            const k = b.dataset.rollck, mod = cb.checkTotal(k);
            playerRollAction(t, `เช็ก ${k}`, 'check', [{ n: 1, s: RL().checkSides }], mod, null);
        });
        body.querySelectorAll('[data-del]').forEach(b => b.onclick = () => {
            const [l, i] = b.dataset.del.split(':');
            const next = (cx[l] || []).slice(); next.splice(Number(i), 1);
            const patchCx = {}; patchCx[l] = next;
            sendEdit(t, { cx: patchCx });
        });
        body.querySelectorAll('[data-use]').forEach(b => b.onclick = () => {
            const [l, i] = b.dataset.use.split(':');
            const idx = Number(i), it = (cx[l] || [])[idx]; if (!it) return;
            const cost = Math.max(0, Number(it.c) || 0);
            if (cost > 0 && (Number(t.mp) || 0) < cost) return toast(`MP ไม่พอ (ต้องใช้ ${cost})`);
            const patch = {};
            if (cost > 0) patch.mp = Math.max(0, (Number(t.mp) || 0) - cost);
            if (l === 'bag') {
                const next = cx.bag.slice();
                next[idx] = Object.assign({}, it, { q: Math.max(0, (Number(it.q ?? it.qty ?? 1) || 1) - 1) });
                patch.cx = { bag: next };
            }
            const d = [{ n: Math.max(1, Math.min(20, Math.round(Number(it.d[0])) || 1)), s: SIDES.includes(Number(it.d[1])) ? Number(it.d[1]) : 20 }];
            if (it.u === 'hp' || it.u === 'mp') {
                const rSum = Array.from({ length: d[0].n }, () => 1 + Math.floor(Math.random() * d[0].s)).reduce((a, x) => a + x, 0);
                if (it.u === 'hp') patch.hp = Math.min(t.maxHp, (Number(t.hp) || 0) + rSum);
                else patch.mp = Math.min(t.maxMp, ((patch.mp ?? Number(t.mp)) || 0) + rSum);
                playerRollAction(t, `${it.a} (ฟื้น ${it.u.toUpperCase()})`, 'heal', d, 0, patch);
            } else if (it.u === 'check') {
                const k = KEYS.includes(it.ck) ? it.ck : 'DEX';
                playerRollAction(t, `${it.a} (เช็ก ${k})`, 'check', d, cb.checkTotal(k), patch);
            } else {
                const mod = l === 'mg' ? cb.tagDmg : cb.physDmg;
                playerRollAction(t, `${it.a}`, 'attack', d, mod, patch);
            }
        });
        $('addItemBtn').onclick = () => {
            const l = $('addCat').value, name = $('addName').value.trim().slice(0, 80);
            if (!name) return toast('ใส่ชื่อรายการก่อน');
            const it = { a: name, b: $('addDesc').value.trim().slice(0, 160) };
            const mp = Number($('addMp').value) || 0, n = Number($('addN').value) || 0, s = Number($('addS').value) || 0;
            if (mp > 0) it.c = mp;
            if (n >= 1 && n <= 20 && SIDES.includes(s)) {
                it.d = [n, s];
                if ($('addU').value) { it.u = $('addU').value; if (it.u === 'check') it.ck = $('addCk').value; }
            }
            if (l === 'bag') it.q = 1;
            const next = (cx[l] || []).concat([it]);
            const patchCx = {}; patchCx[l] = next;
            sendEdit(t, { cx: patchCx });
        };
    }

    // ---------- เมาส์และทัชบนกระดาน ----------
    const pts = new Map();
    let mode = null, dragTok = null, dragOff = { x: 0, y: 0 }, panStart = null, pinch = null, downPos = null, moved = false;
    function tokenAt(wx, wy) {
        const gs = grid.size || 64;
        for (let i = tokens.length - 1; i >= 0; i--) {
            const t = tokens[i];
            if (Math.hypot(wx - t.x, wy - t.y) <= Math.max(28, (t.size || 1) * gs * 0.55)) return t;
        }
        return null;
    }
    function aoeAt(wx, wy) {
        const gs = grid.size || 64;
        for (let i = aoeList.length - 1; i >= 0; i--) {
            const a = aoeList[i], rad = ((a.radiusFeet || 20) / 5) * gs;
            if (a.shape === 'square') { if (Math.abs(wx - a.x) <= rad && Math.abs(wy - a.y) <= rad) return a; }
            else { if (Math.hypot(wx - a.x, wy - a.y) <= Math.max(24, rad)) return a; }
        }
        return null;
    }
    const snap = (wx, wy, sz) => {
        const gs = grid.size || 64, ox = grid.offsetX || 0, oy = grid.offsetY || 0;
        if ((sz || 1) % 2 === 1) return { x: ox + (Math.floor((wx - ox) / gs) + 0.5) * gs, y: oy + (Math.floor((wy - oy) / gs) + 0.5) * gs };
        return { x: ox + Math.round((wx - ox) / gs) * gs, y: oy + Math.round((wy - oy) / gs) * gs };
    };
    const pos = e => { const r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };

    cv.addEventListener('pointerdown', e => {
        cv.setPointerCapture(e.pointerId);
        const p = pos(e); pts.set(e.pointerId, p); downPos = p; moved = false;
        if (pts.size === 2) {
            const [a, b] = [...pts.values()];
            pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z: cam.z, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, wx: ((a.x + b.x) / 2 - cam.x) / cam.z, wy: ((a.y + b.y) / 2 - cam.y) / cam.z };
            mode = 'pinch'; dragTok = null; return;
        }
        const w = toWorld(p.x, p.y);
        if (tool === 'ruler') {
            mode = 'ruler'; ruler = { x1: w.x, y1: w.y, x2: w.x, y2: w.y };
            $('rulerBadge').textContent = 'ระยะทาง: 0 ฟุต (0 ช่อง)'; $('rulerBadge').classList.remove('hidden'); return;
        }
        if (tool === 'aoe') {
            send({ t: 'aoe', op: 'add', tpl: { shape: aoeDraft.shape, color: aoeDraft.color, radiusFeet: aoeDraft.radiusFeet, x: w.x, y: w.y, label: aoeDraft.label } });
            return;
        }
        if (tool === 'select') {
            const t = tokenAt(w.x, w.y);
            if (t) {
                selectedId = t.id; selectedAoeId = null; $('aoeDelSelBtn').classList.add('hidden');
                if (sheetOpen) renderSheet();
                if (isMine(t) && room && !room.locked) {
                    mode = 'drag'; dragTok = t; dragOff = { x: w.x - t.x, y: w.y - t.y }; return;
                }
            } else {
                const a = aoeAt(w.x, w.y);
                if (a) {
                    selectedAoeId = a.id; $('aoeBar').classList.remove('hidden'); $('aoeDelSelBtn').classList.remove('hidden'); return;
                } else {
                    selectedAoeId = null; $('aoeDelSelBtn').classList.add('hidden'); if (tool !== 'aoe') $('aoeBar').classList.add('hidden');
                }
            }
        }
        mode = 'pan'; panStart = { x: p.x - cam.x, y: p.y - cam.y };
    });

    cv.addEventListener('pointermove', e => {
        if (!pts.has(e.pointerId)) return;
        const p = pos(e); pts.set(e.pointerId, p);
        if (downPos && Math.hypot(p.x - downPos.x, p.y - downPos.y) > 5) moved = true;
        if (mode === 'pinch' && pts.size === 2 && pinch) {
            const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
            const nz = Math.max(0.1, Math.min(4, pinch.z * (d / pinch.d))), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
            cam.z = nz; cam.x = cx - pinch.wx * nz; cam.y = cy - pinch.wy * nz; $('zLbl').textContent = Math.round(cam.z * 100) + '%';
        } else if (mode === 'drag' && dragTok) {
            const w = toWorld(p.x, p.y);
            ghost = { id: dragTok.id, x: Math.max(0, Math.min(mapW, w.x - dragOff.x)), y: Math.max(0, Math.min(mapH, w.y - dragOff.y)) };
        } else if (mode === 'ruler' && ruler) {
            const w = toWorld(p.x, p.y); ruler.x2 = w.x; ruler.y2 = w.y;
            const cells = Math.hypot(ruler.x2 - ruler.x1, ruler.y2 - ruler.y1) / (grid.size || 64);
            $('rulerBadge').textContent = `ระยะทาง: ${Math.round(cells * 5)} ฟุต (${cells.toFixed(1)} ช่อง)`;
        } else if (mode === 'pan' && panStart) {
            cam.x = p.x - panStart.x; cam.y = p.y - panStart.y;
        }
    });

    function endPtr(e) {
        pts.delete(e.pointerId);
        if (mode === 'drag' && dragTok && ghost) {
            const s = snap(ghost.x, ghost.y, dragTok.size);
            ghost = { id: dragTok.id, x: s.x, y: s.y };
            send({ t: 'move', id: dragTok.id, x: s.x, y: s.y });
        } else if (!moved && downPos) {
            const w = toWorld(downPos.x, downPos.y), t = tokenAt(w.x, w.y);
            if (t) {
                selectedId = t.id; sheetOpen = true; $('sheetDrawer').classList.remove('hidden'); renderSheet();
            }
        }
        if (pts.size < 2) pinch = null;
        if (!pts.size) { mode = null; dragTok = null; panStart = null; }
    }
    cv.addEventListener('pointerup', endPtr); cv.addEventListener('pointercancel', endPtr);
    cv.addEventListener('wheel', e => { e.preventDefault(); const p = pos(e); zoomBy(e.deltaY < 0 ? 0.12 : -0.12, p.x, p.y); }, { passive: false });

    // ---------- วาดกระดาน ----------
    function hexRgba(hex, a) {
        const c = String(hex || '#ef4444').replace('#', '');
        return `rgba(${parseInt(c.slice(0, 2), 16) || 239},${parseInt(c.slice(2, 4), 16) || 68},${parseInt(c.slice(4, 6), 16) || 68},${a})`;
    }
    function drawToken(t, posOverride, alpha) {
        const gs = grid.size || 64, r = ((t.size || 1) * gs) * 0.43, x = posOverride ? posOverride.x : t.x, y = posOverride ? posOverride.y : t.y;
        ctx.save(); if (alpha != null) ctx.globalAlpha = alpha;
        ctx.beginPath(); ctx.arc(x, y, r + 3, 0, Math.PI * 2); ctx.fillStyle = t.color || '#10b981'; ctx.fill();
        if (t.id === selectedId) {
            ctx.beginPath(); ctx.arc(x, y, r + 7, 0, Math.PI * 2); ctx.lineWidth = 3; ctx.strokeStyle = '#fbbf24'; ctx.stroke();
        }
        ctx.save(); ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.clip();
        const av = avMap.get(t.id);
        if (av && av.complete && av.naturalWidth) ctx.drawImage(av, x - r, y - r, r * 2, r * 2);
        else { ctx.fillStyle = '#1e293b'; ctx.fillRect(x - r, y - r, r * 2, r * 2); ctx.fillStyle = '#fff'; ctx.font = `bold ${r * 0.85}px Prompt,sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(t.emoji || (t.name || '?')[0].toUpperCase(), x, y); }
        ctx.restore();
        if (isMine(t)) { ctx.beginPath(); ctx.arc(x, y, r + 6, 0, Math.PI * 2); ctx.lineWidth = 2.5; ctx.strokeStyle = '#fbbf24'; ctx.stroke(); }
        if ((t.canSee || isPlayerTok(t)) && t.maxHp > 0) {
            const bw = r * 1.9, bh = Math.max(5, gs * 0.1), bx = x - bw / 2, by = y + r + 5, pct = Math.max(0, Math.min(1, (t.hp || 0) / t.maxHp));
            ctx.fillStyle = 'rgba(2,6,23,.85)'; ctx.fillRect(bx - 1, by - 1, bw + 2, bh + 2);
            ctx.fillStyle = pct > 0.5 ? '#10b981' : pct > 0.25 ? '#f59e0b' : '#ef4444'; ctx.fillRect(bx, by, bw * pct, bh);
        }
        const fs = Math.max(11, gs * 0.2); ctx.font = `600 ${fs}px Prompt,sans-serif`;
        const tw = ctx.measureText(t.name || '').width + 10, ny = y - r - fs - 7;
        ctx.fillStyle = 'rgba(2,6,23,.82)'; ctx.fillRect(x - tw / 2, ny, tw, fs + 4);
        ctx.fillStyle = '#f8fafc'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(t.name || '', x, ny + (fs + 4) / 2);
        ctx.restore();
    }

    function frame() {
        const r = stage.getBoundingClientRect();
        ctx.fillStyle = '#090d16'; ctx.fillRect(0, 0, r.width, r.height);
        ctx.save(); ctx.translate(cam.x, cam.y); ctx.scale(cam.z, cam.z);
        if (mapImg && mapImg.complete && mapImg.naturalWidth) ctx.drawImage(mapImg, 0, 0, mapW, mapH);
        else { ctx.fillStyle = blank ? '#161d2c' : '#1b1916'; ctx.fillRect(0, 0, mapW, mapH); }

        if (grid.visible !== false) {
            const gs = grid.size || 64, ox = grid.offsetX || 0, oy = grid.offsetY || 0;
            ctx.save(); ctx.strokeStyle = grid.color || '#ffffff'; ctx.globalAlpha = grid.opacity ?? 0.35; ctx.lineWidth = 1;
            ctx.beginPath();
            for (let x = ox; x <= mapW; x += gs) { ctx.moveTo(x, 0); ctx.lineTo(x, mapH); }
            for (let y = oy; y <= mapH; y += gs) { ctx.moveTo(0, y); ctx.lineTo(mapW, y); }
            ctx.stroke(); ctx.restore();
        }

        // วาดพื้นที่สกิล (AoE)
        const gs = grid.size || 64;
        aoeList.forEach(a => {
            const rad = ((a.radiusFeet || 20) / 5) * gs;
            ctx.save();
            ctx.fillStyle = hexRgba(a.color, 0.22); ctx.strokeStyle = hexRgba(a.color, 0.85);
            ctx.lineWidth = a.id === selectedAoeId ? 4 : 2.5;
            if (a.shape === 'square') {
                ctx.fillRect(a.x - rad, a.y - rad, rad * 2, rad * 2);
                ctx.strokeRect(a.x - rad, a.y - rad, rad * 2, rad * 2);
            } else {
                ctx.beginPath(); ctx.arc(a.x, a.y, rad, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
            }
            const lbl = a.label ? `${a.label} (${a.radiusFeet} ft)` : `${a.radiusFeet} ft`;
            ctx.font = `bold ${Math.max(12, gs * 0.22)}px Prompt,sans-serif`;
            ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(lbl, a.x, a.y);
            ctx.restore();
        });

        tokens.forEach(t => { if (!(ghost && ghost.id === t.id)) drawToken(t); });
        if (ghost) { const gt = tokens.find(t => t.id === ghost.id); if (gt) drawToken(gt, ghost, 0.72); }

        // วาดเงา / หมอก
        const ox = grid.offsetX || 0, oy = grid.offsetY || 0;
        for (const [k, v] of Object.entries(fog)) {
            const [c, row] = k.split(',').map(Number);
            ctx.fillStyle = v === 'dark' ? '#020617' : 'rgba(2,6,23,.52)';
            ctx.fillRect(ox + c * gs, oy + row * gs, gs, gs);
        }

        // วาดไม้บรรทัดวัดระยะ
        if (ruler) {
            ctx.save(); ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 3; ctx.setLineDash([8, 6]);
            ctx.beginPath(); ctx.moveTo(ruler.x1, ruler.y1); ctx.lineTo(ruler.x2, ruler.y2); ctx.stroke();
            ctx.setLineDash([]); ctx.fillStyle = '#fbbf24';
            ctx.beginPath(); ctx.arc(ruler.x1, ruler.y1, 5, 0, Math.PI * 2); ctx.arc(ruler.x2, ruler.y2, 5, 0, Math.PI * 2); ctx.fill();
            ctx.restore();
        }
        ctx.restore();
        requestAnimationFrame(frame);
    }

    // ---------- เริ่มต้น ----------
    resize(); requestAnimationFrame(frame);
    let pw; try { pw = sessionStorage.getItem('mapdd_join_pw'); sessionStorage.removeItem('mapdd_join_pw'); } catch (e) { }
    if (!sess.name) { try { sess.name = (localStorage.getItem('mapdd_name') || '').trim().slice(0, 24); } catch (e) { } }
    if (sess.name) { showBox(`<h2>กำลังเข้าห้อง ${esc(code)}...</h2><div class="spinner"></div>`); connect(pw); }
    else askName('', false);
})();
