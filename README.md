# Invoice Raja Foodtray

Halaman invoice (dari surat jalan) dengan kirim otomatis lewat WhatsApp. Hanya mengirim, tidak membalas pesan.

- WhatsApp disambungkan dengan scan QR (pustaka Baileys, tidak resmi). Nomor bisa diblokir WhatsApp bila dianggap melanggar aturan.
- Halaman dilindungi PIN (`APP_PIN` di `.env`).
- Data invoice, pengaturan dan sesi WhatsApp disimpan di folder `data/`.
- Baca foto surat jalan otomatis aktif bila `ANTHROPIC_API_KEY` diisi di `.env`.

## Pasang di VPS Ubuntu

```bash
curl -fsSL https://raw.githubusercontent.com/mingyuan2/garasiflow-wa-bot/raja-foodtray-invoice/install.sh | bash
```

## Jalankan manual

```bash
cp .env.example .env
npm ci
node --env-file=.env server.js
```
