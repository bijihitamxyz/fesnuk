# FB Auto-Interaksi Personal (Like & Komentar AI)

Aplikasi web full-stack minimalis untuk otomasi interaksi beranda Facebook Personal (**Like** & **Komentar AI natural**) yang dirancang berjalan stabil di **Linux VPS (Ubuntu/Debian)** menggunakan **Next.js App Router**, **SQLite WAL (Drizzle ORM)**, **Playwright**, dan **PM2**.

## Fitur Utama

- **Arsitektur Dua Proses Aman (`WAL` Mode):** Web Dashboard (`fb-web`) dan proses otomasi Playwright (`fb-worker`) berbagi database SQLite dengan `PRAGMA journal_mode = WAL`.
- **Enkripsi AES-256-GCM (`src/lib/crypto.ts`):** Cookies sesi Facebook dan seluruh API Key LLM dienkripsi sebelum disimpan ke SQLite, didekripsi hanya di memori saat dibutuhkan, dan tidak pernah dikirim mentah kembali ke browser.
- **Unified Multi-LLM Adapter (`src/lib/llm.ts`):** Mendukung **DeepSeek**, **Google Gemini**, **OpenAI**, **OpenRouter**, **Groq**, dan **Custom / Ollama** beserta fitur **Test Koneksi** dan **Fallback Provider / Like Only / Skip** otomatis.
- **Keamanan Akun & Anti-Checkpoint (`worker/index.ts`):**
  - Selector berbasis aksesibilitas (`role="article"`, `aria-label` tombol Suka/Like & Komentar sesuai bahasa `ID`/`EN`, `div[contenteditable="true"]`).
  - Pengetikan komentar huruf demi huruf (`60–180 ms` per karakter) dan jeda acak antar postingan.
  - Melewati postingan duplikat, iklan (`Bersponsor`/`Sponsored`), dan kata kunci blacklist.
  - **Detektor Checkpoint Ketat:** Menghentikan worker seketika **tanpa retry** jika terdeteksi redirect `/checkpoint` atau `/login`, menyimpan bukti screenshot ke `public/screenshots/`, dan mengirim notifikasi Telegram (opsional).

---

## Panduan Setup di VPS Ubuntu (22.04 / 24.04 LTS)

### 1. Instalasi Node.js 20+, PM2, dan Xvfb

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y curl git build-essential python3 sqlite3 xvfb

# Instal Node.js LTS (jika belum tersedia)
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs

# Instal PM2 secara global
sudo npm install -g pm2
```

### 2. Instalasi Dependensi Proyek & Browser Chromium

```bash
git clone <repo-url> fb-auto-interaksi
cd fb-auto-interaksi

npm install
npx playwright install --with-deps chromium
```

### 3. Konfigurasi Environment (`.env`)

Salin `.env.example` menjadi `.env`, lalu buat kunci enkripsi 32-byte (64 karakter hex):

```bash
cp .env.example .env
openssl rand -hex 32
```

Edit file `.env` dan sesuaikan nilainya:

```env
DASHBOARD_PASSWORD="password-dashboard-kuat-anda"
ENCRYPTION_KEY="<tempel-64-karakter-hex-hasil-openssl-di-sini>"
DATABASE_URL="./data/app.db"
BROWSER_HEADLESS="false"
PORT="3000"
```

### 4. Migrasi / Inisialisasi Skema Database Drizzle SQLite

Skema tabel otomatis diinisialisasi dalam mode `WAL` saat aplikasi pertama kali berjalan, atau Anda dapat menjalankan perintah Drizzle secara eksplisit:

```bash
npm run db:push
```

### 5. Build Produksi Next.js & Jalankan dengan PM2

```bash
npm run build
pm2 start ecosystem.config.js
pm2 save
pm2 startup
```

Perintah pemantauan proses PM2:

```bash
pm2 status
pm2 logs fb-web
pm2 logs fb-worker
```

---

## Cara Penggunaan Singkat

1. Buka `http://<IP-VPS-ANDA>:3000` di browser dan login menggunakan `DASHBOARD_PASSWORD`.
2. Buka menu **Akun & Sesi (`/account`)**, tempel JSON hasil ekspor ekstensi **Cookie-Editor** dari akun Facebook yang sudah login (pastikan memuat `c_user` dan `xs`), pilih bahasa antarmuka Facebook (`ID` atau `EN`), lalu klik **Simpan Terenkripsi**.
3. Buka menu **Pengaturan AI / LLM (`/llm`)**, pilih provider AI, isi API Key, sesuaikan `System Prompt`, klik **Test Koneksi**, lalu simpan.
4. Buka menu **Aturan & Filter (`/rules`)**, sesuaikan kuota harian, jam aktif, daftar kata kunci blacklist, dan token Telegram (opsional).
5. Kembali ke **Dashboard (`/`)** dan klik **Start Worker**.
