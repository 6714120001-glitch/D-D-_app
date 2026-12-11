<# :
@echo off
chcp 65001 >nul
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "$scriptDir = '%~dp0'; Invoke-Expression ([System.IO.File]::ReadAllText('%~f0', [System.Text.Encoding]::UTF8))"
exit /b
#>

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

# ============================================================
#  ตั้งค่า (แก้ตรงนี้ที่เดียว)
# ============================================================
$PORT       = 3000
$LOCAL_URL  = "http://127.0.0.1:$PORT"      # ใช้ 127.0.0.1 แทน localhost เพื่อเลี่ยงปัญหา IPv6 (::1) (ใช้ตอนเปิด tunnel/เช็กเซิร์ฟเวอร์)
$DM_URL     = "http://localhost:$PORT/"     # หน้าของ DM เปิดผ่าน localhost เสมอ = โดเมนคงที่ ข้อมูลในเบราว์เซอร์ (หมุด กฎ ประวัติทอย กุญแจห้อง) ไม่หายเวลารีสตาร์ต
$PROTOCOL   = "http2"                        # ใช้ http2 (TCP 443) เผื่อเครือข่ายบล็อก QUIC (UDP 7844)
$READY_WAIT = 90                             # รอ tunnel พร้อมสูงสุดกี่วินาที

# บังคับย้ายตำแหน่งการทำงานมาที่โฟลเดอร์ของไฟล์ .bat
if ($scriptDir) { Set-Location -Path $scriptDir }

# ============================================================
#  ความปลอดภัย: กันเปิดซ้ำ (single instance)
# ============================================================
$createdNew = $false
$script:mutex = New-Object System.Threading.Mutex($true, "Local\DnDBattleMapControlPanel", [ref]$createdNew)
if (-not $createdNew) {
    [void][System.Windows.Forms.MessageBox]::Show("โปรแกรมนี้เปิดอยู่แล้ว", "D&D Battle Map")
    exit
}

# ============================================================
#  ความปลอดภัย: เก็บ log ในโฟลเดอร์ส่วนตัวของผู้ใช้ (ไม่ใช่ %TEMP% ที่ทุกโปรแกรมอ่านได้)
#  และลบทิ้งเมื่อหยุด/ปิดโปรแกรม (log มีลิงก์สาธารณะอยู่)
# ============================================================
$script:workDir = Join-Path $env:LOCALAPPDATA "dnd_battlemap_tunnel"
New-Item -ItemType Directory -Force -Path $script:workDir | Out-Null
$script:errLog = Join-Path $script:workDir "cf_err.log"
$script:outLog = Join-Path $script:workDir "cf_out.log"
# ไฟล์ที่บอกเซิร์ฟเวอร์ว่าลิงก์สาธารณะตอนนี้คืออะไร (อยู่ใน ./data ซึ่งแชร์เข้าคอนเทนเนอร์) หน้า DM ใช้สร้างลิงก์เชิญผู้เล่น
$script:pubFile = Join-Path (Join-Path (Get-Location) "data") "public_url.txt"

# ============================================================
#  UI
# ============================================================
$form = New-Object System.Windows.Forms.Form
$form.Text = "D&D Battle Map - Server Control"
$form.Size = New-Object System.Drawing.Size(540, 470)
$form.StartPosition = "CenterScreen"
$form.FormBorderStyle = "FixedDialog"
$form.MaximizeBox = $false
$form.BackColor = [System.Drawing.Color]::FromArgb(30, 33, 40)
$form.ForeColor = [System.Drawing.Color]::White

$fontTitle = New-Object System.Drawing.Font("Segoe UI", 13, [System.Drawing.FontStyle]::Bold)
$fontBtn   = New-Object System.Drawing.Font("Segoe UI", 9.5, [System.Drawing.FontStyle]::Bold)
$fontText  = New-Object System.Drawing.Font("Consolas", 9.5)

$lblTitle = New-Object System.Windows.Forms.Label
$lblTitle.Text = "D&&D BATTLE MAP - CONTROL PANEL"
$lblTitle.Font = $fontTitle
$lblTitle.AutoSize = $true
$lblTitle.Location = New-Object System.Drawing.Point(20, 15)
$form.Controls.Add($lblTitle)

$txtUrl = New-Object System.Windows.Forms.TextBox
$txtUrl.Location = New-Object System.Drawing.Point(20, 52)
$txtUrl.Size = New-Object System.Drawing.Size(395, 28)
$txtUrl.Font = $fontText
$txtUrl.ReadOnly = $true
$txtUrl.Text = "กดปุ่ม Start เพื่อสร้างลิงก์ออนไลน์..."
$form.Controls.Add($txtUrl)

