/**
 * Webhook WhatsApp Cloud API — auto-reply 24 jam.
 * Isi .env dari .env.example lalu: npm run wa
 */
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { getBotReply } from "../js/chatbot.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, "..");

function loadEnv() {
  const envPath = path.join(root, ".env");
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, "utf8").split(/\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i < 0) continue;
    const k = t.slice(0, i).trim();
    const v = t.slice(i + 1).trim();
    if (!(k in process.env)) process.env[k] = v;
  }
}

loadEnv();

const PORT = Number(process.env.PORT || 8787);
const VERIFY_TOKEN = process.env.WA_VERIFY_TOKEN || "mobilmurah_verify";
const TOKEN = process.env.WA_ACCESS_TOKEN;
const PHONE_ID = process.env.WA_PHONE_NUMBER_ID;

async function sendWaText(to, body) {
  if (!TOKEN || !PHONE_ID) {
    console.warn("WA_ACCESS_TOKEN / WA_PHONE_NUMBER_ID belum diisi — balasan hanya di log.");
    console.log(`[WA -> ${to}]`, body);
    return;
  }
  const url = `https://graph.facebook.com/v21.0/${PHONE_ID}/messages`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: body.slice(0, 4096) },
    }),
  });
  if (!res.ok) {
    console.error("Gagal kirim WA:", await res.text());
  }
}

async function handleIncoming(entry) {
  const change = entry?.changes?.[0];
  const msg = change?.value?.messages?.[0];
  if (!msg || msg.type !== "text") return;
  const from = msg.from;
  const text = msg.text?.body || "";
  const reply = getBotReply(text);
  await sendWaText(from, reply);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && url.pathname === "/webhook") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    if (mode === "subscribe" && token === VERIFY_TOKEN) {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end(challenge);
      return;
    }
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  if (req.method === "POST" && url.pathname === "/webhook") {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    try {
      const body = JSON.parse(raw);
      for (const entry of body.entry || []) {
        await handleIncoming(entry);
      }
    } catch (e) {
      console.error(e);
    }
    res.writeHead(200);
    res.end("OK");
    return;
  }

  if (url.pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, waConfigured: Boolean(TOKEN && PHONE_ID) }));
    return;
  }

  res.writeHead(404);
  res.end("Not found");
});

server.listen(PORT, () => {
  console.log(`Webhook WhatsApp: http://localhost:${PORT}/webhook`);
  console.log(`Verify token: ${VERIFY_TOKEN}`);
});
