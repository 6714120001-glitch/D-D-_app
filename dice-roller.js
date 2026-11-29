/* js/features/dice-roller.js — ลูกเต๋า 3D ลอยทับจอ (ไฟล์อิสระ ไม่อ่าน/ไม่แก้ตัวแปรของแอป)
   ใช้งาน: ส่งเหตุการณ์
     window.dispatchEvent(new CustomEvent('mapdd:roll', { detail: {
        dice:  [{ s: 6, r: 4 }, { s: 6, r: 2, dim: true }],   // s = จำนวนหน้า (4/6/8/10/12/20), r = ค่าที่ออก, dim = ลูกที่ไม่ถูกเลือก (จาง)
        label: 'ชื่อ · สกิล',   // ป้ายด้านบน (ไม่บังคับ)
        text:  'ดาเมจ 11',      // ข้อความผลลัพธ์ที่โชว์หลังเต๋าหยุด (ไม่บังคับ)
        done:  () => {...}      // เรียกเมื่อแอนิเมชันจบ/ถูกข้าม/ปิดอยู่ (ไม่บังคับ)
     } }))
   ไฟล์นี้ "ไม่สุ่มค่าเอง" แค่เล่นแอนิเมชันให้เต๋าไปหยุดที่หน้าที่ส่งมา · ตั้ง detail.handled = true เมื่อรับงานแล้ว
   ลบไฟล์นี้ออกได้โดยไม่กระทบส่วนอื่น (ผู้เรียกจะทำงานต่อทันทีเมื่อไม่มีใครรับเหตุการณ์)
   แตะ/คลิกที่ใดก็ได้ หรือกด Esc ระหว่างเล่น = ข้ามแอนิเมชัน (ไม่ขวางการคลิกปกติ)
   ตัวควบคุม: window.mapddDice = { play(detail), skip(), enabled, setEnabled(bool) } */