$btnCopy = New-Object System.Windows.Forms.Button
$btnCopy.Text = "Copy Link"
$btnCopy.Location = New-Object System.Drawing.Point(422, 50)
$btnCopy.Size = New-Object System.Drawing.Size(85, 28)
$btnCopy.BackColor = [System.Drawing.Color]::FromArgb(59, 130, 246)
$btnCopy.FlatStyle = "Flat"
$btnCopy.FlatAppearance.BorderSize = 0
$btnCopy.Cursor = [System.Windows.Forms.Cursors]::Hand
$form.Controls.Add($btnCopy)

function New-ActionButton($text, $x, $y, $w, $r, $g, $b) {
    $btn = New-Object System.Windows.Forms.Button
    $btn.Text = $text
    $btn.Location = New-Object System.Drawing.Point($x, $y)
    $btn.Size = New-Object System.Drawing.Size($w, 42)
    $btn.Font = $fontBtn
    $btn.BackColor = [System.Drawing.Color]::FromArgb($r, $g, $b)
    $btn.FlatStyle = "Flat"
    $btn.FlatAppearance.BorderSize = 0
    $btn.Cursor = [System.Windows.Forms.Cursors]::Hand
    return $btn
}

$btnStart  = New-ActionButton "1. Start Server && Tunnel" 20 92 238 22 163 74
$btnOpenDM = New-ActionButton "Open DM Host (กระดาน DM)" 269 92 238 124 58 237
$btnStop   = New-ActionButton "2. Stop All" 20 144 155 220 38 38
$btnStatus = New-ActionButton "3. Status && Logs" 186 144 155 71 85 105
$btnUpdate = New-ActionButton "4. Update" 352 144 155 217 119 6
$form.Controls.AddRange(@($btnStart, $btnOpenDM, $btnStop, $btnStatus, $btnUpdate))

$txtLog = New-Object System.Windows.Forms.TextBox
$txtLog.Location = New-Object System.Drawing.Point(20, 200)
$txtLog.Size = New-Object System.Drawing.Size(487, 210)
$txtLog.Multiline = $true
$txtLog.ScrollBars = "Vertical"
$txtLog.ReadOnly = $true
$txtLog.Font = $fontText
$txtLog.BackColor = [System.Drawing.Color]::FromArgb(17, 19, 24)
$txtLog.ForeColor = [System.Drawing.Color]::FromArgb(209, 213, 219)
$form.Controls.Add($txtLog)

function Append-Log($msg) {
    if ([string]::IsNullOrWhiteSpace($msg)) { return }
    $txtLog.AppendText($msg + "`r`n")
    $txtLog.SelectionStart = $txtLog.Text.Length
    $txtLog.ScrollToCaret()
}

# ============================================================
#  Helper functions
# ============================================================

# รันคำสั่ง native แล้วคืนเป็นข้อความธรรมดา
# (แก้ปัญหา NativeCommandError สีแดง ที่เกิดจาก stderr ของ docker ถูกแปลงเป็น ErrorRecord)
function Invoke-Native([scriptblock]$sb) {
    $ErrorActionPreference = "Continue"
    $lines = & $sb 2>&1 | ForEach-Object { $_.ToString() }
    return ($lines -join "`r`n").Trim()
}

# เช็กว่า URL ตอบกลับหรือไม่ (คืน HTTP status code, 0 = เชื่อมต่อไม่ได้)
function Get-HttpStatus($url, $timeoutSec) {
    try {
        $r = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec $timeoutSec -ErrorAction Stop
        return [int]$r.StatusCode
    } catch {
        if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
        return 0
    }
}

# รอให้เซิร์ฟเวอร์ใน Docker พร้อมรับ request ก่อนค่อยเปิด tunnel
function Wait-LocalServer([int]$seconds) {
    $deadline = (Get-Date).AddSeconds($seconds)
    while ((Get-Date) -lt $deadline) {
        if ((Get-HttpStatus $LOCAL_URL 2) -gt 0) { return $true }
        Start-Sleep -Milliseconds 500
        [System.Windows.Forms.Application]::DoEvents()
    }
    return $false
}

