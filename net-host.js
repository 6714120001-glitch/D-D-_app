/* js/features/net-host.js — ฝั่ง DM ของระบบห้องออนไลน์ (โหลดก่อน ui-layout.js)
   - ต่อ WebSocket ไปยังเซิร์ฟเวอร์ที่ส่งหน้านี้มา (server.js) เปิดห้อง/ต่อห้องเดิม รับคำขอเข้าห้องของผู้เล่น
   - ส่ง "สถานะที่กรองแล้ว" ให้ผู้เล่น: ไม่ส่งหมุดที่ซ่อน/ซุ่ม, กำแพง, จุดเกิด; ศัตรู/NPC ส่งแค่ชื่อ ตำแหน่ง ขนาด (ไม่มี HP/AC/ของ)
   - ผู้เล่นย้ายได้เฉพาะหมุดที่ DM มอบให้ (เซิร์ฟเวอร์ตรวจ แล้ว DM ตรวจซ้ำก่อนย้ายจริง) การย้ายผ่านเงารอบหมุด/ศัตรูซุ่มเหมือน DM ย้ายเอง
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
    const esc = s => escapeHtml(s);

    let ws = null, st = 'off', room = null, roster = [], retry = 0, rtimer = 0, hint = '', wantCreate = null, everOpen = false, stopped = false;
    let panel = null, panelOpen = false, rev = 0, syncTimer = 0;
    let sent = { fog: null, map: undefined, av: {} };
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
            case 'request': toast(`${m.name} ขอเข้าห้อง`); panelOpen = true; paint(); break;
            case 'room': room = m.room; paint(); break;
            case 'claim': doClaim(m); break;
            case 'release': setOwner(m.pid, null); break;
            case 'move': applyMove(m, 0); break;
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
        const o = { id: t.id, name: t.name, faction: t.faction || 'player', x: t.x, y: t.y, size: t.size || 1, color: t.color || '#10b981',
            emoji: t.emoji || '', av: t.avatar ? 1 : 0, cond: Array.isArray(t.conditions) ? t.conditions.slice(0, 4) : [] };
        if (pl) { o.hp = t.hp; o.maxHp = t.maxHp; o.mp = t.mp; o.maxMp = t.maxMp; o.cls = t.charClass || ''; o.lv = t.level || 1; o.owner = ownerName(t.id); }
        return o;
    }
    const hashStr = s => { let h = 5381; const step = Math.max(1, Math.floor(s.length / 2000)); for (let i = 0; i < s.length; i += step) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
    const mapKeyNow = () => state.mapImageSrc ? state.mapImageSrc.length + ':' + hashStr(state.mapImageSrc) : null;
    const avKey = t => t.avatar.length + ':' + hashStr(t.avatar);
    function thumb(t) {   // ย่อรูปโปรไฟล์เป็น 128px ก่อนส่ง (รูปเดิมอาจหลาย MB)
        try {
            const im = avatarCache[t.avatar]; if (!im || !im.complete || !im.naturalWidth) return null;
            const cv = document.createElement('canvas'); cv.width = cv.height = 128;
            const g = cv.getContext('2d'), s = Math.min(im.naturalWidth, im.naturalHeight);
            g.drawImage(im, (im.naturalWidth - s) / 2, (im.naturalHeight - s) / 2, s, s, 0, 0, 128, 128);
            return cv.toDataURL('image/jpeg', 0.82);
        } catch (e) { return null; }
    }
    function fullSync() { sent = { fog: null, map: undefined, av: {} }; syncNow(); }
    function schedule() { if (!(S.active && room)) return; clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, 150); }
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
        send({ t: 'state', rev: ++rev, tokens: state.tokens.map(pubToken).filter(Boolean),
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
        toast(`${p ? p.name : 'ผู้เล่น'} เลือก ${t.name}`);
    }

    // ---------- ผู้เล่นย้ายหมุด ----------
    function applyMove(m, tries) {
        if (S.owners[m.id] !== m.pid) return;                                // เจ้าของตรงไหม (ตรวจซ้ำจากฝั่ง DM)
        if (room && room.locked) return;
        const t = state.tokens.find(x => x.id === m.id); if (!t) return;
        if (typeof draggingToken !== 'undefined' && draggingToken) {          // DM กำลังลากหมุดอยู่: รอให้ปล่อยก่อน
            if (tries < 30) setTimeout(() => applyMove(m, tries + 1), 150);
            return;
        }
        const x = Number(m.x), y = Number(m.y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > state.mapWidth || y > state.mapHeight) return;
        const p = snapPositionToGrid(x, y, t.size || 1);
        t.x = p.x; t.y = p.y;
        if (window.mapddSyncRevealPos) window.mapddSyncRevealPos(t);
        renderAll(); saveToLocalStorage();
        if (window.mapddRevealToken) window.mapddRevealToken(t);              // เปิดเงารอบหมุดตามกำแพง/ประตู
        if (window.mapddAmbushCheck && isPlayerTok(t)) window.mapddAmbushCheck([t]);   // กระตุ้นศัตรูซุ่ม
    }

    // ---------- แผงห้อง ----------
    const DOT = { on: '#22c55e', connecting: '#f59e0b', off: '#ef4444' };
    const link = () => location.origin + '/player.html?room=' + (S.code || '');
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
            h += `</div><p class="text-[10px] text-slate-500">ผู้เล่นไม่เห็นตัวที่ซ่อน/ซุ่ม กำแพง จุดเกิด และค่าสถานะของศัตรู/NPC · เครื่องนี้ต้องเปิดค้างไว้ระหว่างเล่น</p>`;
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
        else if (S.active && S.code) connect();   // เพิ่งรีเฟรช/เปิดใหม่: ต่อห้องเดิมให้อัตโนมัติ
    }, 200);
})();
