# Monitoring Keselamatan Kerja Non-Kontak mmWave (Tahap 1 & Tahap 2)

Aplikasi web statis (**read-only monitoring**) untuk memantau sistem keselamatan kerja non-kontak berbasis sensor **HLK-LD2410C (24 GHz)** dan **ESP32** pada **Lengan Robot & Konveyor**.

Dirancang mengikuti alur dua tahap penelitian:
1. **Tahap 1 — 3 ESP32 Paralel (1 ESP32 = 1 Metode)**:
   - `devices/esp32-mmwave-01/latest` → **Metode A** (Ambang Batas Terfilter, Moving Average `N=5` + Histeresis `3` baca)
   - `devices/esp32-mmwave-02/latest` → **Metode B** (Kalman Filter 2-state + prediksi `τ ≤ 1,5 s`)
   - `devices/esp32-mmwave-03/latest` → **Metode C** (Logika Fuzzy Sugeno, indeks risiko `y*`)
   - Web menampilkan **3 Radar & Status Zona berdampingan** sekaligus grafik perbandingan jarak real-time (`A` vs `B` vs `C`). Nama node bisa diubah langsung dari bar konfigurasi web (tersimpan di `localStorage`) atau lewat `firebase-config.js`.
2. **Tahap 2 — 1 ESP32 Master (Uji Henti Lengan Robot & Konveyor)**:
   - Web memantau 1 **ESP32 Master** yang menggerakkan relay *auto-stop* pada Lengan Robot & Konveyor.
   - Ketika firmware Master diganti dari `method: "A"` → `"B"` → `"C"`, dashboard otomatis menampilkan metode aktif, status relay/robot/konveyor, waktu henti (`response_time_ms`), serta **Tabel Rekap Perbandingan Waktu Henti (A vs B vs C)** dan tombol **Export CSV**.

---

## Struktur File

- `index.html` — Halaman login Firebase Auth, tampilan Tahap 1 (3 Radar) & Tahap 2 (Master + Rekap Waktu Henti).
- `styles.css` — Styling responsif (Tema Gelap & Terang).
- `app.js` — Logika Firebase Auth, listener RTDB paralel (Tahap 1) & Master (Tahap 2), simulator Mode Demo A/B/C (`S1`–`S6`), serta Export CSV.
- `firebase-config.js` — Konfigurasi Firebase Web App, daftar default 3 node Tahap 1, dan ID Master Tahap 2.
- `database.rules.json` — Aturan keamanan RTDB (`auth != null`).
- `.nojekyll` — Menjaga GitHub Pages menyajikan file statis tanpa Jekyll.

---

## 1. Upload & Hosting di GitHub Pages

1. Buat repository baru di GitHub (misalnya `mmwave-safety-monitor`).
2. Upload atau push seluruh isi folder ini ke branch `main`.
3. Buka **Settings → Pages** → pilih **Deploy from a branch** → branch `main`, folder `/ (root)`, lalu **Save**.
4. Akses `https://USERNAME.github.io/mmwave-safety-monitor/`, lalu klik **Masuk Mode Demo (Tahap 1 & Tahap 2)** untuk mencoba tampilan sebelum Firebase dibuat.

---

## 2. Menghubungkan ke Firebase (Saat Firebase Sudah Dibuat)

1. Buat project di [Firebase Console](https://console.firebase.google.com/).
2. Aktifkan **Authentication → Email/Password**, tambahkan akun user, dan tambahkan `USERNAME.github.io` pada **Authentication → Settings → Authorized domains**.
3. Aktifkan **Realtime Database** dan tempel isi `database.rules.json` ke tab **Rules**.
4. Salin `firebaseConfig` ke `firebase-config.js`, lalu push ulang ke GitHub.

---

## 3. Format JSON di Firebase Realtime Database

Pada **Tahap 1**, masing-masing ESP32 menulis ke node-nya sendiri:
- `devices/esp32-mmwave-01/latest` (`"method": "A"`)
- `devices/esp32-mmwave-02/latest` (`"method": "B"`)
- `devices/esp32-mmwave-03/latest` (`"method": "C"`)

Pada **Tahap 2**, ESP32 Master menulis ke `devices/esp32-mmwave-01/latest` (atau ID Master yang dipilih di web) dan mengganti nilai `"method"` (`"A"` / `"B"` / `"C"`) sesuai firmware yang sedang diuji.

Contoh payload JSON:

```json
{
  "device_id": "esp32-mmwave-02",
  "sensor": "HLK-LD2410C",
  "method": "B",
  "zone": "BAHAYA",
  "zone_code": 2,
  "distance_raw_m": 2.32,
  "distance_filtered_m": 2.28,
  "velocity_mps": 0.95,
  "energy": 74,
  "moving_energy": 74,
  "stationary_energy": 42,
  "target_state": 3,
  "tau_s": 0.03,
  "fuzzy_risk": 88.5,
  "gates_moving": [12, 18, 42, 74, 30, 14, 8, 5, 4],
  "gates_stationary": [10, 16, 36, 42, 24, 12, 8, 5, 4],
  "relay_closed": false,
  "robot_running": false,
  "conveyor_running": false,
  "led_state": "BAHAYA",
  "buzzer_on": true,
  "uart_ok": true,
  "hold_remaining_s": 4.8,
  "danger_limit_m": 2.25,
  "warning_limit_m": 3.75,
  "response_time_ms": 18,
  "t_keputusan_ms": 1733745000120,
  "exec_time_us": 136
}
```