# ปิดเฉพาะ cloudflared ที่ "เราเปิดเอง" (ไม่ฆ่า tunnel อื่นของเครื่อง)
function Stop-Tunnel {
    if ($script:cfProcess) {
        try {
            if (-not $script:cfProcess.HasExited) { Stop-Process -Id $script:cfProcess.Id -Force -ErrorAction SilentlyContinue }
        } catch {}
        $script:cfProcess = $null
    }
}

# ลบ log ที่มีลิงก์สาธารณะ (และไฟล์ลิงก์ที่ให้เซิร์ฟเวอร์อ่าน)
function Clear-TunnelLogs {
    foreach ($f in @($script:errLog, $script:outLog, $script:pubFile)) {
        if (Test-Path $f) { Remove-Item $f -Force -ErrorAction SilentlyContinue }
    }
}

# ============================================================
#  สถานะเริ่มต้น
# ============================================================
$script:cfProcess  = $null
$script:tunnelUrl  = $null
$script:registered = $false
$script:tickCount  = 0
$script:lastHint   = ""

Append-Log "Working Dir: $(Get-Location)"
if (-not (Test-Path "docker-compose.yml")) {
    Append-Log "[คำเตือน] ไม่พบไฟล์ docker-compose.yml ในโฟลเดอร์นี้! กรุณาย้ายไฟล์ .bat ไปไว้ในโฟลเดอร์โปรเจกต์"
}
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Append-Log "[คำเตือน] ไม่พบคำสั่ง docker กรุณาเปิด Docker Desktop / ติดตั้งก่อน"
}

# ============================================================
#  Timer: คอยอ่าน log ของ cloudflared และตรวจว่าลิงก์ใช้ได้จริงก่อนเปิดเบราว์เซอร์
# ============================================================
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1500
$timer.Add_Tick({
    $script:tickCount++
    $elapsed = [int]($script:tickCount * 1.5)

    $combined = ""
    if (Test-Path $script:errLog) { $combined += Get-Content $script:errLog -Raw -ErrorAction SilentlyContinue }
    if (Test-Path $script:outLog) { $combined += Get-Content $script:outLog -Raw -ErrorAction SilentlyContinue }

    # tunnel ตายกลางทาง
    if ($script:cfProcess -and $script:cfProcess.HasExited) {
        $timer.Stop()
        Append-Log "[Error] cloudflared หยุดทำงาน (exit code $($script:cfProcess.ExitCode)) log ล่าสุด:"
        Append-Log ((($combined -split "`r?`n") | Where-Object { $_ } | Select-Object -Last 8) -join "`r`n")
        $txtUrl.Text = "tunnel หยุดทำงาน"
        return
    }

    # 1) หาลิงก์
    if (-not $script:tunnelUrl -and $combined -match '(https://[a-zA-Z0-9-]+\.trycloudflare\.com)') {
        $script:tunnelUrl = $matches[1]
        Append-Log "ได้ลิงก์แล้ว กำลังรอ tunnel เชื่อมต่อ..."
    }

    # 2) รอ tunnel ลงทะเบียนกับ Cloudflare
    if ($script:tunnelUrl -and -not $script:registered -and $combined -match 'Registered tunnel connection') {
        $script:registered = $true
        Append-Log "tunnel เชื่อมต่อ Cloudflare แล้ว กำลังทดสอบลิงก์ (DNS/HTTP)..."
    }

    # 3) ทดสอบลิงก์จริง ถ้าตอบกลับถึงจะเปิดเบราว์เซอร์ (แก้ปัญหา DNS ยังไม่พร้อม)
    if ($script:registered) {
        $code = Get-HttpStatus $script:tunnelUrl 3
        if ($code -ge 200 -and $code -lt 400) {
            $timer.Stop()
            $txtUrl.Text = $script:tunnelUrl
            Set-Clipboard -Value $script:tunnelUrl
            try {
                New-Item -ItemType Directory -Force -Path (Split-Path $script:pubFile) | Out-Null
                [System.IO.File]::WriteAllText($script:pubFile, $script:tunnelUrl, (New-Object System.Text.UTF8Encoding($false)))
            } catch { Append-Log "[คำเตือน] เขียนไฟล์ลิงก์ไม่สำเร็จ: $($_.Exception.Message)" }
            Start-Process $DM_URL
            Append-Log ">>> พร้อมใช้งาน คัดลอกลิงก์ผู้เล่นแล้ว: $($script:tunnelUrl)"
            Append-Log "    หน้า DM เปิดที่ $DM_URL (ปุ่ม 'คัดลอกลิงก์ห้อง' ในหน้า DM จะใช้ลิงก์ Cloudflare ให้เอง)"
            Append-Log "    เตือน: ใครมีลิงก์นี้ก็เข้าได้ ส่งให้เฉพาะผู้เล่นที่ไว้ใจ และกด Stop All เมื่อเลิกเล่น"
            return
        } elseif ($code -gt 0) {
            $hint = "ลิงก์ตอบกลับ HTTP $code (tunnel ต่อได้ แต่เซิร์ฟเวอร์ปลายทางอาจยังไม่พร้อม)"
        } else {
            $hint = "ยังเข้าลิงก์ไม่ได้ (DNS ยังไม่พร้อมหรือกำลังต่อ) รออีกสักครู่..."
        }
        if ($hint -ne $script:lastHint) { Append-Log $hint; $script:lastHint = $hint }
    }

    # หมดเวลา
    if ($elapsed -ge $READY_WAIT) {
        $timer.Stop()
        if ($script:tunnelUrl) {
            $txtUrl.Text = $script:tunnelUrl
            Append-Log "[คำเตือน] รอ $READY_WAIT วินาทีแล้วลิงก์ยังทดสอบไม่ผ่าน: $($script:tunnelUrl)"
            Append-Log "ลอง: รอ 30 วินาทีแล้วเปิดใน Incognito / ipconfig /flushdns / ทดสอบจากมือถือ 4G"
        } else {
            Append-Log "[Error] รอเกิน $READY_WAIT วินาทีแล้วยังไม่ได้ลิงก์ log ล่าสุด:"
            Append-Log ((($combined -split "`r?`n") | Where-Object { $_ } | Select-Object -Last 10) -join "`r`n")
        }
    }
})

