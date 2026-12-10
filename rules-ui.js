/* rules-ui.js — หน้าแก้กฎและสูตรคำนวณ (ฝั่ง DM) เปิดจากเมนู "ตั้งค่า DM → ⚙️ กฎและสูตรคำนวณ"
   - เลือกพรีเซต (กฎของเรา / D&D 5e / ของที่บันทึกไว้) แก้ตัวเลข สูตร และความสามารถอัตโนมัติได้ แล้วกด "ใช้กฎนี้"
   - พรีเซตสำเร็จรูปแก้ตรง ๆ ไม่ได้ ระบบจะทำเป็นสำเนาให้เอง · ส่งออก/นำเข้าเป็นไฟล์ JSON เพื่อแชร์ได้
   - ทุกข้อความวาดด้วย textContent / value (ไม่ใช้ innerHTML) จึงไม่มีทางแทรก HTML จากพรีเซตที่นำเข้า */
(function () {
    'use strict';
    const R = window.mapddRules;
    if (!R) return;
    const KEYS = R.KEYS;
    let root = null, body = null, draft = null, loadedId = null, forked = false, dirty = false;
    const btns = {};

    function mk(tag, cls, text) { const el = document.createElement(tag); if (cls) el.className = cls; if (text != null) el.textContent = text; return el; }
    const toast = m => { if (typeof showToast === 'function') showToast(m); };
    const clone = o => JSON.parse(JSON.stringify(o));
    const INPUT = 'bg-vtt-bg border border-vtt-border rounded-lg px-2 py-1 text-xs text-white focus:outline-none focus:border-amber-500';
    const BTN = 'px-3 py-1.5 rounded-lg text-xs font-bold border ';
    const isBuiltin = id => R.BUILTIN_IDS.indexOf(id) >= 0;

    // ---------- โหลดพรีเซตเข้าแผงแก้ ----------
    function load(id) {
        const p = R.get(id) || R.get('ours');
        draft = p; loadedId = p.id; forked = false; dirty = false;
        render();
    }
    function touch() {   // เรียกทุกครั้งที่ผู้ใช้แก้อะไร
        dirty = true;
        if (isBuiltin(draft.id) && !forked) {   // ห้ามแก้ของสำเร็จรูปตรง ๆ → ทำสำเนาให้
            forked = true; draft.id = 'u-' + Date.now().toString(36); draft.name = (draft.name + ' (แก้ไข)').slice(0, 40);
            const n = body.querySelector('[data-f=name]'); if (n) n.value = draft.name;
            const note = body.querySelector('[data-f=forknote]'); if (note) note.classList.remove('hidden');
        }
        refresh();
    }

    // ---------- ตรวจสูตรและอัปเดตส่วนที่ต้องเปลี่ยนตามการพิมพ์ ----------
    function refresh() {
        const v = R.validate(draft);
        body.querySelectorAll('[data-err]').forEach(el => {
            const m = v.errors[el.dataset.err];
            el.textContent = m ? '⚠ ' + m : ''; el.classList.toggle('hidden', !m);
        });
        body.querySelectorAll('[data-fin]').forEach(el => {
            el.classList.toggle('border-rose-500', !!v.errors[el.dataset.fin]);
            el.classList.toggle('border-vtt-border', !v.errors[el.dataset.fin]);
        });
        const n = Object.keys(v.errors).length;
        const sum = body.querySelector('[data-f=summary]');
        if (sum) { sum.textContent = n ? '⚠ มี ' + n + ' จุดที่สูตรไม่ถูกต้อง (แก้ก่อนจึงจะใช้ได้)' : (dirty ? '✓ สูตรถูกต้อง · ยังไม่ได้บันทึก/ใช้' : '✓ สูตรถูกต้อง'); sum.className = 'text-[11px] font-semibold ' + (n ? 'text-rose-400' : 'text-emerald-400'); }
        ['apply', 'save'].forEach(k => { if (btns[k]) { btns[k].disabled = !!n; btns[k].classList.toggle('opacity-40', !!n); } });
        if (btns.del) { const can = !isBuiltin(loadedId) && !forked; btns.del.disabled = !can; btns.del.classList.toggle('opacity-40', !can); }
        const act = body.querySelector('[data-f=activeNote]');
        if (act) act.textContent = (R.activeId === draft.id && !dirty) ? '● กำลังใช้กฎนี้อยู่' : 'ใช้อยู่ตอนนี้: ' + R.activeName;
        renderPreview(v.ok);
    }
    function renderPreview(ok) {
        const box = body.querySelector('[data-f=preview]'); if (!box) return;
        box.textContent = '';
        if (!ok) { box.appendChild(mk('p', 'text-[11px] text-slate-500', 'แก้สูตรให้ถูกต้องก่อนจึงจะแสดงตัวอย่าง')); return; }
        const out = R.withPreset(draft, r => {
            const s = r.stat, rows1 = [1, 5, 8, 10, 12, 15, 18, 20, 30].filter(v => v >= s.min && v <= s.max)
                .map(v => [String(v), sg(r.bonus(v)), sg(r.check('STR', v)), sg(r.check('DEX', v))]);
            const st = k => { const o = {}; KEYS.forEach(x => { o[x] = s.def; }); o.CON = k; return o; };
            const rows2 = [1, 5, 10, 15, 20].filter(l => l <= r.levelMax).map(l => [String(l), String(r.hpMax(10, l, st(s.def))), String(r.hpMax(10, l, st(Math.min(s.max, s.def + 10)))), String(r.mpMax(0, l, st(s.def))), String(r.prof(l))]);
            const dex = { STR: s.def, DEX: Math.min(s.max, s.def + 10), CON: s.def, INT: s.def, WIS: s.def, CHA: s.def };
            return { rows1, rows2, ac1: r.ac(st(s.def), 1, 0, 0), ac2: r.ac(dex, 1, 0, 0), sd: s.def };
        });
        if (!out) return;
        const table = (heads, rows) => {
            const t = mk('table', 'w-full text-[11px] text-center border-collapse mb-2');
            const hr = mk('tr'); heads.forEach(h => hr.appendChild(mk('th', 'text-slate-400 font-semibold border-b border-vtt-border py-0.5 px-1', h))); t.appendChild(hr);
            rows.forEach(r => { const tr = mk('tr'); r.forEach((c, i) => tr.appendChild(mk('td', 'py-0.5 px-1 ' + (i ? 'text-amber-300' : 'text-slate-300'), c))); t.appendChild(tr); });
            return t;
        };
        box.appendChild(table(['ค่าสเตตัส', 'โบนัส', 'เช็ก STR', 'เช็ก DEX'], out.rows1));
        box.appendChild(table(['เลเวล', 'HP (ฐาน 10, CON ปกติ)', 'HP (CON +10)', 'MP (ฐาน 0)', 'ความชำนาญ'], out.rows2));
        box.appendChild(mk('p', 'text-[11px] text-slate-400', 'AC ตัวอย่าง (เลเวล 1, ไม่มีของ): DEX ' + out.sd + ' → ' + out.ac1 + ' · DEX ' + (out.sd + 10) + ' → ' + out.ac2));
    }
    const sg = n => (n >= 0 ? '+' : '') + n;

    // ---------- วาดแผงแก้ ----------
    function section(title, sub) {
        const s = mk('div', 'bg-vtt-card border border-vtt-border rounded-2xl p-3 space-y-2');
        s.appendChild(mk('h4', 'text-xs font-bold text-amber-400', title));
        if (sub) s.appendChild(mk('p', 'text-[10px] text-slate-500', sub));
        return s;
    }
    function numField(label, get, set, attrs) {
        const w = mk('label', 'flex flex-col gap-0.5 text-[10px] text-slate-400');
        w.appendChild(mk('span', '', label));
        const i = mk('input', INPUT + ' w-full text-center'); i.type = 'number'; i.value = get();
        if (attrs) Object.keys(attrs).forEach(k => i.setAttribute(k, attrs[k]));
        i.oninput = () => { set(Number(i.value)); touch(); };
        w.appendChild(i); return w;
    }
    function render() {
        body.textContent = '';
        const top = mk('div', 'space-y-2');
        // แถวเลือกพรีเซต
        const r1 = mk('div', 'flex flex-wrap items-center gap-2');
        const sel = mk('select', INPUT + ' flex-1 min-w-[10rem]'); sel.dataset.f = 'preset';
        R.list().forEach(p => { const o = mk('option', '', (p.id === R.activeId ? '● ' : '') + p.name + (p.builtin ? ' (สำเร็จรูป)' : '')); o.value = p.id; if (p.id === loadedId && !forked) o.selected = true; sel.appendChild(o); });
        sel.onchange = () => { if (dirty && !confirm('มีการแก้ที่ยังไม่ได้บันทึก ทิ้งการแก้ไขนี้?')) { sel.value = loadedId; return; } load(sel.value); };
        r1.appendChild(sel);
        const mkBtn = (key, label, cls, fn) => { const b = mk('button', BTN + cls, label); b.onclick = fn; btns[key] = b; r1.appendChild(b); return b; };
        mkBtn('apply', '✔ ใช้กฎนี้', 'bg-amber-500 text-slate-950 border-amber-500', applyRules);
        mkBtn('save', '💾 บันทึกพรีเซต', 'bg-vtt-bg text-slate-200 border-vtt-border', saveRules);
        mkBtn('copy', '⧉ ทำสำเนา', 'bg-vtt-bg text-slate-200 border-vtt-border', copyRules);
        mkBtn('del', '🗑 ลบ', 'bg-rose-950 text-rose-300 border-rose-800', delRules);
        top.appendChild(r1);
        const r2 = mk('div', 'flex flex-wrap items-center gap-2');
        const nm = mk('input', INPUT + ' flex-1 min-w-[10rem]'); nm.dataset.f = 'name'; nm.maxLength = 40; nm.value = draft.name; nm.placeholder = 'ชื่อพรีเซต';
        nm.oninput = () => { draft.name = nm.value; touch(); };
        r2.appendChild(nm);
        const b2 = (label, fn) => { const b = mk('button', BTN + 'bg-vtt-bg text-slate-300 border-vtt-border', label); b.onclick = fn; r2.appendChild(b); };
        b2('⬇ ส่งออก', exportRules);
        const fl = mk('input'); fl.type = 'file'; fl.accept = '.json,application/json'; fl.className = 'hidden';
        fl.onchange = () => { const f = fl.files && fl.files[0]; fl.value = ''; if (f) importRules(f); };
        b2('⬆ นำเข้า', () => fl.click()); r2.appendChild(fl);
        b2('🔄 คำนวณใหม่ทั้งกระดาน', recalcBoard);
        top.appendChild(r2);
        const dsc = mk('textarea', INPUT + ' w-full'); dsc.rows = 2; dsc.maxLength = 400; dsc.value = draft.desc || ''; dsc.placeholder = 'คำอธิบายพรีเซต';
        dsc.oninput = () => { draft.desc = dsc.value; touch(); };
        top.appendChild(dsc);
        const st = mk('div', 'flex flex-wrap items-center justify-between gap-2');
        st.appendChild(mk('span', 'text-[11px] text-slate-400')).dataset.f = 'activeNote';
        st.appendChild(mk('span', 'text-[11px]')).dataset.f = 'summary';
        top.appendChild(st);
        top.appendChild(mk('p', 'hidden text-[11px] text-sky-300 bg-sky-500/10 border border-sky-500/30 rounded-lg px-2 py-1', 'พรีเซตสำเร็จรูปแก้ตรง ๆ ไม่ได้ — ระบบทำเป็นสำเนาให้แล้ว กด "บันทึกพรีเซต" หรือ "ใช้กฎนี้" เพื่อเก็บ')).dataset.f = 'forknote';
        if (forked) top.lastChild.classList.remove('hidden');
        body.appendChild(top);

        // 1) ค่าพื้นฐาน
        const s1 = section('1) ค่าพื้นฐาน', 'ช่วงค่าสเตตัส ลูกเต๋าที่ใช้เช็ก เลเวลสูงสุด และค่าต่ำสุดของ AC/DEF');
        const g1 = mk('div', 'grid grid-cols-3 sm:grid-cols-6 gap-2');
        g1.appendChild(numField('สเตตัสเริ่มต้น', () => draft.stat.def, v => { draft.stat.def = v; }));
        g1.appendChild(numField('สเตตัสต่ำสุด', () => draft.stat.min, v => { draft.stat.min = v; }));
        g1.appendChild(numField('สเตตัสสูงสุด', () => draft.stat.max, v => { draft.stat.max = v; }));
        g1.appendChild(numField('เลเวลสูงสุด', () => draft.levelMax, v => { draft.levelMax = v; }));
        g1.appendChild(numField('AC ต่ำสุด', () => draft.acMin, v => { draft.acMin = v; }));
        g1.appendChild(numField('DEF ต่ำสุด', () => draft.defMin, v => { draft.defMin = v; }));
        s1.appendChild(g1);
        const sd = mk('label', 'flex items-center gap-2 text-[11px] text-slate-400'); sd.appendChild(mk('span', '', 'ลูกเต๋าที่ใช้ทอยเช็ก: d'));
        const ss = mk('select', INPUT); [4, 6, 8, 10, 12, 20].forEach(n => { const o = mk('option', '', String(n)); o.value = n; if (n === draft.checkSides) o.selected = true; ss.appendChild(o); });
        ss.onchange = () => { draft.checkSides = Number(ss.value); touch(); }; sd.appendChild(ss); s1.appendChild(sd);
        const dv = mk('div', 'grid grid-cols-6 gap-2');
        KEYS.forEach(k => dv.appendChild(numField('ตัวหาร ' + k, () => draft.div[k], v => { draft.div[k] = v; }, { step: '0.5', min: '0.5' })));
        s1.appendChild(mk('p', 'text-[10px] text-slate-500', 'ตัวหารของแต่ละสเตตัส (ตัวแปร div ในสูตร "ค่าเช็กสเตตัส")')); s1.appendChild(dv);
        body.appendChild(s1);

        // 2) ค่าคงที่
        const s2 = section('2) ค่าคงที่ของฉัน', 'ตั้งชื่อตัวเลขไว้ใช้ซ้ำในสูตร เช่น hitDie = 5 แล้วเขียน hitDie + bCON ในสูตร (ชื่อขึ้นต้นด้วยตัวอักษรเล็ก a-z)');
        const cl = mk('div', 'space-y-1');
        Object.keys(draft.consts).forEach(name => {
            const row = mk('div', 'flex items-center gap-2');
            const n = mk('input', INPUT + ' w-32 font-mono'); n.value = name; n.maxLength = 16; n.dataset.fin = 'const:' + name;
            const v = mk('input', INPUT + ' w-24 text-center'); v.type = 'number'; v.value = draft.consts[name];
            n.onchange = () => { const nn = n.value.trim(); if (nn === name) return; const val = draft.consts[name]; delete draft.consts[name]; if (nn) draft.consts[nn] = val; touch(); render(); };
            v.oninput = () => { draft.consts[name] = Number(v.value); touch(); };
            const x = mk('button', 'text-slate-500 hover:text-rose-400 px-1', '✕'); x.onclick = () => { delete draft.consts[name]; touch(); render(); };
            row.appendChild(n); row.appendChild(v); row.appendChild(x);
            const er = mk('span', 'text-[10px] text-rose-400 hidden'); er.dataset.err = 'const:' + name; row.appendChild(er);
            cl.appendChild(row);
        });
        s2.appendChild(cl);
        const add = mk('button', BTN + 'bg-vtt-bg text-slate-300 border-vtt-border', '+ เพิ่มค่าคงที่');
        add.onclick = () => { if (Object.keys(draft.consts).length >= 20) return toast('เพิ่มได้สูงสุด 20 ค่า'); let i = 1; while (draft.consts['k' + i] != null) i++; draft.consts['k' + i] = 0; touch(); render(); };
        s2.appendChild(add); body.appendChild(s2);

        // 3) สูตร
        const s3 = section('3) สูตรคำนวณ', 'ใช้ + − * / % ( ) เปรียบเทียบ < <= > >= == != , && || ! , เงื่อนไข ก ? ข : ค และฟังก์ชัน floor ceil round trunc abs sign min max clamp');
        s3.appendChild(mk('p', 'text-[10px] text-slate-500', 'ตัวแปรหลัก: STR…CHA = ค่าสเตตัส · bSTR…bCHA = โบนัสสเตตัส · cSTR…cCHA = ค่าเช็ก · lv = เลเวล · prof = โบนัสความชำนาญ (ตัวแปรเพิ่มของแต่ละสูตรดูใต้ช่อง)'));
        R.FORMULA_ORDER.forEach(name => {
            const def = R.FDEF[name], w = mk('div', 'space-y-0.5');
            w.appendChild(mk('div', 'text-[11px] font-semibold text-slate-200', def.th));
            const i = mk('input', INPUT + ' w-full font-mono'); i.value = draft.formulas[name]; i.maxLength = 300; i.spellcheck = false; i.dataset.fin = name;
            i.oninput = () => { draft.formulas[name] = i.value; touch(); };
            w.appendChild(i);
            const sub = (def.hint ? def.hint + ' · ' : '') + 'ตัวแปรเฉพาะ: ' + def.vars.filter(x => ['v', 'div', 'l', 'gear', 'mod', 'auto', 'lv'].indexOf(x) >= 0 && (name !== 'prof' || x === 'lv')).join(' ');
            w.appendChild(mk('div', 'text-[10px] text-slate-500', sub));
            const er = mk('div', 'text-[10px] text-rose-400 hidden'); er.dataset.err = name; w.appendChild(er);
            s3.appendChild(w);
        });
        body.appendChild(s3);

        // 4) ความสามารถอัตโนมัติ
        const s4 = section('4) ความสามารถ / ดีบัฟอัตโนมัติจากสเตตัส', 'เงื่อนไขใช้ v = ค่าสเตตัสนั้น (และ lv) เช่น v >= 15 · ชนิด "ความสามารถ" แสดงสีเขียว, "ดีบัฟ" แสดงสีแดง');
        KEYS.forEach(k => {
            const det = mk('details', 'bg-vtt-bg border border-vtt-border rounded-xl p-2');
            det.appendChild(mk('summary', 'text-xs font-bold text-slate-200 cursor-pointer', k + '  (' + draft.traits[k].length + ' รายการ)'));
            const list = mk('div', 'space-y-2 mt-2');
            draft.traits[k].forEach((tr, i) => {
                const row = mk('div', 'border border-vtt-border rounded-lg p-2 space-y-1');
                const l1 = mk('div', 'flex items-center gap-2');
                const kind = mk('select', INPUT); [['ab', 'ความสามารถ'], ['buff', 'ดีบัฟ']].forEach(([v, t]) => { const o = mk('option', '', t); o.value = v; if (tr.kind === v) o.selected = true; kind.appendChild(o); });
                kind.onchange = () => { tr.kind = kind.value; touch(); };
                const when = mk('input', INPUT + ' flex-1 font-mono'); when.value = tr.when; when.maxLength = 120; when.placeholder = 'เงื่อนไข เช่น v >= 15'; when.dataset.fin = 'trait:' + k + ':' + i;
                when.oninput = () => { tr.when = when.value; touch(); };
                const x = mk('button', 'text-slate-500 hover:text-rose-400 px-1', '✕'); x.onclick = () => { draft.traits[k].splice(i, 1); touch(); render(); };
                l1.appendChild(kind); l1.appendChild(when); l1.appendChild(x); row.appendChild(l1);
                const ti = mk('input', INPUT + ' w-full'); ti.value = tr.t; ti.maxLength = 80; ti.placeholder = 'ชื่อความสามารถ'; ti.oninput = () => { tr.t = ti.value; touch(); };
                const de = mk('textarea', INPUT + ' w-full'); de.rows = 2; de.maxLength = 300; de.value = tr.d; de.placeholder = 'คำอธิบาย'; de.oninput = () => { tr.d = de.value; touch(); };
                row.appendChild(ti); row.appendChild(de);
                const er = mk('div', 'text-[10px] text-rose-400 hidden'); er.dataset.err = 'trait:' + k + ':' + i; row.appendChild(er);
                list.appendChild(row);
            });
            det.appendChild(list);
            const a = mk('button', BTN + 'mt-2 bg-vtt-card text-slate-300 border-vtt-border', '+ เพิ่มรายการของ ' + k);
            a.onclick = () => { if (draft.traits[k].length >= 8) return toast('เพิ่มได้สูงสุด 8 รายการต่อสเตตัส'); draft.traits[k].push({ id: 't' + Date.now().toString(36).slice(-6), kind: 'ab', when: 'v >= 15', t: '', d: '' }); touch(); render(); body.querySelectorAll('details')[KEYS.indexOf(k)].open = true; };
            det.appendChild(a); s4.appendChild(det);
        });
        body.appendChild(s4);

        // 5) ตัวอย่าง
        const s5 = section('5) ตัวอย่างผลลัพธ์ (คำนวณสดจากสูตรด้านบน)');
        s5.appendChild(mk('div', '')).dataset.f = 'preview';
        body.appendChild(s5);
        refresh();
    }

    // ---------- ปุ่มต่าง ๆ ----------
    function persistDraft() {
        const v = R.validate(draft); if (!v.ok) { toast('สูตรยังไม่ถูกต้อง'); return null; }
        const id = R.saveCustom(draft);
        if (!id) toast('บันทึกไม่ได้ (พรีเซตของคุณเต็ม 30 ชุด)');
        return id;
    }
    function applyRules() {
        const id = (!forked && !dirty && isBuiltin(draft.id)) ? draft.id : persistDraft(); if (!id) return;
        if (R.select(id)) { toast('ใช้กฎ "' + R.activeName + '" แล้ว · ผู้เล่นในห้องจะได้รับกฎใหม่อัตโนมัติ'); load(id); }
    }
    function saveRules() { const id = persistDraft(); if (id) { toast('บันทึกพรีเซต "' + draft.name + '" แล้ว'); load(id); } }
    function copyRules() { draft = clone(draft); draft.id = 'u-' + Date.now().toString(36); draft.name = (draft.name.replace(/ \(สำเนา\)$/, '') + ' (สำเนา)').slice(0, 40); forked = true; dirty = true; render(); }
    function delRules() {
        if (isBuiltin(loadedId) || forked) return;
        if (!confirm('ลบพรีเซต "' + draft.name + '" ?')) return;
        R.remove(loadedId); toast('ลบพรีเซตแล้ว'); load(R.activeId);
    }
    function exportRules() {
        const v = R.validate(draft); if (!v.ok) return toast('สูตรยังไม่ถูกต้อง ส่งออกไม่ได้');
        const blob = new Blob([R.exportText(v.preset)], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
        a.download = 'dnd_rules_' + (v.preset.name.replace(/[^A-Za-z0-9ก-๙_-]+/g, '_').slice(0, 30) || 'preset') + '.json';
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }
    function importRules(file) {
        if (file.size > 200000) return toast('ไฟล์ใหญ่เกินไป (เกิน 200 KB)');
        const fr = new FileReader();
        fr.onload = () => { const r = R.importText(String(fr.result || '')); if (!r.ok) return toast(r.msg); toast('นำเข้าพรีเซต "' + r.name + '" แล้ว (ยังไม่ได้เปิดใช้)'); load(r.id); };
        fr.readAsText(file);
    }
    function recalcBoard() {
        if (!confirm('คำนวณ HP/MP สูงสุดของทุกหมุดใหม่ตามกฎที่ใช้อยู่ตอนนี้ (' + R.activeName + ')?\n\nหมายเหตุ: ค่าสเตตัสของหมุดจะไม่ถูกแปลง (เช่น เปลี่ยนจากฐาน 5 เป็นฐาน 10 ต้องแก้ค่าสเตตัสเอง) · HP/MP ปัจจุบันปรับตามส่วนต่าง')) return;
        const n = R.recalcBoard(); toast('คำนวณใหม่แล้ว ' + n + ' หมุด');
    }

    // ---------- ตัวแผง ----------
    function build() {
        if (root) return;
        root = mk('div', 'hidden fixed inset-0 flex items-center justify-center p-3'); root.style.zIndex = '120'; root.style.background = 'rgba(2,6,23,.75)';
        const panel = mk('div', 'w-full max-w-3xl max-h-[92vh] flex flex-col bg-vtt-panel border border-vtt-border rounded-2xl shadow-2xl');
        panel.style.background = '#0f172a';
        const head = mk('div', 'flex items-center justify-between px-4 py-3 border-b border-vtt-border');
        head.appendChild(mk('h3', 'text-sm font-bold text-amber-400', '⚙️ กฎและสูตรคำนวณ'));
        const close = mk('button', 'px-2 py-1 rounded-lg bg-vtt-card border border-vtt-border text-slate-300 text-xs', '✕ ปิด');
        close.onclick = closePanel; head.appendChild(close); panel.appendChild(head);
        body = mk('div', 'flex-1 overflow-y-auto p-3 space-y-3'); panel.appendChild(body);
        root.appendChild(panel);
        root.addEventListener('mousedown', e => { if (e.target === root) closePanel(); });
        document.body.appendChild(root);
        window.addEventListener('keydown', e => { if (e.key === 'Escape' && root && !root.classList.contains('hidden')) closePanel(); });
    }
    function closePanel() {
        if (dirty && !confirm('มีการแก้ที่ยังไม่ได้บันทึก ปิดโดยทิ้งการแก้ไข?')) return;
        root.classList.add('hidden');
    }
    window.mapddRulesOpen = function () { build(); load(R.activeId); root.classList.remove('hidden'); };
})();
