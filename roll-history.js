/* js/features/roll-history.js — ประวัติการทอยทั้งหมด (แท็บ "ประวัติทอย" ที่แถบซ้ายมือ)
   - แสดงว่า "ใครทอยอะไร ได้เท่าไหร่" เรียงใหม่สุดอยู่บน เลื่อนดูได้ มีปุ่มล้างประวัติ จำไว้ในเครื่อง (สูงสุด 300 รายการ)
   - ไฟล์อิสระ: ฟีเจอร์อื่นแค่เรียก window.mapddRollLog({ tid, who, faction, color, what, kind, dice:[{s,r}], mod, total })
     (ถ้าไม่มีไฟล์นี้ ผู้เรียกข้ามไปเงียบ ๆ) · kind: check | attack | heal | initiative | other
   - ความลับ: ชื่อหมุดที่ "ซ่อน/ซุ่ม" ในมุมมองผู้เล่นจะแสดงเป็น "(ตัวที่ซ่อน)" ตอนวาดรายการ (กันชื่อรั่วเวลาแชร์จอ)
   - ข้อความทุกอย่างวาดด้วย textContent (ไม่ใช้ innerHTML) จึงกัน XSS จากชื่อ/ข้อความที่มาจากไฟล์ */
(function () {
    'use strict';
    const KEY = 'mapdd_rolls_v1', MAX = 300, SHOW = 200;
    const KINDS = { check: '🎯', attack: '⚔️', heal: '💚', initiative: '⚡', other: '🎲' };
    const $ = id => document.getElementById(id);
    const num = v => { v = Number(v); return Number.isFinite(v) ? Math.round(v) : 0; };
    const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, n);
    const hex = v => (typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v.trim())) ? v.trim() : '#94a3b8';
    function clean(e) {   // ข้อมูลจากไฟล์/ที่เก็บในเครื่อง: ตรวจชนิดและตัดความยาว
        if (!e || typeof e !== 'object') return null;
        const dice = (Array.isArray(e.dice) ? e.dice : []).slice(0, 30).filter(d => d && typeof d === 'object').map(d => ({ s: Math.max(1, Math.min(1000, num(d.s))), r: num(d.r) })).filter(d => d.r >= 1);   // ผลลูกเต๋าเริ่มที่ 1
        const total = Number(e.total);
        return { t: num(e.t) || Date.now(), tid: txt(e.tid, 64), who: txt(e.who, 80) || '?', faction: ['player', 'npc', 'enemy'].includes(e.faction) ? e.faction : 'player',
            color: hex(e.color), what: txt(e.what, 120) || 'ทอย', kind: KINDS[e.kind] ? e.kind : 'other', dice, mod: num(e.mod), total: Number.isFinite(total) ? Math.round(total) : null, note: txt(e.note, 120) };
    }
    let list = [], unseen = 0, active = false, saveTimer = 0, pane = null, btn = null;
    try { const r = JSON.parse(localStorage.getItem(KEY)); if (Array.isArray(r)) list = r.map(clean).filter(Boolean).slice(-MAX); } catch (e) { }
    const saveNow = () => { clearTimeout(saveTimer); saveTimer = 0; try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { } };
    const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 300); };   // หน่วงเล็กน้อยกันเขียนถี่
    if (typeof window.addEventListener === 'function') { window.addEventListener('pagehide', () => { if (saveTimer) saveNow(); }); window.addEventListener('beforeunload', () => { if (saveTimer) saveNow(); }); }   // รีเฟรชเร็ว ๆ ก็ไม่หาย

    window.mapddRollLog = function (e) {
        const x = clean(e); if (!x) return;
        x.t = Date.now(); list.push(x); if (list.length > MAX) list = list.slice(-MAX);
        if (!active) unseen++;
        save(); paintBtn(); if (active) render();
    };
    window.mapddRollClear = function () { list = []; unseen = 0; saveNow(); paintBtn(); render(); };   // ล้างแล้วบันทึกทันที
    window.mapddRolls = { get: () => list.slice(), count: () => list.length };

    // ---------- วาด ----------
    function mk(tag, cls, text) { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el; }
    const fmtDice = dice => {
        const g = new Map(); dice.forEach(d => { if (!g.has(d.s)) g.set(d.s, []); g.get(d.s).push(d.r); });   // เรียงตามลำดับที่ทอย (ไม่เรียงตามเลขหน้าเต๋า)
        return [...g].map(([s, r]) => `${r.length}d${s} (${r.join('+')})`).join(' + ');
    };
    const sg = n => (n >= 0 ? '+' : '−') + Math.abs(n);
    function hiddenNow(tid) {   // หมุดตัวนั้น "ซ่อน" ในมุมมองผู้เล่นอยู่ตอนนี้ไหม
        try {
            const tok = tid && typeof state !== 'undefined' ? state.tokens.find(t => t.id === tid) : null;
            return !!(tok && window.mapddViewOf && window.mapddViewOf(tok, 'player') === 'none');
        } catch (e) { return false; }
    }
    function render() {
        if (!pane) return;
        const cnt = $('rollCount'); if (cnt) cnt.textContent = list.length ? `${list.length} รายการ${list.length >= MAX ? ' (เก็บ ' + MAX + ' ล่าสุด)' : ''}` : 'ยังไม่มีการทอย';
        const box = $('rollList'); if (!box) return;
        box.textContent = '';
        if (!list.length) { box.appendChild(mk('p', 'text-xs text-slate-500 text-center py-8', 'ทอยเต๋าหรือใช้สกิลแล้วผลจะขึ้นที่นี่')); return; }
        for (let i = list.length - 1, shown = 0; i >= 0 && shown < SHOW; i--, shown++) {
            const e = list[i], hid = hiddenNow(e.tid);
            const row = mk('div', 'bg-vtt-card border border-vtt-border rounded-lg px-2 py-1.5');
            const top = mk('div', 'flex items-center justify-between gap-2');
            const left = mk('div', 'min-w-0 text-[11px] leading-snug');
            const who = mk('span', 'font-bold', hid ? '(ตัวที่ซ่อน)' : e.who); if (!hid) who.style.color = e.color;
            left.appendChild(mk('span', '', (KINDS[e.kind] || '🎲') + ' ')); left.appendChild(who);
            left.appendChild(mk('span', 'text-slate-300 break-words', ' — ' + (hid ? 'ทอย' : e.what)));
            top.appendChild(left);
            top.appendChild(mk('span', 'text-base font-bold text-amber-400 shrink-0', e.total == null ? '' : String(e.total)));
            row.appendChild(top);
            const d20 = e.dice.length === 1 && e.dice[0].s === 20 ? e.dice[0].r : null;
            const detail = e.dice.length ? `${fmtDice(e.dice)}${e.mod ? ' ' + sg(e.mod) : ''}${e.total == null ? '' : ' = ' + e.total}${d20 === 20 ? ' 🎯 20 เต็ม!' : d20 === 1 ? ' 💥 1' : ''}` : '';
            const sub = mk('div', 'flex items-center justify-between gap-2 text-[10px] text-slate-400');
            sub.appendChild(mk('span', 'break-words', hid ? '' : detail));
            sub.appendChild(mk('span', 'shrink-0 text-slate-500', new Date(e.t).toLocaleTimeString('th-TH', { hour12: false })));
            row.appendChild(sub);
            if (e.note && !hid) row.appendChild(mk('div', 'text-[10px] text-slate-500 break-words', e.note));
            box.appendChild(row);
        }
        if (list.length > SHOW) box.appendChild(mk('p', 'text-[10px] text-slate-600 text-center py-2', `แสดง ${SHOW} รายการล่าสุด`));
    }
    function paintBtn() { if (btn) btn.textContent = unseen && !active ? `ประวัติทอย ●${unseen > 99 ? '99+' : unseen}` : 'ประวัติทอย'; }

    // ---------- ติดแท็บเข้าแถบซ้าย ----------
    function setup() {
        const aside = $('leftSidebar'), grid = $('tabBtnGrid');
        if (!aside || !grid || pane) return;
        btn = mk('button', 'flex-1 py-2 text-xs font-medium rounded-lg text-slate-400 hover:text-slate-200', 'ประวัติทอย'); btn.id = 'tabBtnRolls';
        btn.onclick = () => window.switchLeftTab('rolls');
        grid.insertAdjacentElement('afterend', btn);
        pane = mk('div', 'hidden flex-1 flex-col min-h-0'); pane.id = 'leftTabRolls';
        Object.assign(pane.style, { display: 'none', flexDirection: 'column', flex: '1 1 0%', minHeight: '0' });   // เลย์เอาต์หลักตั้งด้วยสไตล์ตรง ๆ ไม่พึ่งคลาสสำเร็จรูป จะเลื่อนดูได้แน่นอน
        const head = mk('div', 'flex items-center justify-between gap-2 px-3 py-2 border-b border-vtt-border');
        head.appendChild(mk('span', 'text-[11px] text-slate-400')).id = 'rollCount';
        const clr = mk('button', 'px-2.5 py-1 rounded-lg bg-rose-950 hover:bg-rose-900 border border-rose-800 text-rose-300 text-[11px] font-semibold', 'ล้างประวัติ'); clr.id = 'rollClear';
        clr.onclick = () => { if (!list.length) return; if (confirm('ล้างประวัติการทอยทั้งหมด?')) window.mapddRollClear(); };
        head.appendChild(clr); pane.appendChild(head);
        const box = mk('div', 'flex-1 overflow-y-auto p-2.5 space-y-1.5'); box.id = 'rollList'; Object.assign(box.style, { overflowY: 'auto', flex: '1 1 0%', minHeight: '0' }); pane.appendChild(box);
        aside.appendChild(pane);
        const orig = window.switchLeftTab;
        window.switchLeftTab = function (tab) {   // แท็บเดิมสลับกันเอง ที่นี่เติมแท็บที่สามเข้าไป
            if (typeof orig === 'function') orig.apply(this, arguments);
            active = tab === 'rolls';
            pane.classList.toggle('hidden', !active); pane.classList.toggle('flex', active); pane.style.display = active ? 'flex' : 'none';
            btn.className = active ? 'flex-1 py-2 text-xs font-semibold rounded-lg bg-vtt-card text-amber-400 shadow' : 'flex-1 py-2 text-xs font-medium rounded-lg text-slate-400 hover:text-slate-200';
            if (active) { unseen = 0; render(); }
            paintBtn();
        };
        render(); paintBtn();
    }
    setup();
})();