# ============================================================
#  ปุ่มต่าง ๆ
# ============================================================

# Copy Link
$btnCopy.Add_Click({
    if ($txtUrl.Text -like "https://*") {
        Set-Clipboard -Value $txtUrl.Text
        Append-Log "คัดลอกลิงก์หลักลง Clipboard แล้ว: $($txtUrl.Text)"
    }
})

# 1. Start
$btnStart.Add_Click({
    if (-not (Test-Path "docker-compose.yml")) {
        Append-Log "[Error] ยกเลิกการทำงาน: ไม่พบไฟล์ docker-compose.yml ในโฟลเดอร์ $(Get-Location)"
        return
    }

    # หา cloudflared ก่อน จะได้ไม่เสียเวลาเปิด docker ฟรี
    $cfCmd = Get-Command cloudflared -ErrorAction SilentlyContinue
    if (-not $cfCmd) {
        Append-Log "[Error] ไม่พบโปรแกรม cloudflared ในเครื่อง กรุณาติดตั้งก่อน"
        return
    }

    # ตรวจลายเซ็นดิจิทัลของ cloudflared (กันไฟล์ปลอม/ถูกแก้)
    try {
        $sig = Get-AuthenticodeSignature -FilePath $cfCmd.Source
        if ($sig.Status -ne "Valid") {
            Append-Log "[คำเตือน] cloudflared ไม่มีลายเซ็นที่ถูกต้อง ($($sig.Status)) ที่ $($cfCmd.Source)"
            Append-Log "          ควรดาวน์โหลดใหม่จากเว็บทางการของ Cloudflare เท่านั้น"
        } elseif ($sig.SignerCertificate.Subject -notmatch "Cloudflare") {
            Append-Log "[คำเตือน] ผู้เซ็นไฟล์ cloudflared ไม่ใช่ Cloudflare: $($sig.SignerCertificate.Subject)"
        }
    } catch {}

    $btnStart.Enabled = $false
    $timer.Stop()
    $txtUrl.Text = "กำลังเปิดระบบและสร้างลิงก์..."
    Append-Log "[1/3] กำลังเปิดคอนเทนเนอร์ (docker compose up -d: ถ้ามีอยู่แล้วจะเปิดต่อ ไม่สร้างใหม่) ..."
    [System.Windows.Forms.Application]::DoEvents()

    Append-Log (Invoke-Native { docker compose up -d })

    Append-Log "[2/3] รอเซิร์ฟเวอร์พร้อมที่ $LOCAL_URL ..."
    if (-not (Wait-LocalServer 30)) {
        Append-Log "[Error] เซิร์ฟเวอร์ไม่ตอบที่ $LOCAL_URL ยกเลิกการเปิด tunnel (ลองกด 3. Status && Logs)"
        $txtUrl.Text = "เซิร์ฟเวอร์ไม่พร้อม"
        $btnStart.Enabled = $true
        return
    }
    Append-Log "เซิร์ฟเวอร์พร้อมแล้ว"

    Append-Log "[3/3] กำลังเปิด Cloudflare Tunnel (protocol: $PROTOCOL)..."
    Stop-Tunnel
    Clear-TunnelLogs
    Start-Sleep -Milliseconds 300

    $script:tunnelUrl  = $null
    $script:registered = $false
    $script:lastHint   = ""
    $script:tickCount  = 0

    $script:cfProcess = Start-Process -FilePath $cfCmd.Source `
        -ArgumentList "tunnel", "--url", $LOCAL_URL, "--protocol", $PROTOCOL, "--no-autoupdate" `
        -RedirectStandardError $script:errLog `
        -RedirectStandardOutput $script:outLog `
        -WindowStyle Hidden `
        -PassThru

    $timer.Start()
    $btnStart.Enabled = $true
})

# เปิดหน้า DM Host: เปิดผ่าน localhost เสมอ (โดเมนคงที่ ข้อมูลของ DM ไม่หาย)
# ลิงก์เชิญผู้เล่นที่หน้า DM สร้างจะเป็นโดเมน Cloudflare เองผ่านไฟล์ลิงก์ (ถ้ากด Start แล้ว)
$btnOpenDM.Add_Click({
    Start-Process $DM_URL
    Append-Log "เปิดหน้ากระดาน DM: $DM_URL"
    if (-not ($txtUrl.Text -like "https://*")) { Append-Log "(ยังไม่ได้เปิด tunnel ลิงก์เชิญจะเป็น localhost ใช้ได้เฉพาะเครื่องนี้ ถ้าจะเชิญคนอื่นให้กด Start ก่อน)" }
})

# 2. Stop
$btnStop.Add_Click({
    $timer.Stop()
    Append-Log "กำลังปิด Cloudflare และหยุด Docker (ไม่ลบคอนเทนเนอร์ ข้อมูลห้องคงอยู่)..."
    [System.Windows.Forms.Application]::DoEvents()

    Stop-Tunnel
    Clear-TunnelLogs
    $script:tunnelUrl  = $null
    $script:registered = $false

    # stop = หยุดเฉยๆ คอนเทนเนอร์ยังอยู่ รอบหน้ากด Start เปิดต่อได้เลย ไม่ต้องสร้างใหม่ (เดิมใช้ down ซึ่งลบคอนเทนเนอร์ทิ้งทุกครั้ง)
    Append-Log (Invoke-Native { docker compose stop })
    $txtUrl.Text = "ปิดระบบแล้ว (ลิงก์เก่าใช้ไม่ได้อีก)"
    Append-Log ">>> หยุดทั้งหมดเรียบร้อย (ลบคอนเทนเนอร์ทิ้งจริง ๆ ให้พิมพ์ docker compose down เอง)"
})

# 3. Status & Logs
$btnStatus.Add_Click({
    Append-Log "=== สถานะ Container (docker ps) ==="
    Append-Log (Invoke-Native { docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}" })

    Append-Log "=== สถานะ Tunnel ==="
    if ($script:cfProcess -and -not $script:cfProcess.HasExited) {
        Append-Log "cloudflared กำลังทำงาน (PID $($script:cfProcess.Id))"
        if ($script:tunnelUrl) { Append-Log "ลิงก์: $($script:tunnelUrl)" }
    } else {
        Append-Log "cloudflared ไม่ได้ทำงาน"
    }

    Append-Log "=== Logs ล่าสุด ==="
    Append-Log (Invoke-Native { docker compose logs --tail=15 })
})

# 4. Update
$btnUpdate.Add_Click({
    $btnUpdate.Enabled = $false
    Append-Log "กำลัง Rebuild และอัปเดต Container..."
    [System.Windows.Forms.Application]::DoEvents()

    Append-Log (Invoke-Native { docker compose up -d --build --force-recreate })
    Append-Log ">>> อัปเดตเสร็จสมบูรณ์!"
    $btnUpdate.Enabled = $true
})

# ปิดหน้าต่าง = ปิด tunnel + ลบ log ทันที (ไม่ทิ้งลิงก์สาธารณะค้างไว้)
$form.Add_FormClosing({
    $timer.Stop()
    Stop-Tunnel
    Clear-TunnelLogs
})

[void]$form.ShowDialog()

# คืน mutex
try { $script:mutex.ReleaseMutex(); $script:mutex.Dispose() } catch {}