(function () {
    'use strict';
    const KEY = 'mapdd_dice_v1';
    let on = true;
    try { const r = JSON.parse(localStorage.getItem(KEY)); if (r && r.on === false) on = false; } catch (e) { }
    const saveOn = () => { try { localStorage.setItem(KEY, JSON.stringify({ on })); } catch (e) { } };

    // ---------- เรขาคณิตเต๋า 3D (ย้ายมาจาก D&D Companion) ----------
        const PAL=[[205,24,30],[30,90,200],[30,140,70],[130,60,190],[70,70,80],[225,115,20]];
        const sub=(a,b)=>a.map((x,i)=>x-b[i]);
    const crs=(u,w)=>[u[1]*w[2]-u[2]*w[1],u[2]*w[0]-u[0]*w[2],u[0]*w[1]-u[1]*w[0]];
    function mkDie(V,faces,nums,up){const m=Math.max(...V.map(v=>Math.hypot(...v)));V=V.map(v=>v.map(x=>x/m));
     return{V,F:faces.map((i,k)=>{const c=[0,1,2].map(j=>i.reduce((s,q)=>s+V[q][j],0)/i.length);
      let n=crs(sub(V[i[1]],V[i[0]]),sub(V[i[2]],V[i[0]]));const l=Math.hypot(...n);n=n.map(x=>x/l);
      if(n[0]*c[0]+n[1]*c[1]+n[2]*c[2]<0)n=n.map(x=>-x);
      const a=V[i[0]],b=V[i[1]],t=up=="e"?[0,1,2].map(j=>(a[j]+b[j])/2):a;
      return{i,c,nrm:n,n:nums[k],t,d:sub(t,c)}})}}
    const PH=(1+Math.sqrt(5))/2;
    function dodeca(){const p=PH,q=1/PH,V=[];
     for(const x of[-1,1])for(const y of[-1,1])for(const z of[-1,1])V.push([x,y,z]);
     for(const s of[-1,1])for(const t of[-1,1]){V.push([0,s*q,t*p]);V.push([s*q,t*p,0]);V.push([t*p,0,s*q])}
     const base=[[0,p,1],[0,p,-1],[1,0,p],[-1,0,p],[p,1,0],[p,-1,0]],N=[...base,...base.map(v=>v.map(x=>-x))];
     const F=N.map(n=>{const dt=V.map(v=>v[0]*n[0]+v[1]*n[1]+v[2]*n[2]),mx=Math.max(...dt);
      const idx=V.map((_,i)=>i).filter(i=>dt[i]>mx-1e-6),c=[0,1,2].map(j=>idx.reduce((s,i)=>s+V[i][j],0)/idx.length);
      const ln=Math.hypot(...n),nn=n.map(x=>x/ln),u0=sub(V[idx[0]],c),ul=Math.hypot(...u0),u=u0.map(x=>x/ul),w=crs(nn,u);
      const ang=i=>{const A=sub(V[i],c);return Math.atan2(A[0]*w[0]+A[1]*w[1]+A[2]*w[2],A[0]*u[0]+A[1]*u[1]+A[2]*u[2])};
      return idx.sort((x,y)=>ang(x)-ang(y))});
     return mkDie(V,F,[1,2,3,4,5,6,12,11,10,9,8,7],"v")}
    function trapezo(){const a=.22,U=k=>[Math.cos(k*2*Math.PI/5),Math.sin(k*2*Math.PI/5),a],L=k=>[Math.cos((k*2+1)*Math.PI/5),Math.sin((k*2+1)*Math.PI/5),-a];
     const n=crs(sub(U(1),U(0)),sub(L(0),U(0))),h=a+n[0]/n[2];
     const V=[[0,0,h],[0,0,-h],...[0,1,2,3,4].map(U),...[0,1,2,3,4].map(L)],F=[];
     for(let k=0;k<5;k++)F.push([0,2+k,7+k,2+(k+1)%5]);
     for(let k=0;k<5;k++)F.push([1,7+k,2+(k+1)%5,7+(k+1)%5]);
     return mkDie(V,F,[1,3,5,7,9,4,2,10,8,6],"v")}
    const DIE={
     4:mkDie([[1,1,1],[1,-1,-1],[-1,1,-1],[-1,-1,1]],[[0,1,2],[0,3,1],[0,2,3],[1,3,2]],[1,2,3,4],"v"),
     6:mkDie([[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]],[[0,1,2,3],[4,5,6,7],[0,1,5,4],[2,3,7,6],[1,2,6,5],[0,3,7,4]],[1,6,2,5,3,4],"e"),
     8:mkDie([[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]],[[0,2,4],[2,1,4],[1,3,4],[3,0,4],[2,0,5],[1,2,5],[3,1,5],[0,3,5]],[1,2,3,4,6,5,8,7],"v"),
     10:trapezo(),12:dodeca(),
     20:mkDie([[-1,PH,0],[1,PH,0],[-1,-PH,0],[1,-PH,0],[0,-1,PH],[0,1,PH],[0,-1,-PH],[0,1,-PH],[PH,0,-1],[PH,0,1],[-PH,0,-1],[-PH,0,1]],
      [[0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],[1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],[3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],[4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1]],
      [1,13,7,19,5,15,9,17,3,11,20,8,14,2,18,6,12,4,16,10],"v")};
    (()=>{const F=DIE[20].F,seen=new Set(),ord=[1,13,7,19,5,15,9,17,3,11];let k=0;
     F.forEach((f,i)=>{if(seen.has(i))return;const j=F.findIndex(g=>g.nrm.every((x,q)=>Math.abs(x+f.nrm[q])<1e-6));
      f.n=ord[k];F[j].n=21-ord[k];k++;seen.add(i);seen.add(j)})})();
        const TS={4:.16,6:.15,8:.12,10:.085,12:.1,20:.1,mom:.13},RS={4:.4,6:.3,8:.38,10:.36,12:.36,20:.36,mom:.38};
    const I3=[[1,0,0],[0,1,0],[0,0,1]];
    const mul=(A,B)=>A.map(r=>[0,1,2].map(j=>r[0]*B[0][j]+r[1]*B[1][j]+r[2]*B[2][j]));
    const mv=(M,v)=>M.map(r=>r[0]*v[0]+r[1]*v[1]+r[2]*v[2]);
    function axM(a,t){const l=Math.hypot(...a)||1,[x,y,z]=a.map(q=>q/l),c=Math.cos(t),s=Math.sin(t),u=1-c;
     return[[c+x*x*u,x*y*u-z*s,x*z*u+y*s],[y*x*u+z*s,c+y*y*u,y*z*u-x*s],[z*x*u-y*s,z*y*u+x*s,c+z*z*u]]}
    function target(f){const n=f.nrm,ax=[n[1],-n[0],0];
     const A=Math.hypot(ax[0],ax[1])<1e-6?(n[2]>0?I3:axM([1,0,0],Math.PI)):axM(ax,Math.acos(Math.max(-1,Math.min(1,n[2]))));
     const v=mv(A,f.d);return mul(axM([0,0,1],Math.atan2(v[0],v[1])),A)}

    const SIDES = [4, 6, 8, 10, 12, 20], MAXDICE = 12;
    const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
    const eo3 = t => 1 - Math.pow(1 - t, 3);
    const rr = (a, b) => a + Math.random() * (b - a);
    const SIDE_COL = { 4: 3, 6: 0, 8: 1, 10: 2, 12: 5, 20: 4 };   // สีเต๋าตามชนิด (ดัชนีใน PAL)
    const colorOf = (d, landed) => d.dim && landed ? [92, 92, 100]
        : (landed && d.s === 20 && d.r === 20) ? [232, 170, 0]
        : (landed && d.s === 20 && d.r === 1) ? [120, 120, 120] : PAL[SIDE_COL[d.s]];

    // ---------- จัดวาง + เส้นทางการเคลื่อนที่ (ฟังก์ชันล้วน ทดสอบได้) ----------
    function layout(n, w, h) {
        const U = Math.min(w, h), cols = n <= 3 ? n : n <= 8 ? 4 : 6, rows = Math.ceil(n / cols);
        const base0 = U * (n <= 1 ? 0.11 : n <= 3 ? 0.095 : n <= 6 ? 0.075 : 0.06);
        const gap = Math.min(base0 * 3, (w * 0.92) / cols, (h * 0.5) / rows);   // ขนาดช่อง = "ความกว้างผืนผ้าใบ" W ของเต๋า 1 ลูก
        const slots = [];
        for (let i = 0; i < n; i++) {
            const r = Math.floor(i / cols), c = i % cols, cnt = r === rows - 1 ? n - r * cols : cols;
            slots.push({ x: w / 2 + (c - (cnt - 1) / 2) * gap + rr(-.1, .1) * gap, y: h / 2 + (r - (rows - 1) / 2) * gap * 0.95 + rr(-.1, .1) * gap });
        }
        return { gap, slots };
    }
    function makeDie(spec, i, n, slot, gap, w, h, baseAng) {
        const D = DIE[spec.s], face = D.F.find(f => f.n === spec.r);
        const ang = baseAng + rr(-.45, .45), dist = Math.hypot(w, h) / 2 + gap * 1.5;
        const sx = w / 2 + Math.cos(ang) * dist, sy = h / 2 + Math.sin(ang) * dist;
        const dx = slot.x - sx, dy = slot.y - sy, dl = Math.hypot(dx, dy) || 1, R = gap * RS[spec.s];
        return {
            s: spec.s, r: spec.r, dim: !!spec.dim, Rt: target(face),
            sx, sy, tx: slot.x, ty: slot.y, lx: slot.x - dx / dl * R * 0.8, ly: slot.y - dy / dl * R * 0.8,   // จุดที่ตกถึงพื้น (ก่อนไถลเข้าช่อง)
            ax: [rr(-.5, .5), rr(-.5, .5), rr(-.4, .6)], th: rr(3, 6) * Math.PI,
            kax: [rr(-1, 1), rr(-1, 1), rr(-1, 1)], kamp: rr(.35, .7) * (Math.random() < .5 ? -1 : 1),
            delay: i * rr(55, 90), dur: (1000 + 120 * Math.min(n, 6)) * rr(.9, 1.12)
        };
    }
    function poseAt(d, ms) {   // ตำแหน่ง/ขนาด/การหมุนของเต๋า ณ เวลา ms (u=1 → อยู่ที่ช่องและหงายหน้าที่ถูกต้องเป๊ะ)
        const u = clamp01((ms - d.delay) / d.dur), T = 0.45;
        let x, y, k, h = 0;
        if (u < T) {   // โยนเข้ามาจากขอบจอ ตัวใหญ่ (ใกล้กล้อง) แล้วเล็กลงตอนตกพื้น
            const q = u / T, e = 1 - (1 - q) * (1 - q);
            x = d.sx + (d.lx - d.sx) * e; y = d.sy + (d.ly - d.sy) * e; k = 1 + 0.9 * (1 - q);
        } else {       // ไถลต่อไปที่ช่อง พร้อมกระเด้งซ้ำ ๆ ที่แรงลดลง
            const v = (u - T) / (1 - T), sl = eo3(v);
            x = d.lx + (d.tx - d.lx) * sl; y = d.ly + (d.ty - d.ly) * sl;
            h = Math.pow(1 - v, 1.6) * Math.abs(Math.sin(v * Math.PI * 2.5)); k = 1 + 0.32 * h;
        }
        const M = mul(axM(d.kax, d.kamp * h), mul(axM(d.ax, d.th * (1 - eo3(u))), d.Rt));
        return { x, y, k, M, u, h };
    }

    // ---------- วาด ----------
    function drawDie(g, d, p, gap, landed) {
        const D = DIE[d.s], W = gap * p.k, R = W * RS[d.s], L = [.3, .5, .8], col = colorOf(d, landed);
        g.save();
        g.globalAlpha *= d.dim && landed ? .55 : 1;
        g.fillStyle = 'rgba(0,0,0,' + (.3 / p.k).toFixed(3) + ')';   // เงาใต้เต๋า (จางลงเมื่อลอยสูง)
        g.beginPath(); g.ellipse(p.x, p.y + R * (0.95 + (p.k - 1) * .6), R * .85, R * .26, 0, 0, 7); g.fill();
        const P = v => { const q = mv(p.M, v), kk = 3.2 / (3.2 - q[2]); return [p.x + q[0] * R * kk, p.y - q[1] * R * kk]; };
        D.F.forEach(f => {
            const n = mv(p.M, f.nrm); if (n[2] <= .02) return;
            const pts = f.i.map(k => P(D.V[k])), sh = .45 + .55 * Math.max(0, n[0] * L[0] + n[1] * L[1] + n[2] * L[2]);
            g.beginPath(); pts.forEach((q, j) => j ? g.lineTo(q[0], q[1]) : g.moveTo(q[0], q[1])); g.closePath();
            g.fillStyle = `rgb(${col[0] * sh | 0},${col[1] * sh | 0},${col[2] * sh | 0})`; g.fill();
            g.lineWidth = Math.max(1, W / 110); g.lineJoin = 'round'; g.strokeStyle = 'rgba(0,0,0,.45)'; g.stroke();
            const cc = P(f.c), vv = P(f.t), sz = W * TS[d.s] * n[2] + W * .025;
            g.save(); g.translate(cc[0], cc[1]); g.rotate(Math.atan2(vv[0] - cc[0], -(vv[1] - cc[1])));
            g.fillStyle = '#fff'; g.font = `700 ${sz}px system-ui,sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
            g.fillText(f.n, 0, sz * .08);
            if (f.n == 6 || f.n == 9) g.fillRect(-sz * .28, sz * .5, sz * .56, sz * .07);
            g.restore();
        });
        g.restore();
    }
    function pill(g, text, x, y, px, a) {
        if (!text || a <= 0) return;
        g.save(); g.globalAlpha = a; g.font = `600 ${px}px system-ui,sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
        const tw = g.measureText(text).width + px, ph = px * 1.7;
        g.fillStyle = 'rgba(11,14,20,.88)'; g.beginPath();
        if (g.roundRect) g.roundRect(x - tw / 2, y - ph / 2, tw, ph, px * .5); else g.rect(x - tw / 2, y - ph / 2, tw, ph);
        g.fill(); g.fillStyle = '#fbbf24'; g.fillText(text, x, y + px * .05); g.restore();
    }

    // ---------- ตัวเล่น ----------
    let cv = null, g = null, raf = 0, run = null;
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    function ensureCanvas() {
        if (cv) return true;
        try {
            cv = document.createElement('canvas'); cv.id = 'mapddDiceLayer';
            cv.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:55;display:none';
            document.body.appendChild(cv); g = cv.getContext('2d');
            return !!g;
        } catch (e) { cv = null; return false; }
    }
    function fit() {
        const dpr = window.devicePixelRatio || 1;
        cv.width = Math.round(window.innerWidth * dpr); cv.height = Math.round(window.innerHeight * dpr);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function end() {   // จบ: ซ่อนผืนผ้าใบแล้วเรียก done ครั้งเดียว
        const r = run; run = null;
        if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
        raf = 0;
        if (cv) { try { g.clearRect(0, 0, window.innerWidth, window.innerHeight); } catch (e) { } cv.style.display = 'none'; }
        if (r) { clearTimeout(r.guard); try { r.done && r.done(); } catch (e) { console.error(e); } }
    }
    function frame() {
        raf = 0;
        if (!run) return;
        const ms = now() - run.t0, w = window.innerWidth, h = window.innerHeight;
        if (ms >= run.total) return end();
        g.clearRect(0, 0, w, h);
        const fade = ms > run.settle + run.hold ? 1 - clamp01((ms - run.settle - run.hold) / run.fadeMs) : 1;
        g.save(); g.globalAlpha = fade;
        run.dice.forEach(d => { if (ms < d.delay) return; const p = poseAt(d, ms); drawDie(g, d, p, run.gap, p.u >= 1); });
        const px = Math.max(12, run.gap * .17);
        pill(g, run.label, w / 2, run.top, px, clamp01((ms - 120) / 250));
        pill(g, run.text, w / 2, run.bottom, px * 1.45, clamp01((ms - run.settle) / 220));
        g.restore();
        raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(frame) : 0;
    }
    function play(d) {
        const done = d && typeof d.done === 'function' ? d.done : null;
        let list = d && Array.isArray(d.dice) ? d.dice.filter(x => x && SIDES.includes(Number(x.s)) && Number.isInteger(Number(x.r)) && x.r >= 1 && x.r <= x.s)
            .map(x => ({ s: Number(x.s), r: Number(x.r), dim: !!x.dim })) : [];
        const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (!on || reduce || !list.length || !ensureCanvas()) { if (done) done(); return; }
        if (run) end();   // ทอยใหม่ระหว่างเล่น: จบอันเก่าทันที
        list = list.slice(0, MAXDICE);
        const w = window.innerWidth, h = window.innerHeight, n = list.length, L = layout(n, w, h), baseAng = rr(0, Math.PI * 2);
        const dice = list.map((s, i) => makeDie(s, i, n, L.slots[i], L.gap, w, h, baseAng));
        const settle = Math.max(...dice.map(x => x.delay + x.dur)), hold = n > 6 ? 700 : 950, fadeMs = 350;
        const rows = Math.ceil(n / (n <= 3 ? n : n <= 8 ? 4 : 6));
        run = {
            dice, gap: L.gap, settle, hold, fadeMs, total: settle + hold + fadeMs, done, t0: now(),
            label: d.label ? String(d.label).slice(0, 80) : '', text: d.text ? String(d.text).slice(0, 80) : '',
            top: h / 2 - (rows / 2) * L.gap * .95 - L.gap * .55, bottom: h / 2 + (rows / 2) * L.gap * .95 + L.gap * .55
        };
        run.guard = setTimeout(end, run.total + 1500);   // กันเบราว์เซอร์หยุด rAF (แท็บถูกซ่อน) แล้วค้าง
        fit(); cv.style.display = 'block';
        raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(frame) : 0;
    }

    window.addEventListener('mapdd:roll', e => { const d = e.detail; if (!d) return; d.handled = true; play(d); });
    const skip = () => { if (run) end(); };
    window.addEventListener('pointerdown', skip, true);
    window.addEventListener('keydown', e => { if (e.key === 'Escape') skip(); }, true);
    window.addEventListener('resize', () => { if (run && cv) fit(); });
    window.mapddDice = { play, skip, get enabled() { return on; }, setEnabled(v) { on = !!v; saveOn(); if (!on) skip(); }, _t: { layout, makeDie, poseAt, DIE, target, mv, MAXDICE } };
})();
