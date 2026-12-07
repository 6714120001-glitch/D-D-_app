/* js/features/companion-ext.js — ข้อมูลและสูตรจาก D&D Companion (โหลดก่อน ui-layout.js)
   สูตรทั้งหมดตรงกับแอป Companion (หา AC/DEF/ดาเมจ/โบนัสเช็ก/สเตตัสอัตโนมัติ) เพื่อให้ตัวเลขตรงกันทั้งสองแอป
   ข้อมูลเก็บที่ t.cx = { eq, ab, mg, bag, buff, gold, acMod, defMod, extra }  (รายการเป็นรูปแบบเดียวกับไฟล์ JSON ของแอปคู่หู)
     รายการ: { a:ชื่อ, b:คำอธิบาย, c:MP, d:[จำนวนลูกเต๋า,จำนวนหน้า], u:"" | "hp" | "mp" | "check", ck:"STR".."CHA", q:จำนวน(กระเป๋า) }
   - AC  = max(1, 10 + ค่าเช็ก DEX + AC จากข้อความ(AC|DC) + acMod)
   - DEF = max(0, DEF จากข้อความ(DEF|เกราะ) + DEF จากสเตตัส + defMod)
   - ข้อความโบนัสต้องมีเครื่องหมาย + หรือ - นำหน้าตัวเลข เช่น "AC +2" "ดาเมจ -1" "STR +2" (สแกนจากอุปกรณ์ ความสามารถ บัฟ)
   - ทอยเต๋าด้วยการส่งเหตุการณ์ 'mapdd:roll' ให้ dice-roller.js (ถ้าไม่มีไฟล์นั้นก็ทำงานต่อทันทีโดยไม่มีแอนิเมชัน) */
