/* rules.js — ศูนย์กลางกฎและสูตรคำนวณของเกม (ใช้ทั้งฝั่ง DM และฝั่งผู้เล่น)
   ทุกสูตรที่เคยฝังอยู่ในโค้ด (โบนัสสเตตัส, ค่าเช็ก, HP/MP ต่อเลเวล, AC, DEF, ดาเมจกายภาพ, ความสามารถอัตโนมัติ)
   ย้ายมาอยู่ในพรีเซตเดียว แก้เป็นข้อความได้ โหลดไฟล์นี้ก่อน stats.js / companion-ext.js / player.js

   ความปลอดภัย: สูตรที่พิมพ์ถูกอ่านด้วยตัวแปลงของเราเอง (ไม่ใช้ eval / new Function) รับเฉพาะตัวเลข ตัวแปรที่กำหนด
   และฟังก์ชัน floor ceil round trunc abs sign min max clamp — พรีเซตที่นำเข้า/รับจากเซิร์ฟเวอร์ผ่านการตรวจชนิดและช่วงค่าก่อนใช้เสมอ */
(function () {
    'use strict';
    const KEYS = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
    const LS_KEY = 'mapdd_rules_v1';
    const MAX_SRC = 300, MAX_TOKENS = 150, MAX_DEPTH = 24, MAX_CONSTS = 20, MAX_TRAITS = 8, OUT_LIMIT = 1e6, LEVEL_LOOP = 200;
    const SIDES_OK = [4, 6, 8, 10, 12, 20];
    const FN_NAMES = ['floor', 'ceil', 'round', 'trunc', 'abs', 'sign', 'min', 'max', 'clamp'];
    const FN = {
        floor: Math.floor, ceil: Math.ceil, round: Math.round, trunc: Math.trunc, abs: Math.abs, sign: Math.sign,
        min: Math.min, max: Math.max, clamp: (x, a, b) => Math.max(a, Math.min(b, x))
    };
    const FN_ARGS = { floor: [1, 1], ceil: [1, 1], round: [1, 1], trunc: [1, 1], abs: [1, 1], sign: [1, 1], min: [1, 8], max: [1, 8], clamp: [3, 3] };

    // ---------- ตัวแปลงสูตร (ปลอดภัย: ไม่มี eval) ----------
    function tokenize(src) {
        const out = []; let i = 0;
        while (i < src.length) {
            const c = src[i];
            if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
            if ((c >= '0' && c <= '9') || c === '.') {
                const m = /^(?:\d+\.?\d*|\.\d+)/.exec(src.slice(i));
                if (!m) throw new Error('ตัวเลขไม่ถูกต้อง');
                out.push({ t: 'n', v: parseFloat(m[0]) }); i += m[0].length; continue;
            }
            if (/[A-Za-z_]/.test(c)) {
                const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
                out.push({ t: 'id', v: m[0] }); i += m[0].length; continue;
            }
            const two = src.substr(i, 2);
            if (two === '<=' || two === '>=' || two === '==' || two === '!=' || two === '&&' || two === '||') { out.push({ t: 'op', v: two }); i += 2; continue; }
            if ('+-*/%<>!?:(),'.indexOf(c) >= 0) { out.push({ t: 'op', v: c }); i++; continue; }
            throw new Error('ใช้อักขระ "' + c + '" ไม่ได้');
        }
        if (out.length > MAX_TOKENS) throw new Error('สูตรยาวเกินไป');
        return out;
    }

    function compile(src, allowed) {   // คืน function(env) หรือโยน Error พร้อมข้อความภาษาไทย
        src = String(src == null ? '' : src);
        if (!src.trim()) throw new Error('สูตรว่างเปล่า');
        if (src.length > MAX_SRC) throw new Error('สูตรยาวเกิน ' + MAX_SRC + ' ตัวอักษร');
        const tk = tokenize(src);
        let p = 0, depth = 0;
        const isOp = v => p < tk.length && tk[p].t === 'op' && tk[p].v === v;
        const expect = v => { if (!isOp(v)) throw new Error('ขาดเครื่องหมาย "' + v + '"'); p++; };
        const guard = () => { if (++depth > MAX_DEPTH) throw new Error('สูตรซ้อนลึกเกินไป'); };
        const truthy = x => x !== 0 && x === x;

        function ternary() {
            guard();
            const c = orExpr();
            if (isOp('?')) { p++; const a = ternary(); expect(':'); const b = ternary(); depth--; return env => (truthy(c(env)) ? a(env) : b(env)); }
            depth--; return c;
        }
        function orExpr() { let l = andExpr(); while (isOp('||')) { p++; const a = l, r = andExpr(); l = env => (truthy(a(env)) || truthy(r(env)) ? 1 : 0); } return l; }
        function andExpr() { let l = cmp(); while (isOp('&&')) { p++; const a = l, r = cmp(); l = env => (truthy(a(env)) && truthy(r(env)) ? 1 : 0); } return l; }
        function cmp() {
            let l = add();
            for (;;) {
                const op = ['<=', '>=', '==', '!=', '<', '>'].find(isOp);
                if (!op) return l;
                p++; const a = l, r = add();
                l = op === '<' ? env => (a(env) < r(env) ? 1 : 0)
                    : op === '>' ? env => (a(env) > r(env) ? 1 : 0)
                        : op === '<=' ? env => (a(env) <= r(env) ? 1 : 0)
                            : op === '>=' ? env => (a(env) >= r(env) ? 1 : 0)
                                : op === '==' ? env => (a(env) === r(env) ? 1 : 0)
                                    : env => (a(env) !== r(env) ? 1 : 0);
            }
        }
        function add() {
            let l = mul();
            for (;;) {
                if (isOp('+')) { p++; const a = l, r = mul(); l = env => a(env) + r(env); }
                else if (isOp('-')) { p++; const a = l, r = mul(); l = env => a(env) - r(env); }
                else return l;
            }
        }
        function mul() {
            let l = unary();
            for (;;) {
                if (isOp('*')) { p++; const a = l, r = unary(); l = env => a(env) * r(env); }
                else if (isOp('/')) { p++; const a = l, r = unary(); l = env => { const d = r(env); return d === 0 ? 0 : a(env) / d; }; }
                else if (isOp('%')) { p++; const a = l, r = unary(); l = env => { const d = r(env); return d === 0 ? 0 : a(env) % d; }; }
                else return l;
            }
        }
        function unary() {
            guard();
            let f;
            if (isOp('-')) { p++; const a = unary(); f = env => -a(env); }
            else if (isOp('+')) { p++; f = unary(); }
            else if (isOp('!')) { p++; const a = unary(); f = env => (truthy(a(env)) ? 0 : 1); }
            else f = primary();
            depth--; return f;
        }
        function primary() {
            const t = tk[p];
            if (!t) throw new Error('สูตรไม่จบ');
            if (t.t === 'n') { p++; const v = t.v; return () => v; }
            if (t.t === 'op' && t.v === '(') { p++; const e = ternary(); expect(')'); return e; }
            if (t.t === 'id') {
                p++;
                if (isOp('(')) {   // เรียกฟังก์ชัน
                    if (!Object.prototype.hasOwnProperty.call(FN, t.v)) throw new Error('ไม่มีฟังก์ชัน "' + t.v + '" (ใช้ได้: ' + FN_NAMES.join(' ') + ')');
                    p++;
                    const args = [];
                    if (!isOp(')')) { args.push(ternary()); while (isOp(',')) { p++; args.push(ternary()); } }
                    expect(')');
                    const [lo, hi] = FN_ARGS[t.v];
                    if (args.length < lo || args.length > hi) throw new Error('ฟังก์ชัน ' + t.v + ' ใช้ตัวเลข ' + (lo === hi ? lo : lo + '-' + hi) + ' ตัว');
                    const fn = FN[t.v];
                    return env => fn.apply(null, args.map(a => a(env)));
                }
                if (Object.prototype.hasOwnProperty.call(FN, t.v)) throw new Error('"' + t.v + '" เป็นฟังก์ชัน ต้องมีวงเล็บ เช่น ' + t.v + '(…)');
                if (!allowed.has(t.v)) throw new Error('ไม่รู้จักตัวแปร "' + t.v + '"');
                const name = t.v;
                return env => { const v = env[name]; return typeof v === 'number' ? v : 0; };
            }
            throw new Error('ไม่เข้าใจที่ "' + (t.v) + '"');
        }
        const fn = ternary();
        if (p < tk.length) throw new Error('มีส่วนเกินท้ายสูตร ที่ "' + tk[p].v + '"');
        return fn;
    }
    const fin = x => (Number.isFinite(x) ? Math.max(-OUT_LIMIT, Math.min(OUT_LIMIT, x)) : 0);

    // ---------- นิยามสูตร ----------
    const CTX_VARS = ['lv', 'prof'].concat(KEYS, KEYS.map(k => 'b' + k), KEYS.map(k => 'c' + k));
    const FDEF = {
        bonus: { th: 'โบนัสสเตตัส (ใช้กับ HP / MP / ดาเมจ)', vars: ['v'], hint: 'v = ค่าสเตตัส' },
        check: { th: 'ค่าเช็กสเตตัส (บวกตอนทอยเช็ก และใช้คิด AC)', vars: ['v', 'div'], hint: 'v = ค่าสเตตัส · div = ตัวหารของสเตตัสนั้น (ตั้งด้านบน)' },
        prof: { th: 'โบนัสความชำนาญตามเลเวล', vars: ['lv'], hint: 'lv = เลเวล' },
        hpLevel: { th: 'HP ที่เพิ่มต่อ 1 เลเวล (นับเลเวล 2 ขึ้นไป)', vars: ['l'].concat(CTX_VARS), hint: 'l = เลเวลที่กำลังเลื่อนขึ้นไป · ใช้ l เขียนแบบขั้นบันได เช่น l <= 5 ? 12 : 8' },
        hpFlat: { th: 'HP เพิ่มแบบก้อนเดียว (เช่น จาก CON)', vars: CTX_VARS.slice(), hint: 'HP สูงสุด = HP ฐาน + ผลรวม "ต่อเลเวล" + ก้อนนี้' },
        mpLevel: { th: 'MP ที่เพิ่มต่อ 1 เลเวล', vars: ['l'].concat(CTX_VARS), hint: 'เหมือน HP ต่อเลเวล' },
        mpFlat: { th: 'MP เพิ่มแบบก้อนเดียว (เช่น จาก INT)', vars: CTX_VARS.slice(), hint: '' },
        ac: { th: 'AC (ก่อนใช้ค่าต่ำสุด)', vars: CTX_VARS.concat(['gear', 'mod']), hint: 'gear = โบนัส AC จากของ/บัฟ · mod = ค่าปรับ AC ของหมุด' },
        autoDef: { th: 'DEF อัตโนมัติจากสเตตัส', vars: CTX_VARS.slice(), hint: '' },
        def: { th: 'DEF (ก่อนใช้ค่าต่ำสุด)', vars: CTX_VARS.concat(['gear', 'auto', 'mod']), hint: 'gear = DEF จากของ · auto = DEF อัตโนมัติ · mod = ค่าปรับ DEF' },
        physStat: { th: 'ดาเมจกายภาพ: ส่วนจากสเตตัส', vars: CTX_VARS.slice(), hint: 'โบนัสจากของ/บัฟ (DMG +n) ถูกบวกเพิ่มให้เอง' },
        physAuto: { th: 'ดาเมจกายภาพ: ส่วนอัตโนมัติ (ค่าสูง/ต่ำพิเศษ)', vars: CTX_VARS.slice(), hint: '' },
        healPenalty: { th: 'ปรับค่าฟื้น HP จากไอเทม (ติดลบ = ฟื้นน้อยลง)', vars: CTX_VARS.slice(), hint: '' }
    };
    const FORMULA_ORDER = ['bonus', 'check', 'prof', 'hpLevel', 'hpFlat', 'mpLevel', 'mpFlat', 'ac', 'autoDef', 'def', 'physStat', 'physAuto', 'healPenalty'];
    const TRAIT_VARS = ['v', 'lv'];
    const RESERVED = new Set([].concat(CTX_VARS, ['v', 'div', 'l', 'gear', 'mod', 'auto', 'base', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty'], FN_NAMES));

    // ---------- พรีเซตสำเร็จรูป ----------
    const AUTO = {
        STR: [['crit', 'buff', 'v <= 0', 'กล้ามเนื้ออ่อนแรงเฉียบพลัน', 'ถืออาวุธหนักไม่ได้ แม้แต่เปิดฝาขวดยายังต้องให้เพื่อนช่วย (ดาเมจกายภาพ -3, ทอย STR เสียเปรียบ)', -3],
        ['weak', 'buff', 'v > 0 && v < 5', 'แรงน้อยแบกไม่ไหว', 'แบกของหนักไม่ได้ เหนื่อยเวลาออกแรง (ดาเมจกายภาพ -1)', -1],
        ['ab15', 'ab', 'v >= 15', 'ทลายภูผา (Titan Grip)', 'ถืออาวุธสองมือด้วยมือเดียวได้ + ดาเมจกายภาพ +3', 3],
        ['ab30', 'ab', 'v >= 30', '[Ultimate] ผ่าปฐพีทลายฟ้า', '(ใช้ได้ 1 ครั้งต่อการต่อสู้) ฟาดโจมตีรุนแรง 2 เท่า + ทำลายเกราะเป้าหมายทันที']],
        DEX: [['crit', 'buff', 'v <= 0', 'สะดุดยอดหญ้า', 'เดินเฉยๆ ก็หกล้ม ทอย DEX ทีไรมีโอกาสทำอาวุธหลุดมือ (DEF -2, ล้มลุกคลุกคลาน)'],
        ['weak', 'buff', 'v > 0 && v < 5', 'มือไม้เก้งก้าง', 'หยิบจับของช้า แอบย่องมีเสียงดัง (ทอยซ่อนตัว/หลบหลีก -1)'],
        ['ab15', 'ab', 'v >= 15', 'พริบตาเดียว (Phantom Step)', 'หลบหลีกการโจมตีอัตโนมัติ 1 ครั้งต่อการต่อสู้ + เริ่มเทิร์นก่อนเสมอ'],
        ['ab30', 'ab', 'v >= 30', '[Ultimate] เงาไร้ตัวตน', '(ใช้ได้ 1 ครั้งต่อการต่อสู้) โจมตีต่อเนื่อง 2 ครั้งในเทิร์นนี้ + หลบหลีกอัตโนมัติจนจบเทิร์น']],
        CON: [['crit', 'buff', 'v <= 0', 'ภูมิแพ้ลมหายใจ', 'โดนลมพัดก็เป็นหวัด กินอะไรก็ท้องเสีย (โดนดาเมจแรงขึ้น +2)'],
        ['weak', 'buff', 'v > 0 && v < 5', 'ขี้โรคเหนื่อยง่าย', 'วิ่งไกลหรืออดนอนไม่ได้ ต้องพักบ่อยกว่าเพื่อน (ฟื้น HP จากไอเทม -1)'],
        ['ab15', 'ab', 'v >= 15', 'กายาเหล็กไหล (Iron Body)', 'ลดดาเมจที่ได้รับ 2 หน่วยทุกครั้ง + ต้านทานพิษสมบูรณ์'],
        ['ab30', 'ab', 'v >= 30', '[Ultimate] ปาฏิหาริย์แห่งชีวิต', '(ใช้ได้ 1 ครั้งต่อการต่อสู้) เมื่อ HP เหลือ 0 จะฟื้นคืนชีพทันทีที่ HP 15 หน่วย']],
        INT: [['crit', 'buff', 'v <= 0', 'สมองไหล (Smooth Brain)', 'ลืมแม้กระทั่งชื่อตัวเอง อ่านป้ายไม่ออก โดนหลอกง่ายสุดๆ (ร่ายเวทไม่ได้, ทอย INT -3)'],
        ['weak', 'buff', 'v > 0 && v < 5', 'หัวช้าคิดนาน', 'อ่านหนังสือหรือแก้ปริศนาช้า คิดเลขไม่ค่อยออก (ทอยวิเคราะห์ -1)'],
        ['ab15', 'ab', 'v >= 15', 'ปราชญ์รอบรู้ (Arcane Mind)', 'ร่ายเวทลดใช้ MP ลง 2 หน่วย (ขั้นต่ำ 1 MP) + วิเคราะห์จุดอ่อนศัตรูทันที'],
        ['ab30', 'ab', 'v >= 30', '[Ultimate] ปลดปล่อยขีดจำกัดเวท', '(ใช้ได้ 1 ครั้งต่อการต่อสู้) ร่ายเวท 1 ครั้งในเทิร์นนี้โดยไม่เสีย MP และความแรงเพิ่ม +2 ลูกเต๋า']],
        WIS: [['crit', 'buff', 'v <= 0', 'หลงทิศระดับตำนาน', 'เดินตรงไปข้างหน้ายังโผล่หลังวง ศัตรูมายืนจ่อหน้ายังไม่รู้ตัว (มองไม่เห็นกับดักเลย)'],
        ['weak', 'buff', 'v > 0 && v < 5', 'เหม่อลอยไม่ทันคน', 'ไม่ค่อยสังเกตสิ่งรอบตัว มักถูกเซอร์ไพรส์ก่อนเสมอ (ทอยสังเกต -1)'],
        ['ab15', 'ab', 'v >= 15', 'เนตรหยั่งรู้ (True Sight)', 'มองเห็นกับดักและสิ่งล่องหน + ไม่มีวันโดนลอบโจมตี'],
        ['ab30', 'ab', 'v >= 30', '[Ultimate] เนตรเทพหยั่งรู้ฟ้าดิน', '(ใช้ได้ 1 ครั้งต่อการต่อสู้) อ่านการเคลื่อนไหวศัตรูขาดลอย ทำให้เพื่อนทั้งปาร์ตี้หลบหลีกได้ 100% ในเทิร์นนี้']],
        CHA: [['crit', 'buff', 'v <= 0', 'หน้าตาเหมือนคนร้าย', 'แค่ยิ้มชาวบ้านก็แจ้งทหารจับ คุยกับใครก็มีเรื่องทะเลาะ (เจรจาล้มเหลวอัตโนมัติ)'],
        ['weak', 'buff', 'v > 0 && v < 5', 'พูดไม่เข้าหูคน', 'พูดตรงเกินไปหรือขี้อาย ทำให้ต่อรองราคาหรือขอความช่วยเหลือยาก (ทอยเจรจา -1)'],
        ['ab15', 'ab', 'v >= 15', 'ราชันย์ผู้บัญชา (Sovereign Aura)', 'เจรจาสำเร็จง่ายขึ้นมาก + ปลุกใจเพื่อนทั้งปาร์ตี้ให้ตีแรงขึ้น'],
        ['ab30', 'ab', 'v >= 30', '[Ultimate] วาจาประกาศิต', '(ใช้ได้ 1 ครั้งต่อการต่อสู้) สั่งศัตรูระดับลูกน้องให้ยอมจำนนหรือแปรพักตร์ 1 เทิร์น + ฟื้นกำลังใจเพื่อนทั้งทีม']]
    };
    function ourTraits() {
        const o = {};
        KEYS.forEach(k => { o[k] = AUTO[k].map(a => { const t = { id: a[0], kind: a[1], when: a[2], t: a[3], d: a[4] }; if (a[5] != null) t.dmg = a[5]; return t; }); });
        return o;
    }
    const BUILTIN = [
        {
            id: 'ours', name: 'กฎของเรา (แบบเดิม)', desc: 'สูตรเดิมของแอป: สเตตัสเริ่ม 5, โบนัสทุก 3 แต้มเหนือ 5, HP +10 ต่อเลเวล, มีความสามารถอัตโนมัติที่ 0 / 5 / 15 / 30',
            stat: { def: 5, min: -10, max: 99 }, div: { STR: 4, DEX: 3, CON: 3, INT: 4, WIS: 3, CHA: 3 },
            checkSides: 20, levelMax: 30, acMin: 1, defMin: 0, consts: {},
            formulas: {
                bonus: 'floor(max(0, v - 5) / 3)',
                check: 'floor(v / div) - (v < 6 ? 1 : 0)',
                prof: 'ceil(lv / 4) + 1',
                hpLevel: '10', hpFlat: '2 * bCON', mpLevel: '10', mpFlat: '10 * bINT',
                ac: '10 + cDEX + gear + mod',
                autoDef: '(CON >= 15 ? 2 : 0) - (DEX <= 0 ? 2 : 0)',
                def: 'gear + auto + mod',
                physStat: 'bSTR + bDEX',
                physAuto: '(STR <= 0 ? -3 : (STR < 5 ? -1 : 0)) + (STR >= 15 ? 3 : 0)',
                healPenalty: 'CON > 0 && CON < 5 ? -1 : 0'
            },
            traits: ourTraits()
        },
        {
            id: 'dnd5e', name: 'D&D 5e (มาตรฐาน)', desc: 'ใกล้เคียง D&D 5e แบบย่อ: สเตตัสเริ่ม 10, โมดิไฟเออร์ = (ค่า−10)÷2 ปัดลง, AC = 10 + DEX mod, HP ต่อเลเวลใช้ค่าเฉลี่ยลูกเต๋าชีวิต (แก้ค่าคงที่ hitDie ได้) · ไม่มี MP/DEF/ความสามารถอัตโนมัติ · หมายเหตุ: ค่าสเตตัสเดิมของหมุดไม่ถูกแปลง',
            stat: { def: 10, min: 1, max: 30 }, div: { STR: 2, DEX: 2, CON: 2, INT: 2, WIS: 2, CHA: 2 },
            checkSides: 20, levelMax: 20, acMin: 1, defMin: 0, consts: { hitDie: 5 },
            formulas: {
                bonus: 'floor((v - 10) / 2)',
                check: 'floor((v - 10) / 2)',
                prof: 'ceil(lv / 4) + 1',
                hpLevel: 'max(1, hitDie + bCON)', hpFlat: 'bCON', mpLevel: '0', mpFlat: '0',
                ac: '10 + cDEX + gear + mod',
                autoDef: '0', def: 'gear + auto + mod',
                physStat: 'bSTR', physAuto: '0', healPenalty: '0'
            },
            traits: { STR: [], DEX: [], CON: [], INT: [], WIS: [], CHA: [] }
        }
    ];
    const BUILTIN_IDS = BUILTIN.map(b => b.id);

    // ---------- ตรวจและทำความสะอาดพรีเซต ----------
    const txt = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>"`]/g, '').trim().slice(0, n);
    const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };
    const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

    function validate(raw) {   // คืน { ok, errors:{ชื่อ:ข้อความ}, preset (ทำความสะอาดแล้ว), fns }
        const errors = {};
        const src = isObj(raw) ? raw : {};
        const base = BUILTIN[0];
        const id = /^[A-Za-z0-9_-]{1,40}$/.test(String(src.id || '')) && !['__proto__', 'constructor', 'prototype'].includes(src.id) ? String(src.id) : 'u-' + Date.now().toString(36);
        const p = { id, name: txt(src.name, 40) || 'พรีเซตของฉัน', desc: txt(src.desc, 400) };
        const st = isObj(src.stat) ? src.stat : {};
        const mn = Math.round(num(st.min, -99, 0, base.stat.min)), mx = Math.round(num(st.max, 1, 999, base.stat.max));
        p.stat = { min: mn, max: Math.max(mx, mn + 1), def: Math.round(num(st.def, mn, Math.max(mx, mn + 1), base.stat.def)) };
        const dv = isObj(src.div) ? src.div : {};
        p.div = {}; KEYS.forEach(k => { p.div[k] = num(dv[k], 0.5, 100, base.div[k]); });
        p.checkSides = SIDES_OK.includes(Number(src.checkSides)) ? Number(src.checkSides) : 20;
        p.levelMax = Math.round(num(src.levelMax, 1, 99, 30));
        p.acMin = Math.round(num(src.acMin, -20, 50, 1));
        p.defMin = Math.round(num(src.defMin, -20, 50, 0));
        p.consts = {};
        const cs = isObj(src.consts) ? src.consts : {};
        Object.keys(cs).slice(0, MAX_CONSTS).forEach(k => {
            if (!/^[a-z][A-Za-z0-9_]{0,15}$/.test(k) || RESERVED.has(k)) { errors['const:' + k] = 'ชื่อค่าคงที่ "' + k + '" ใช้ไม่ได้ (ขึ้นต้นด้วย a-z, ไม่ซ้ำกับตัวแปรของระบบ)'; return; }
            p.consts[k] = num(cs[k], -OUT_LIMIT, OUT_LIMIT, 0);
        });
        const constNames = Object.keys(p.consts);
        const fs = isObj(src.formulas) ? src.formulas : {};
        p.formulas = {}; const fns = {};
        FORMULA_ORDER.forEach(name => {
            const s = typeof fs[name] === 'string' ? fs[name] : base.formulas[name];
            p.formulas[name] = String(s).slice(0, MAX_SRC + 50);
            try { fns[name] = compile(s, new Set(FDEF[name].vars.concat(constNames))); }
            catch (e) { errors[name] = e.message; }
        });
        p.traits = {}; const traitFns = {};
        const ts = isObj(src.traits) ? src.traits : {};
        KEYS.forEach(k => {
            p.traits[k] = []; traitFns[k] = [];
            (Array.isArray(ts[k]) ? ts[k] : []).slice(0, MAX_TRAITS).forEach((x, i) => {
                if (!isObj(x)) return;
                const t = { id: /^[A-Za-z0-9_]{1,12}$/.test(String(x.id || '')) ? String(x.id) : 't' + i, kind: x.kind === 'buff' ? 'buff' : 'ab', when: String(x.when == null ? '' : x.when).slice(0, 120), t: txt(x.t, 80), d: txt(x.d, 300) };
                if (x.dmg != null && Number.isFinite(Number(x.dmg))) t.dmg = num(x.dmg, -99, 99, 0);
                p.traits[k].push(t);
                try { traitFns[k].push(compile(t.when, new Set(TRAIT_VARS.concat(constNames)))); }
                catch (e) { errors['trait:' + k + ':' + i] = e.message; traitFns[k].push(null); }
            });
        });
        const ok = Object.keys(errors).length === 0;
        return { ok, errors, preset: p, fns, traitFns };
    }

    // ---------- เครื่องคำนวณ (ใช้พรีเซตที่เปิดใช้อยู่) ----------
    let A = null;   // { preset, fns, traitFns }
    let store = { active: 'ours', custom: [] };
    let remote = false;

    function setActive(v, isRemote) { A = v; remote = !!isRemote; }
    function run(name, env) { const f = A.fns[name]; return f ? fin(f(env)) : 0; }
    function baseEnv() { const e = Object.create(null); const c = A.preset.consts; Object.keys(c).forEach(k => { e[k] = c[k]; }); return e; }
    const statOf = (st, k) => { const n = st && st[k] != null ? Number(st[k]) : A.preset.stat.def; return Number.isFinite(n) ? n : A.preset.stat.def; };
    function bonusV(v) { const e = baseEnv(); e.v = Number(v) || 0; return Math.round(run('bonus', e)); }
    function checkV(k, v) { const e = baseEnv(); e.v = Number(v) || 0; e.div = A.preset.div[k] || 3; return Math.round(run('check', e)); }
    function profV(lv) { const e = baseEnv(); e.lv = lv; return Math.round(run('prof', e)); }
    function ctx(st, lv) {
        lv = Math.max(1, Math.round(Number(lv) || 1));
        const e = baseEnv(); e.lv = lv; e.prof = profV(lv);
        KEYS.forEach(k => { const v = statOf(st, k); e[k] = v; e['b' + k] = bonusV(v); e['c' + k] = checkV(k, v); });
        return e;
    }
    function levelSum(kind, e, lv) {
        let sum = 0; const top = Math.min(lv, LEVEL_LOOP);
        for (let l = 2; l <= top; l++) { e.l = l; sum += run(kind, e); }
        delete e.l; return sum;
    }
    const R = {
        KEYS, FDEF, FORMULA_ORDER, TRAIT_VARS, BUILTIN_IDS,
        get stat() { return A.preset.stat; },
        get checkSides() { return A.preset.checkSides; },
        get levelMax() { return A.preset.levelMax; },
        get div() { return A.preset.div; },
        get activeId() { return A.preset.id; },
        get activeName() { return A.preset.name; },
        get isRemote() { return remote; },
        bonus: bonusV,
        check: (k, v) => checkV(k, v),
        prof: profV,
        hpExtra(lv, st) { lv = Math.max(1, Math.round(Number(lv) || 1)); const e = ctx(st, lv); return Math.round(levelSum('hpLevel', e, lv) + run('hpFlat', e)); },
        mpExtra(lv, st) { lv = Math.max(1, Math.round(Number(lv) || 1)); const e = ctx(st, lv); return Math.round(levelSum('mpLevel', e, lv) + run('mpFlat', e)); },
        hpMax(base, lv, st) { return Math.max(1, Math.round((Number(base) || 0) + R.hpExtra(lv, st))); },
        mpMax(base, lv, st) { return Math.max(0, Math.round((Number(base) || 0) + R.mpExtra(lv, st))); },
        acRaw(st, lv, gear, mod) { const e = ctx(st, lv); e.gear = Number(gear) || 0; e.mod = Number(mod) || 0; return Math.round(run('ac', e)); },
        ac(st, lv, gear, mod) { return Math.max(A.preset.acMin, R.acRaw(st, lv, gear, mod)); },
        defParts(st, lv, gear, mod) {
            const e = ctx(st, lv); const auto = Math.round(run('autoDef', e));
            e.gear = Number(gear) || 0; e.auto = auto; e.mod = Number(mod) || 0;
            return { def: Math.max(A.preset.defMin, Math.round(run('def', e))), auto };
        },
        phys(st, lv) { const e = ctx(st, lv); return { stPart: Math.round(run('physStat', e)), autoPart: Math.round(run('physAuto', e)) }; },
        healPenalty(st, lv) { return Math.round(run('healPenalty', ctx(st, lv))); },
        traits(st, lv) {
            const out = { ab: [], buff: [] };
            KEYS.forEach(k => {
                const list = A.preset.traits[k] || [], fns = A.traitFns[k] || [];
                const v = statOf(st, k), e = baseEnv(); e.v = v; e.lv = Math.max(1, Math.round(Number(lv) || 1));
                list.forEach((tr, i) => {
                    const f = fns[i]; if (!f) return;
                    if (fin(f(e)) !== 0) { const o = { k, lv: tr.id, t: tr.t, d: tr.d }; if (tr.dmg != null) o.dmg = tr.dmg; out[tr.kind === 'buff' ? 'buff' : 'ab'].push(o); }
                });
            });
            return out;
        },

        // ---------- จัดการพรีเซต ----------
        validate,
        builtin: () => BUILTIN.map(b => JSON.parse(JSON.stringify(b))),
        list() { return BUILTIN.map(b => ({ id: b.id, name: b.name, builtin: true })).concat(store.custom.map(c => ({ id: c.id, name: c.name, builtin: false }))); },
        get(id) { const b = BUILTIN.find(x => x.id === id) || store.custom.find(x => x.id === id); return b ? JSON.parse(JSON.stringify(b)) : null; },
        exportActive() { return JSON.parse(JSON.stringify(A.preset)); },
        select(id) {
            const raw = R.get(id); if (!raw) return false;
            const v = validate(raw); if (!v.ok) return false;
            setActive(v, false); store.active = id; persist(); emit(); return true;
        },
        saveCustom(raw) {   // บันทึก/ทับพรีเซตของผู้ใช้ (ห้ามทับของสำเร็จรูป) คืน id หรือ null
            const v = validate(raw); if (!v.ok) return null;
            let p = v.preset;
            if (BUILTIN_IDS.includes(p.id)) p.id = 'u-' + Date.now().toString(36);
            const i = store.custom.findIndex(c => c.id === p.id);
            if (i >= 0) store.custom[i] = p; else { if (store.custom.length >= 30) return null; store.custom.push(p); }
            persist();
            if (store.active === p.id) { setActive(validate(p), false); emit(); }
            return p.id;
        },
        remove(id) {
            const i = store.custom.findIndex(c => c.id === id); if (i < 0) return false;
            store.custom.splice(i, 1);
            if (store.active === id) { R.select('ours'); } else persist();
            return true;
        },
        setRemote(raw) {   // ผู้เล่นรับกฎจาก DM: ตรวจแล้วใช้ในหน่วยความจำเท่านั้น
            const v = validate(raw); if (!v.ok) return false;
            setActive(v, true); emit(); return true;
        },
        importText(text) {   // นำเข้าไฟล์ JSON พรีเซต → บันทึกเป็นพรีเซตของผู้ใช้ (ไม่เปิดใช้ทันที)
            let o; try { o = JSON.parse(String(text).slice(0, 200000)); } catch (e) { return { ok: false, msg: 'ไฟล์ไม่ใช่ JSON' }; }
            if (o && o.rulesPreset) o = o.rulesPreset;
            const v = validate(o);
            if (!v.ok) return { ok: false, msg: 'พรีเซตมีสูตรผิด: ' + Object.keys(v.errors).slice(0, 3).map(k => k + ' (' + v.errors[k] + ')').join(' · ') };
            v.preset.id = 'u-' + Date.now().toString(36);
            const id = R.saveCustom(v.preset);
            return id ? { ok: true, id, name: v.preset.name } : { ok: false, msg: 'บันทึกไม่ได้ (พรีเซตของคุณเต็ม 30 ชุด)' };
        },
        withPreset(raw, fn) {   // ลองคำนวณด้วยพรีเซตที่ยังไม่เปิดใช้ (ใช้แสดงตัวอย่างในหน้าแก้กฎ) แล้วคืนค่าเดิม
            const v = validate(raw); if (!v.ok) return null;
            const keep = A, keepRemote = remote;
            try { A = v; return fn(R); } finally { A = keep; remote = keepRemote; }
        },
        exportText(raw) { return JSON.stringify({ rulesPreset: raw || R.exportActive() }, null, 2); },
        on(fn) { window.addEventListener('mapdd:rules', fn); },
        recalcBoard() {   // DM: คำนวณ HP/MP สูงสุดของทุกหมุดใหม่ตามกฎปัจจุบัน
            if (typeof state === 'undefined' || !window.mapddRecalcStats) return 0;
            let n = 0; state.tokens.forEach(t => { if (t.hr) { window.mapddRecalcStats(t, true); n++; } });
            if (typeof renderAll === 'function') renderAll();
            if (typeof saveToLocalStorage === 'function') saveToLocalStorage();
            return n;
        }
    };

    function persist() { try { localStorage.setItem(LS_KEY, JSON.stringify({ active: store.active, custom: store.custom })); } catch (e) { } }
    function emit() { try { window.dispatchEvent(new CustomEvent('mapdd:rules', { detail: { id: A.preset.id } })); } catch (e) { } }

    // ---------- โหลดค่าที่บันทึกไว้ ----------
    setActive(validate(BUILTIN[0]), false);
    try {
        const s = JSON.parse(localStorage.getItem(LS_KEY));
        if (s && typeof s === 'object') {
            (Array.isArray(s.custom) ? s.custom : []).slice(0, 30).forEach(c => { const v = validate(c); if (v.ok && !BUILTIN_IDS.includes(v.preset.id) && !store.custom.some(x => x.id === v.preset.id)) store.custom.push(v.preset); });
            const want = String(s.active || 'ours');
            const raw = R.get(want);
            if (raw) { const v = validate(raw); if (v.ok) { setActive(v, false); store.active = want; } }
        }
    } catch (e) { }

    window.mapddRules = R;
})();
