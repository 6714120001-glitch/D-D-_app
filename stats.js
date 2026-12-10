/* js/features/stats.js — ค่าสเตตัส STR/DEX/CON/INT/WIS/CHA + สูตรกติกาในบ้านในแผงรายละเอียดหมุด */
(function () {
    'use strict';
    const KEYS = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];
    const RL = () => window.mapddRules;   // สูตรทั้งหมดมาจาก rules.js (พรีเซตกฎที่ DM เลือก)
    const ck = (k, v) => RL().check(k, v);

    function ensureHr(t) {
        if (!t.hr) {
            const d = RL().stat.def, st = {};
            KEYS.forEach(k => { st[k] = d; });
            const checks = {}; KEYS.forEach(k => checks[k] = ck(k, d));
            t.hr = { st, dmg: 0, checks, baseHp: t.maxHp || 10, baseMp: t.maxMp || 0 };
        }
        return t.hr;
    }

    function recalc(t, adjustCur) {
        const hr = ensureHr(t);
        const oldMaxHp = Number(t.maxHp) || 0;
        const oldMaxMp = Number(t.maxMp) || 0;
        const lv = Math.max(1, Number(t.level) || 1);
        KEYS.forEach(k => hr.checks[k] = ck(k, Number(hr.st[k]) || 0));
        hr.dmg = RL().phys(hr.st, lv).stPart;
        t.maxHp = RL().hpMax(hr.baseHp, lv, hr.st);
        t.maxMp = RL().mpMax(hr.baseMp, lv, hr.st);
        if (adjustCur) {
            const dHp = t.maxHp - oldMaxHp;
            const dMp = t.maxMp - oldMaxMp;
            if (dHp !== 0) t.hp = Math.max(0, Math.min(t.maxHp, (Number(t.hp) || 0) + dHp));
            else t.hp = Math.min(t.hp, t.maxHp);
            if (dMp !== 0) t.mp = Math.max(0, Math.min(t.maxMp, (Number(t.mp) || 0) + dMp));
            else t.mp = Math.min(t.mp, t.maxMp);
        } else {
            t.hp = Math.min(t.hp, t.maxHp);
            t.mp = Math.min(t.mp, t.maxMp);
        }
    }
    window.mapddRecalcStats = recalc;

    window.mapddSetStat = function (id, key, val) {
        const t = state.tokens.find(x => x.id === id);
        if (!t) return;
        const hr = ensureHr(t);
        hr.st[key] = Math.max(RL().stat.min, Math.min(RL().stat.max, Math.round(Number(val) || 0)));
        recalc(t, true);
        renderAll(); saveToLocalStorage();
    };

    const origField = window.updateTokenField;
    window.updateTokenField = function (id, field, value) {
        origField.apply(this, arguments);
        const t = state.tokens.find(x => x.id === id);
        if (!t || !t.hr) return;
        if (field === 'level') { recalc(t, true); renderAll(); saveToLocalStorage(); }
        if (field === 'maxHp') t.hr.baseHp = Math.max(0, t.maxHp - RL().hpExtra(t.level || 1, t.hr.st));
        if (field === 'maxMp') t.hr.baseMp = Math.max(0, t.maxMp - RL().mpExtra(t.level || 1, t.hr.st));
    };

    const origInspector = window.renderInspector;
    window.renderInspector = function () {
        origInspector.apply(this, arguments);
        const t = getSelectedToken();
        if (!t) return;
        const hr = ensureHr(t);
        const sg = n => (n >= 0 ? '+' : '') + n;
        const cx = window.mapddCx;
        const cells = KEYS.map(k => {
            const c = cx ? cx.checkTotal(t, k) : hr.checks[k];
            return `
            <div class="bg-vtt-bg border border-vtt-border rounded-xl p-1.5 text-center">
                <div class="text-[10px] font-bold text-slate-400">${k}</div>
                <input type="number" min="${RL().stat.min}" max="${RL().stat.max}" value="${Number(hr.st[k]) || 0}" onchange="mapddSetStat('${t.id}','${k}',this.value)" class="w-full bg-transparent text-center text-sm font-bold text-white focus:outline-none">
                <button onclick="mapddCxRollCheck ? mapddCxRollCheck('${t.id}','${k}') : showToast('${t.name} ทอยเช็ก ${k}: 1d20 (${1 + Math.floor(Math.random() * 20)}) ${sg(c)}')" class="w-full mt-0.5 py-0.5 rounded bg-vtt-card hover:bg-amber-500/20 text-[10px] text-amber-300 font-semibold" title="คลิกเพื่อทอยเช็ก ${k}">เช็ก ${sg(c)} 🎲</button>
            </div>`;
        }).join('');
        const dmg = cx ? cx.physDmgBonus(t, t.cx || {}).total : hr.dmg;
        const html = `
        <div class="bg-vtt-card border border-vtt-border rounded-2xl p-3 space-y-2">
            <div class="flex items-center justify-between">
                <h4 class="text-xs font-bold text-amber-400">ค่าสเตตัส (กฎ: ${escapeHtml(RL().activeName)})</h4>
                <span class="text-[11px] font-semibold text-rose-300">ดาเมจ ${sg(dmg)}</span>
            </div>
            <div class="grid grid-cols-3 gap-1.5">${cells}</div>
            <p class="text-[10px] text-slate-500">HP/MP สูงสุดคำนวณตามกฎที่ใช้อยู่ (แก้ได้ที่ ตั้งค่า DM → ⚙️ กฎและสูตรคำนวณ) · ปรับ HP/MP ปัจจุบันตามส่วนต่างให้ทันที</p>
        </div>`;
        document.getElementById('inspectorContent').insertAdjacentHTML('beforeend', html);
    };
})();