(function () {
    'use strict';
    const KEYS = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
    const CHK = { STR: 4, DEX: 3, CON: 3, INT: 4, WIS: 3, CHA: 3 };
    const LISTS = ['eq', 'ab', 'mg', 'bag', 'buff'];
    const SIDES = [4, 6, 8, 10, 12, 20];
    const LABEL = { eq: '🗡️ อุปกรณ์ / อาวุธ', ab: '✨ ความสามารถ', mg: '🔮 เวทมนตร์', bag: '🎒 กระเป๋า', buff: '🌀 บัฟ / ดีบัฟ' };
    const COLOR = { eq: 'text-amber-300', ab: 'text-purple-300', mg: 'text-sky-300', bag: 'text-emerald-300', buff: 'text-pink-300' };
    const tokById = id => state.tokens.find(t => t.id === id);
    const jc = v => JSON.parse(JSON.stringify(v));
    const objs = a => (Array.isArray(a) ? a : []).filter(x => x && typeof x === 'object');
    const nameOf = it => String(it.a ?? it.name ?? '?');
    const descOf = it => String(it.b ?? it.desc ?? '');
    const sg = n => (n >= 0 ? '+' : '') + n;
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const toMod = v => clamp(Math.round(Number(v)) || 0, -20, 50);
    let rnd = Math.random, useDef = true, rolling = false;
    const lastRoll = {};   // ผลทอยล่าสุดต่อหมุด (ไม่บันทึก)

    // ---------- สเตตัส (ค่าเริ่มต้น 5 เหมือน Companion) ----------
    const statVal = (t, k) => { const v = t.hr && t.hr.st && t.hr.st[k]; const n = v == null ? 5 : Number(v); return Number.isFinite(n) ? n : 5; };
    const bn = (t, k) => Math.floor(Math.max(0, statVal(t, k) - 5) / 3);
    const ck = (t, k) => { const v = statVal(t, k); return Math.floor(v / CHK[k]) + (v < 6 ? -1 : 0); };

        const AUTO_RULES={
     STR:{
      crit:{t:"กล้ามเนื้ออ่อนแรงเฉียบพลัน",d:"ถืออาวุธหนักไม่ได้ แม้แต่เปิดฝาขวดยายังต้องให้เพื่อนช่วย (ดาเมจกายภาพ -3, ทอย STR เสียเปรียบ)",dmg:-3},
      weak:{t:"แรงน้อยแบกไม่ไหว",d:"แบกของหนักไม่ได้ เหนื่อยเวลาออกแรง (ดาเมจกายภาพ -1)",dmg:-1},
      ab15:{t:"ทลายภูผา (Titan Grip)",d:"ถืออาวุธสองมือด้วยมือเดียวได้ + ดาเมจกายภาพ +3",dmg:3},
      ab30:{t:"[Ultimate] ผ่าปฐพีทลายฟ้า",d:"(ใช้ได้ 1 ครั้งต่อการต่อสู้) ฟาดโจมตีรุนแรง 2 เท่า + ทำลายเกราะเป้าหมายทันที"}
     },
     DEX:{
      crit:{t:"สะดุดยอดหญ้า",d:"เดินเฉยๆ ก็หกล้ม ทอย DEX ทีไรมีโอกาสทำอาวุธหลุดมือ (DEF -2, ล้มลุกคลุกคลาน)"},
      weak:{t:"มือไม้เก้งก้าง",d:"หยิบจับของช้า แอบย่องมีเสียงดัง (ทอยซ่อนตัว/หลบหลีก -1)"},
      ab15:{t:"พริบตาเดียว (Phantom Step)",d:"หลบหลีกการโจมตีอัตโนมัติ 1 ครั้งต่อการต่อสู้ + เริ่มเทิร์นก่อนเสมอ"},
      ab30:{t:"[Ultimate] เงาไร้ตัวตน",d:"(ใช้ได้ 1 ครั้งต่อการต่อสู้) โจมตีต่อเนื่อง 2 ครั้งในเทิร์นนี้ + หลบหลีกอัตโนมัติจนจบเทิร์น"}
     },
     CON:{
      crit:{t:"ภูมิแพ้ลมหายใจ",d:"โดนลมพัดก็เป็นหวัด กินอะไรก็ท้องเสีย (โดนดาเมจแรงขึ้น +2)"},
      weak:{t:"ขี้โรคเหนื่อยง่าย",d:"วิ่งไกลหรืออดนอนไม่ได้ ต้องพักบ่อยกว่าเพื่อน (ฟื้น HP จากไอเทม -1)"},
      ab15:{t:"กายาเหล็กไหล (Iron Body)",d:"ลดดาเมจที่ได้รับ 2 หน่วยทุกครั้ง + ต้านทานพิษสมบูรณ์"},
      ab30:{t:"[Ultimate] ปาฏิหาริย์แห่งชีวิต",d:"(ใช้ได้ 1 ครั้งต่อการต่อสู้) เมื่อ HP เหลือ 0 จะฟื้นคืนชีพทันทีที่ HP 15 หน่วย"}
     },
     INT:{
      crit:{t:"สมองไหล (Smooth Brain)",d:"ลืมแม้กระทั่งชื่อตัวเอง อ่านป้ายไม่ออก โดนหลอกง่ายสุดๆ (ร่ายเวทไม่ได้, ทอย INT -3)"},
      weak:{t:"หัวช้าคิดนาน",d:"อ่านหนังสือหรือแก้ปริศนาช้า คิดเลขไม่ค่อยออก (ทอยวิเคราะห์ -1)"},
      ab15:{t:"ปราชญ์รอบรู้ (Arcane Mind)",d:"ร่ายเวทลดใช้ MP ลง 2 หน่วย (ขั้นต่ำ 1 MP) + วิเคราะห์จุดอ่อนศัตรูทันที"},
      ab30:{t:"[Ultimate] ปลดปล่อยขีดจำกัดเวท",d:"(ใช้ได้ 1 ครั้งต่อการต่อสู้) ร่ายเวท 1 ครั้งในเทิร์นนี้โดยไม่เสีย MP และความแรงเพิ่ม +2 ลูกเต๋า"}
     },
     WIS:{
      crit:{t:"หลงทิศระดับตำนาน",d:"เดินตรงไปข้างหน้ายังโผล่หลังวง ศัตรูมายืนจ่อหน้ายังไม่รู้ตัว (มองไม่เห็นกับดักเลย)"},
      weak:{t:"เหม่อลอยไม่ทันคน",d:"ไม่ค่อยสังเกตสิ่งรอบตัว มักถูกเซอร์ไพรส์ก่อนเสมอ (ทอยสังเกต -1)"},
      ab15:{t:"เนตรหยั่งรู้ (True Sight)",d:"มองเห็นกับดักและสิ่งล่องหน + ไม่มีวันโดนลอบโจมตี"},
      ab30:{t:"[Ultimate] เนตรเทพหยั่งรู้ฟ้าดิน",d:"(ใช้ได้ 1 ครั้งต่อการต่อสู้) อ่านการเคลื่อนไหวศัตรูขาดลอย ทำให้เพื่อนทั้งปาร์ตี้หลบหลีกได้ 100% ในเทิร์นนี้"}
     },
     CHA:{
      crit:{t:"หน้าตาเหมือนคนร้าย",d:"แค่ยิ้มชาวบ้านก็แจ้งทหารจับ คุยกับใครก็มีเรื่องทะเลาะ (เจรจาล้มเหลวอัตโนมัติ)"},
      weak:{t:"พูดไม่เข้าหูคน",d:"พูดตรงเกินไปหรือขี้อาย ทำให้ต่อรองราคาหรือขอความช่วยเหลือยาก (ทอยเจรจา -1)"},
      ab15:{t:"ราชันย์ผู้บัญชา (Sovereign Aura)",d:"เจรจาสำเร็จง่ายขึ้นมาก + ปลุกใจเพื่อนทั้งปาร์ตี้ให้ตีแรงขึ้น"},
      ab30:{t:"[Ultimate] วาจาประกาศิต",d:"(ใช้ได้ 1 ครั้งต่อการต่อสู้) สั่งศัตรูระดับลูกน้องให้ยอมจำนนหรือแปรพักตร์ 1 เทิร์น + ฟื้นกำลังใจเพื่อนทั้งทีม"}
     }
    };
    function getAutoTraits(t) {
        const ab = [], buff = [];
        KEYS.forEach(k => {
            const v = statVal(t, k), r = AUTO_RULES[k];
            if (v <= 0) buff.push({ k, lv: 'crit', ...r.crit });
            else if (v < 5) buff.push({ k, lv: 'weak', ...r.weak });
            if (v >= 15) ab.push({ k, lv: 'ab15', ...r.ab15 });
            if (v >= 30) ab.push({ k, lv: 'ab30', ...r.ab30 });
        });
        return { ab, buff };
    }

    // ---------- สแกนโบนัสจากข้อความ (ตรงกับ Companion) ----------
    function scanTagParts(cx, pattern) {
        const parts = [];
        const cats = [{ k: 'eq', n: 'อุปกรณ์' }, { k: 'ab', n: 'สกิล' }, { k: 'buff', n: 'Buff' }];
        const rx = new RegExp(`(?:^|[^A-Za-zก-๙0-9])(?:${pattern})\\s*([+-]\\s*\\d+)`, 'gi');
        cats.forEach(({ k, n }) => {
            (cx[k] || []).forEach(it => {
                const txt = `${it.a ?? it.name ?? ''} ${it.b ?? it.desc ?? ''}`;
                let m;
                rx.lastIndex = 0;
                while ((m = rx.exec(txt)) !== null) {
                    const val = parseInt(m[1].replace(/\s+/g, ''), 10);
                    if (val) parts.push({ cat: n, name: it.a ?? it.name ?? n, val });
                }
            });
        });
        return parts;
    }
    const sumParts = arr => arr.reduce((a, x) => a + x.val, 0);
    function checkDetail(t, k, cx) {
        const base = ck(t, k), tagParts = scanTagParts(cx, `${k}|เช็ก|CHECK`), tagSum = sumParts(tagParts);
        return { total: base + tagSum, base, tagSum, tagParts };
    }
    function physDmgBonus(t, cx) {
        const stPart = bn(t, 'STR') + bn(t, 'DEX'), str = statVal(t, 'STR');
        let autoPart = 0;
        if (str <= 0) autoPart = -3; else if (str < 5) autoPart = -1;
        if (str >= 15) autoPart += 3;
        const tagParts = scanTagParts(cx, 'DMG|ดาเมจ|โจมตี'), tagSum = sumParts(tagParts);
        return { total: stPart + autoPart + tagSum, stPart, autoPart, tagSum, tagParts };
    }
    function rawCombat(t, cx, acMod, defMod) {
        const dexCk = ck(t, 'DEX');
        const acParts = scanTagParts(cx, 'AC|DC'), gearAc = sumParts(acParts);
        const ac = Math.max(1, 10 + dexCk + gearAc + acMod);
        const defParts = scanTagParts(cx, 'DEF|เกราะ'), gearDef = sumParts(defParts);
        let autoDef = 0;
        if (statVal(t, 'CON') >= 15) autoDef += 2;
        if (statVal(t, 'DEX') <= 0) autoDef -= 2;
        const def = Math.max(0, gearDef + autoDef + defMod);
        const pd = physDmgBonus(t, cx);
        return { ac, dexCk, gearAc, acParts, acMod, def, gearDef, defParts, autoDef, defMod, physDmg: pd.total, pd };
    }

    // ---------- ข้อมูลเสริมของหมุด ----------
    function ensureCx(t) {
        let c = t.cx;
        if (!c || typeof c !== 'object') {
            c = { eq: [], ab: [], mg: [], bag: [], buff: [], gold: 0, extra: {} };
            (t.skills || []).forEach(s => {   // ย้ายสกิล/ไอเทมแบบเก่าเข้ามาครั้งเดียว
                const o = { a: s.name, b: s.desc || '' };
                if (Number(s.mpCost) > 0) { o.c = Number(s.mpCost); c.mg.push(o); } else c.ab.push(o);
            });
            (t.inventory || []).forEach(i => {
                const o = { a: i.name, q: i.qty || 1 };
                if (Number(i.healHp)) { o.u = 'hp'; o.healHp = Number(i.healHp); }
                else if (Number(i.healMp)) { o.u = 'mp'; o.healMp = Number(i.healMp); }
                c.bag.push(o);
            });
            t.skills = []; t.inventory = [];
            t.cx = c;
        }
        LISTS.forEach(l => { c[l] = objs(c[l]); });
        c.gold = clamp(Math.round(Number(c.gold)) || 0, 0, 9999999);
        if (!c.extra || typeof c.extra !== 'object') c.extra = {};
        delete c.autoTraits;   // คำนวณใหม่จากสเตตัสเสมอ เหมือน Companion
        // acMod/defMod: undefined = ข้อมูลเก่า (คงค่า AC เดิมไว้) · null = มาจากไฟล์ที่มีแต่ ac/def รวม (ย้อนคำนวณแบบ Companion)
        if (c.acMod === undefined) {
            const base = t.baseAc != null ? Number(t.baseAc) : (Number(t.ac) || 12);
            c.acMod = toMod(base - 10 - ck(t, 'DEX'));
        } else if (c.acMod === null) {
            const f = Number(c._acFile);
            c.acMod = Number.isFinite(f) ? toMod(f - rawCombat(t, c, 0, 0).ac) : 0;
        } else c.acMod = toMod(c.acMod);
        if (c.defMod === undefined) c.defMod = toMod(c.def);
        else if (c.defMod === null) {
            const f = Number(c._defFile);
            c.defMod = Number.isFinite(f) ? toMod(f - rawCombat(t, c, 0, 0).def) : 0;
        } else c.defMod = toMod(c.defMod);
        delete c._acFile; delete c._defFile; delete c.def;
        return c;
    }
    window.mapddEnsureCx = ensureCx;
    function calc(t) { const c = ensureCx(t); return rawCombat(t, c, c.acMod, c.defMod); }
    function syncAc(t) { const ac = calc(t).ac; t.ac = ac; t.baseAc = ac; }

    // ---------- ลูกเต๋า ----------
    function parseD(d) {
        if (!Array.isArray(d)) return null;
        const n = Math.min(99, Math.floor(Number(d[0]) || 0)), s = Math.min(1000, Math.floor(Number(d[1]) || 0));
        return n >= 1 && s >= 1 ? { n, s } : null;
    }
    function roll(p) {
        const rolls = []; let sum = 0;
        for (let i = 0; i < p.n; i++) { const r = 1 + Math.floor(rnd() * p.s); rolls.push(r); sum += r; }
        return { n: p.n, s: p.s, rolls, sum };
    }
    const fmtRoll = r => `${r.n}d${r.s} (${r.rolls.join('+')})`;
    const diceOf = r => r.rolls.map(x => ({ s: r.s, r: x }));
    const logRoll = (t, what, kind, dice, mod, total) => {   // บันทึกลงประวัติทอย (roll-history.js) ถ้ามี
        try { if (window.mapddRollLog) window.mapddRollLog({ tid: t.id, who: t.name, faction: t.faction || 'player', color: t.color, what, kind, dice, mod, total }); } catch (e) { }
    };
    const finish = (t, text) => { lastRoll[t.id] = text; showToast(text); saveToLocalStorage(); renderAll(); };
    function playDice(dice, label, text, commit) {   // ส่งให้ dice-roller.js เล่นแอนิเมชัน แล้วค่อยบันทึกผล (ไม่มีไฟล์นั้น = บันทึกทันที)
        let fired = false, tm = 0;
        const once = () => { if (fired) return; fired = true; rolling = false; clearTimeout(tm); try { commit(); } catch (e) { console.error(e); } };
        rolling = true; tm = setTimeout(once, 7000);
        const detail = { dice, label, text, done: once, handled: false };
        try { window.dispatchEvent(new CustomEvent('mapdd:roll', { detail })); } catch (e) { }
        if (!detail.handled) once();
    }

    // ---------- กดใช้ (ตรงกับ useItem ของ Companion) ----------
    window.mapddCxUse = function (id, list, idx) {
        const t = tokById(id); if (!t) return;
        const cx = ensureCx(t), it = (cx[list] || [])[idx]; if (!it) return;
        if (list === 'buff') return showToast('บัฟ/ดีบัฟไม่ต้องกดใช้ — ค่าถูกรวมให้อัตโนมัติ');
        const name = nameOf(it), cost = Math.max(0, Number(it.c) || 0), u = it.u || '', p = parseD(it.d);
        if (!p) return showToast(`"${name}" ไม่มีลูกเต๋า (d) ให้ทอย`);
        if (cost > 0 && (Number(t.mp) || 0) < cost) return showToast(`MP ไม่พอ (ต้องใช้ ${cost} แต่มี ${Number(t.mp) || 0})`);
        const qk = it.q != null ? 'q' : (it.qty != null ? 'qty' : 'q');
        if (list === 'bag' && !((Number(it[qk] ?? 1)) > 0)) return showToast(`${name} หมดแล้ว`);
        if (rolling) return showToast('กำลังทอยอยู่ รอสักครู่ (แตะที่ใดก็ได้เพื่อข้ามแอนิเมชัน)');

        const r = roll(p);
        const spend = () => {
            if (list === 'bag') it[qk] = Math.max(0, (Number(it[qk] ?? 1) || 1) - 1);
            if (cost > 0) t.mp = (Number(t.mp) || 0) - cost;
        };
        const mpNote = () => (cost > 0 ? ` · หัก MP ${cost} (เหลือ ${t.mp})` : '');
        let commit, short;
        if (u === 'hp' || u === 'mp') {
            const penalty = (u === 'hp' && statVal(t, 'CON') > 0 && statVal(t, 'CON') < 5) ? -1 : 0;   // ขี้โรค: ฟื้น HP จากไอเทม −1
            const heal = Math.max(0, r.sum + penalty);
            short = `ฟื้น ${u.toUpperCase()} +${heal}`;
            commit = () => {
                spend();
                const cap = u === 'hp' ? t.maxHp : t.maxMp, old = Number(t[u]) || 0;
                t[u] = Math.min(Number(cap) || 0, old + heal);
                logRoll(t, `${name} (${u === 'hp' ? 'ฟื้น HP' : 'ฟื้น MP'})`, 'heal', diceOf(r), penalty, heal);
                finish(t, `${t.name} ใช้ ${name}: ทอย ${fmtRoll(r)}${penalty ? ` (${penalty} ขี้โรค)` : ''} → ฟื้น ${u.toUpperCase()} +${t[u] - old} (${t[u]}/${cap})${mpNote()}`);
            };
        } else if (u === 'check') {
            const stat = KEYS.includes(it.ck) ? it.ck : 'DEX', cd = checkDetail(t, stat, cx), total = r.sum + cd.total;
            short = `เช็ก ${stat} ${total}`;
            commit = () => { spend(); logRoll(t, `${name} (เช็ก ${stat})`, 'check', diceOf(r), cd.total, total); finish(t, `${t.name} ใช้ ${name}: เช็ก ${stat} ${fmtRoll(r)} ${sg(cd.total)}${cd.tagSum ? ` (ฐาน ${sg(cd.base)} บัฟ ${sg(cd.tagSum)})` : ''} = ${total}${mpNote()}`); };
        } else {
            const pd = physDmgBonus(t, cx), b = list === 'mg' ? pd.tagSum : pd.total;   // เวทไม่บวกโบนัสดาเมจกายภาพ (เอาเฉพาะโบนัสจากสกิล/บัฟ)
            short = `ดาเมจ ${r.sum + b}`;
            commit = () => { spend(); logRoll(t, `${name} (${list === 'mg' ? 'เวท' : 'โจมตี'})`, 'attack', diceOf(r), b, r.sum + b); finish(t, `${t.name} ใช้ ${name}: ดาเมจ ${fmtRoll(r)}${b ? ' ' + sg(b) : ''} = ${r.sum + b}${mpNote()}`); };
        }
        playDice(r.rolls.map(x => ({ s: p.s, r: x })), `${t.name} · ${name}`, short, commit);
    };

    // ---------- ปุ่มทอยเช็กสเตตัส (🎲 ในแผงสเตตัส): d20 + ค่าเช็กรวมโบนัสจากบัฟ พร้อมลูกเต๋าลอย ----------
    window.mapddCxRollCheck = function (id, k) {
        const t = tokById(id); if (!t || !KEYS.includes(k)) return;
        if (rolling) return showToast('กำลังทอยอยู่ รอสักครู่ (แตะที่ใดก็ได้เพื่อข้ามแอนิเมชัน)');
        const cd = checkDetail(t, k, ensureCx(t)), r = roll({ n: 1, s: 20 }), d = r.rolls[0], total = d + cd.total;
        playDice([{ s: 20, r: d }], `${t.name} · เช็ก ${k}`, `เช็ก ${k} ${total}`, () => {
            const text = `${t.name} ทอยเช็ก ${k}: d20 (${d}) ${sg(cd.total)}${cd.tagSum ? ` (ฐาน ${sg(cd.base)} บัฟ ${sg(cd.tagSum)})` : ''} = ${total}${d === 20 ? ' 🎯 20 เต็ม!' : d === 1 ? ' 💥 1' : ''}`;
            logRoll(t, `เช็ก ${k}`, 'check', [{ s: 20, r: d }], cd.total, total);
            lastRoll[t.id] = text; showToast(text); renderInspector();
        });
    };

    // ---------- รับดาเมจ (หัก DEF ได้) ----------
    window.mapddCxHit = function (id) {
        const t = tokById(id), el = document.getElementById('cxDmgIn'); if (!t || !el) return;
        const raw = Math.max(0, parseInt(el.value) || 0);
        if (!raw) return showToast('ใส่ดาเมจที่ได้รับก่อน');
        const def = calc(t).def, net = useDef ? Math.max(0, raw - def) : raw;
        t.hp = Math.max(0, (Number(t.hp) || 0) - net);
        finish(t, `${t.name} รับดาเมจ ${raw}${useDef ? ` − DEF ${def} = ${net}` : ''} → HP ${t.hp}/${t.maxHp}`);
    };
    window.mapddCxUseDef = on => { useDef = !!on; };
    window.mapddCxToggleDice = function () {
        if (window.mapddDice) { window.mapddDice.setEnabled(!window.mapddDice.enabled); renderInspector(); }
    };

    // ---------- แก้ข้อมูล ----------
    window.mapddCxSet = function (id, key, v) {
        const t = tokById(id); if (!t) return;
        const c = ensureCx(t);
        if (key === 'gold') c.gold = clamp(Math.round(Number(v)) || 0, 0, 9999999);
        else if (key === 'acMod' || key === 'defMod') c[key] = toMod(v);
        else return;
        saveToLocalStorage(); renderAll();
    };
    window.mapddCxDel = function (id, list, idx) {
        const t = tokById(id); if (!t) return;
        ensureCx(t)[list].splice(idx, 1);
        saveToLocalStorage(); renderAll();
    };
    window.mapddCxAdd = function (id) {
        const t = tokById(id); if (!t) return;
        const g = k => document.getElementById('cxAdd' + k);
        const name = (g('Name').value || '').trim().slice(0, 80), list = g('Cat').value;
        if (!name || !LISTS.includes(list)) return showToast('ใส่ชื่อรายการก่อน');
        const it = { a: name, b: (g('Desc').value || '').trim().slice(0, 160) };
        if (list !== 'buff') {
            const c = Math.round(Number(g('Mp').value)) || 0, n = Math.round(Number(g('N').value)) || 0, s = Math.round(Number(g('S').value)) || 0, u = g('U').value;
            if (c > 0) it.c = clamp(c, 1, 999);
            if (n >= 1 && n <= 20 && SIDES.includes(s)) {   // Companion รับเต๋า 1–20 ลูก หน้า 4/6/8/10/12/20 เท่านั้น
                it.d = [n, s];
                if (u) { it.u = u; if (u === 'check') it.ck = g('Ck').value; }
            } else if (g('N').value || u) return showToast('ลูกเต๋าต้อง 1–20 ลูก และเลือกหน้าเต๋า 4/6/8/10/12/20');
            if (list === 'bag') it.q = clamp(Math.round(Number(g('Q').value)) || 1, 0, 999);
        }
        ensureCx(t)[list].push(it);
        saveToLocalStorage(); renderAll();
    };

    // ---------- การ์ดในแผงหมุด ----------
    const esc = s => escapeHtml(s);
    const inp = 'bg-vtt-bg border border-vtt-border rounded-lg px-1.5 py-1 text-[11px] text-white text-center';
    function row(t, list, it, idx) {
        const p = parseD(it.d), b = [];
        const q = Number(it.q ?? it.qty ?? 1) || 0, empty = list === 'bag' && q <= 0;
        if (Number(it.c) > 0) b.push(`<span class="text-sky-400">${Number(it.c)} MP</span>`);
        if (p) b.push(`<span class="text-amber-300">${p.n}d${p.s}</span>`);
        if (it.u === 'hp') b.push('<span class="text-rose-300">ฟื้น HP</span>');
        else if (it.u === 'mp') b.push('<span class="text-indigo-300">ฟื้น MP</span>');
        else if (it.u === 'check') b.push(`<span class="text-violet-300">เช็ก ${esc(it.ck || 'DEX')}</span>`);
        if (list === 'bag') b.push(empty ? '<span class="text-rose-400">หมดแล้ว</span>' : `<span class="text-amber-400">x${q}</span>`);
        const d = descOf(it), usable = list !== 'buff' && p && !empty;
        return `<div class="flex items-start justify-between gap-1 bg-vtt-bg px-2 py-1.5 rounded-lg border border-vtt-border text-[11px]">
            <div class="min-w-0"><div class="text-slate-200 break-words">${esc(nameOf(it))} ${b.join(' ')}</div>${d ? `<div class="text-[10px] text-slate-500 break-words">${esc(d)}</div>` : ''}</div>
            <div class="flex items-center gap-1 shrink-0">
                ${list === 'buff' ? '' : `<button ${usable ? '' : 'disabled'} onclick="mapddCxUse('${t.id}','${list}',${idx})" class="px-2 py-0.5 rounded font-semibold ${usable ? 'bg-amber-500/20 hover:bg-amber-500/30 text-amber-300' : 'bg-slate-800 text-slate-600'}">ใช้</button>`}
                <button onclick="mapddCxDel('${t.id}','${list}',${idx})" class="text-slate-500 hover:text-rose-400 px-1">✕</button>
            </div></div>`;
    }
    function card(t) {
        const cx = ensureCx(t), c = rawCombat(t, cx, cx.acMod, cx.defMod), tr = getAutoTraits(t);
        const sec = l => `<div class="space-y-1"><h4 class="text-[11px] font-bold ${COLOR[l]}">${LABEL[l]}</h4>${cx[l].map((it, i) => row(t, l, it, i)).join('') || '<p class="text-[10px] text-slate-600 py-0.5">ว่าง</p>'}</div>`;
        const trHtml = [...tr.ab.map(x => ({ x, bad: false })), ...tr.buff.map(x => ({ x, bad: true }))]
            .map(({ x, bad }) => `<div class="text-[11px] ${bad ? 'text-rose-300' : 'text-emerald-300'}"><b>${esc(x.k)} ${statVal(t, x.k)}</b> ${esc(x.t)}<div class="text-[10px] text-slate-400">${esc(x.d)}</div></div>`).join('');
        const opts = a => a.map(v => `<option value="${v}">${v}</option>`).join('');
        const mod = (key, v) => `<input type="number" min="-20" max="50" value="${v}" onchange="mapddCxSet('${t.id}','${key}',this.value)" class="w-9 bg-transparent text-center text-slate-300 border-b border-vtt-border focus:outline-none">`;
        const diceBtn = window.mapddDice ? `<button onclick="mapddCxToggleDice()" class="text-[10px] px-1.5 py-0.5 rounded bg-vtt-bg border border-vtt-border ${window.mapddDice.enabled ? 'text-emerald-300' : 'text-slate-500'}" title="เปิด/ปิดแอนิเมชันลูกเต๋า">🎲 เอฟเฟกต์ ${window.mapddDice.enabled ? 'เปิด' : 'ปิด'}</button>` : '';
        return `
        <div class="bg-vtt-card border border-vtt-border rounded-2xl p-3 space-y-2">
            <div class="flex items-center justify-between"><h3 class="text-xs font-bold text-amber-400">⚔️ ค่าต่อสู้ / อุปกรณ์ / สกิล</h3>${diceBtn}</div>
            <div class="grid grid-cols-3 gap-1.5 text-center">
                <div class="bg-vtt-bg border border-vtt-border rounded-xl p-1.5"><div class="text-[10px] text-slate-400">AC</div><div class="text-sm font-bold text-amber-400">${c.ac}</div><div class="text-[9px] text-slate-500">10 ${sg(c.dexCk)} DEX ${sg(c.gearAc)} ของ · ปรับ ${mod('acMod', c.acMod)}</div></div>
                <div class="bg-vtt-bg border border-vtt-border rounded-xl p-1.5"><div class="text-[10px] text-slate-400">DEF</div><div class="text-sm font-bold text-sky-300">${c.def}</div><div class="text-[9px] text-slate-500">ของ ${sg(c.gearDef)} · สเตตัส ${sg(c.autoDef)} · ปรับ ${mod('defMod', c.defMod)}</div></div>
                <div class="bg-vtt-bg border border-vtt-border rounded-xl p-1.5"><div class="text-[10px] text-slate-400">ดาเมจกายภาพ</div><div class="text-sm font-bold text-rose-300">${sg(c.physDmg)}</div><div class="text-[9px] text-slate-500">เวท ${sg(c.pd.tagSum)}</div></div>
            </div>
            <div class="flex items-center gap-1.5 text-[11px] text-slate-300"><span>💰 เงิน</span><input type="number" min="0" value="${cx.gold}" onchange="mapddCxSet('${t.id}','gold',this.value)" class="w-24 ${inp}"></div>
            <div class="flex items-center gap-1 flex-wrap text-[11px] text-slate-300">
                <span>รับดาเมจ</span><input id="cxDmgIn" type="number" min="0" placeholder="0" class="w-14 ${inp}">
                <label class="flex items-center gap-1 cursor-pointer"><input type="checkbox" ${useDef ? 'checked' : ''} onchange="mapddCxUseDef(this.checked)" class="accent-amber-500">หัก DEF</label>
                <button onclick="mapddCxHit('${t.id}')" class="px-2 py-1 rounded-lg bg-rose-900 hover:bg-rose-800 text-rose-100 font-bold">รับดาเมจ</button>
            </div>
            ${lastRoll[t.id] ? `<div class="text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2 py-1">🎲 ${esc(lastRoll[t.id])}</div>` : ''}
            ${LISTS.map(sec).join('')}
            <div class="space-y-1"><h4 class="text-[11px] font-bold text-slate-300">📈 สกิล/จุดอ่อนตามสเตตัส</h4>${trHtml || '<p class="text-[10px] text-slate-600 py-0.5">ไม่มี</p>'}</div>
            <div class="space-y-1 border-t border-vtt-border pt-2">
                <div class="grid grid-cols-6 gap-1">
                    <select id="cxAddCat" class="col-span-2 ${inp}">${LISTS.map(l => `<option value="${l}">${LABEL[l].slice(3)}</option>`).join('')}</select>
                    <input id="cxAddName" type="text" maxlength="80" placeholder="ชื่อ..." class="col-span-4 ${inp} text-left">
                    <input id="cxAddDesc" type="text" maxlength="160" placeholder="คำอธิบาย / ผล เช่น AC +2" class="col-span-6 ${inp} text-left">
                    <input id="cxAddMp" type="number" min="0" placeholder="MP" title="MP ที่ใช้ (c)" class="col-span-1 ${inp}">
                    <input id="cxAddN" type="number" min="1" max="20" placeholder="ลูก" title="จำนวนลูกเต๋า 1–20" class="col-span-1 ${inp}">
                    <select id="cxAddS" class="col-span-1 ${inp}" title="หน้าเต๋า">${opts(SIDES)}</select>
                    <select id="cxAddU" class="col-span-3 ${inp}"><option value="">โจมตี</option><option value="hp">ฟื้น HP</option><option value="mp">ฟื้น MP</option><option value="check">เช็กสเตตัส</option></select>
                    <select id="cxAddCk" class="col-span-3 ${inp}" title="สเตตัสที่เช็ก (ck)">${opts(KEYS)}</select>
                    <input id="cxAddQ" type="number" min="0" value="1" title="จำนวนชิ้น (กระเป๋า)" class="col-span-1 ${inp}">
                    <button onclick="mapddCxAdd('${t.id}')" class="col-span-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold">+ เพิ่ม</button>
                </div>
                <p class="text-[10px] text-slate-500">ช่องเต๋า = จำนวนลูก + หน้าเต๋า (เช่น 1 ลูก d8) · รายการที่ไม่มีเต๋ากดใช้ไม่ได้ · ผลบัฟพิมพ์ในคำอธิบาย เช่น "AC +2" "DEF -1" "ดาเมจ +3" "STR +2" (ต้องมี + หรือ -)</p>
            </div>
        </div>`;
    }
    const origInspector = window.renderInspector;
    window.renderInspector = function () {
        origInspector.apply(this, arguments);
        const t = getSelectedToken(), body = document.getElementById('inspectorContent');
        if (!t || !body) return;
        const kids = [...body.children];
        const find = txt => kids.find(k => k.querySelector && k.querySelector('h4') && k.querySelector('h4').textContent.includes(txt));
        const oldSk = find('สกิลย่อ'), oldBag = find('กระเป๋าไอเทม');
        const holder = document.createElement('div');
        holder.innerHTML = card(t);
        const anchor = oldSk || oldBag;
        if (anchor) anchor.insertAdjacentElement('beforebegin', holder.firstElementChild); else body.appendChild(holder.firstElementChild);
        [oldSk, oldBag].forEach(n => n && n.remove());
    };

    // ช่อง AC ในแผงหมุด = ค่ารวม: แก้แล้วย้อนคำนวณเป็น acMod (AC = 10 + DEX + ของ + acMod)
    const origField = window.updateTokenField;
    window.updateTokenField = function (id, field, value) {
        const t = tokById(id);
        if (field === 'ac' && t && t.cx) { const c = ensureCx(t); c.acMod = toMod((Math.round(Number(value)) || 12) - rawCombat(t, c, 0, 0).ac); }
        return origField.apply(this, arguments);
    };
    // ทุกครั้งที่วาดใหม่ ให้ AC ของหมุดที่มีข้อมูลเสริมตรงกับสูตรล่าสุด
    const origAll = window.renderAll;
    window.renderAll = function () {
        state.tokens.forEach(t => { if (t.cx) syncAc(t); });
        return origAll.apply(this, arguments);
    };

    window.mapddCx = {
        ensureCx, calc, rawCombat, scanTagParts, checkDetail, checkTotal: (t, k) => checkDetail(t, k, ensureCx(t)).total, physDmgBonus, getAutoTraits, autoTraits: getAutoTraits,
        parseD, syncAc, card, setRandom: f => { rnd = f; }, lastRoll, isRolling: () => rolling
    };
})();
