        (function () {
            const $ = id => document.getElementById(id);
            const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
            try { $('name').value = localStorage.getItem('mapdd_name') || ''; } catch (e) { }
            const nameOk = () => { const n = $('name').value.trim().slice(0, 24); if (!n) { $('err').textContent = 'ใส่ชื่อที่แสดงก่อน'; $('name').focus(); return null; } try { localStorage.setItem('mapdd_name', n); } catch (e) { } return n; };
            fetch('healthz').then(r => r.ok ? r.text() : Promise.reject()).then(t => { if (t.trim() !== 'ok') throw 0; $('status').textContent = '● เซิร์ฟเวอร์ห้องพร้อมใช้งาน'; $('status').className = 'status ok'; })
                .catch(() => { $('status').textContent = '● หน้านี้ไม่ได้เปิดจากเซิร์ฟเวอร์ห้อง (เช่น เปิดจาก GitHub Pages) จึงสร้าง/เข้าห้องไม่ได้ ใช้แอปแบบออฟไลน์ได้ตามปกติที่ index.html'; $('status').className = 'status bad'; });
            $('create').onclick = () => {
                const n = nameOk(); if (!n) return;
                try { sessionStorage.setItem('mapdd_host_req', JSON.stringify({ name: $('rName').value.trim() || 'ห้องผจญภัย', max: Number($('rMax').value), policy: $('rPol').value, password: $('rPw').value })); } catch (e) { }
                location.href = 'index.html?host=1';
            };
            $('join').onclick = () => {
                const n = nameOk(); if (!n) return;
                const c = $('jCode').value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
                if (c.length !== 6) { $('err').textContent = 'รหัสห้องต้องมี 6 ตัวอักษร'; return; }
                try { sessionStorage.setItem('mapdd_join_pw', $('jPw').value); } catch (e) { }
                location.href = 'player.html?room=' + c;
            };
            try {
                const a = JSON.parse(localStorage.getItem('mapdd_recent')) || [];
                if (a.length) $('recent').innerHTML = '<label>ห้องล่าสุด</label>' + a.map(x => `<a href="${x.role === 'dm' ? 'index.html' : 'player.html?room=' + encodeURIComponent(x.code)}"><span>${esc(x.name || x.code)} <small>${esc(x.code)}</small></span><small>${x.role === 'dm' ? 'DM' : 'ผู้เล่น'}</small></a>`).join('');
            } catch (e) { }
        })();
