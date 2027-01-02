import express from "express";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.use(express.json({ limit: "12mb" }));
app.set("trust proxy", 1);
app.use(express.static(__dirname));

// Rate limit: ek IP se 1 minute me 20 se zyada sawal nahi
const hits = new Map();
app.use(["/api/chat", "/api/stt"], (req, res, next) => {
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 60000);
  if (list.length >= 20) {
    return res.status(429).json({ error: "Bahut zyada sawal ho gaye, 1 minute ruk kar phir try karo." });
  }
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) {
    for (const [k, v] of hits.entries()) {
      const fresh = v.filter((t) => now - t < 60000);
      if (fresh.length) hits.set(k, fresh);
      else hits.delete(k);
    }
  }
  next();
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, configured: Boolean(process.env.GEMINI_API_KEY) });
});

const MODELS = (
  process.env.GEMINI_MODELS ||
  process.env.GEMINI_MODEL ||
  "gemini-3.5-flash-lite,gemini-2.5-flash-lite,gemini-2.5-flash"
)
  .split(",")
  .map(s => s.trim())
  .filter(Boolean);

function parseDataUrl(url, kind = "image") {
  const m = typeof url === "string" && url.match(new RegExp(`^data:(${kind}\\/[a-zA-Z0-9.+-]+)(?:;codecs=[^;,]+)?;base64,(.+)$`));
  if (!m) return null;
  return { mimeType: m[1], data: m[2] };
}

function toGeminiParts(content) {
  if (typeof content === "string") {
    const t = content.trim();
    return t ? [{ text: t.slice(0, 3000) }] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts = [];
  for (const p of content) {
    if (!p) continue;
    if (typeof p === "string" && p.trim()) {
      parts.push({ text: p.slice(0, 3000) });
    } else if (p.type === "text" && p.text?.trim()) {
      parts.push({ text: p.text.slice(0, 3000) });
    } else if (p.type === "image_url" && p.image_url?.url) {
      const parsed = parseDataUrl(p.image_url.url);
      if (parsed) parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } });
    }
  }
  return parts;
}

async function callGemini(model, key, safeMessages) {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      signal: AbortSignal.timeout(30000),
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: "तुम FREE AI हो। आसान, सही और मददगार जवाब दो। यूजर Hindi में लिखे तो Hindi में और Roman Hindi में लिखे तो Roman Hindi में जवाब दो। जवाब संक्षिप्त और साफ रखो।" }]
        },
        contents: safeMessages,
        generationConfig: { maxOutputTokens: 512, thinkingConfig: { thinkingLevel: "MINIMAL" } }
      })
    }
  );
  const data = await response.json().catch(() => ({}));
  const reply = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim();
  return { ok: response.ok, status: response.status, data, reply };
}

app.post("/api/chat", async (req, res) => {
  try {
    const key = process.env.GEMINI_API_KEY;
    if (!key) return res.status(503).json({ error: "Gemini API Key सेट नहीं है।" });
    const { messages = [] } = req.body || {};
    if (!Array.isArray(messages) || !messages.length) {
      return res.status(400).json({ error: "अपना सवाल लिखें।" });
    }
    const safeMessages = messages
      .slice(-8)
      .filter(m => m && ["user", "assistant"].includes(m.role))
      .map(m => ({ role: m.role === "assistant" ? "model" : "user", parts: toGeminiParts(m.content) }))
      .filter(m => m.parts.length > 0);
    if (!safeMessages.length) return res.status(400).json({ error: "सवाल खाली है।" });
    let lastStatus = 502;
    let lastError = "AI सेवा में समस्या है। थोड़ी देर बाद कोशिश करें।";
    for (const model of MODELS) {
      try {
        const result = await callGemini(model, key, safeMessages);
        if (result.ok && result.reply) {
          return res.json({ reply: result.reply, message: result.reply, content: result.reply, text: result.reply, model });
        }
        lastStatus = result.status || 502;
        console.warn(`Model ${model} failed:`, result.status, result.data?.error?.message);
        if (result.status === 400 || result.status === 401 || result.status === 403) {
          lastError = result.status === 400 ? "अनुरोध सही नहीं है।" : "API Key में समस्या है।";
          break;
        }
      } catch (err) {
        console.warn(`Model ${model} error:`, err?.name || err);
        lastStatus = err?.name === "TimeoutError" ? 504 : 502;
        lastError = err?.name === "TimeoutError" ? "AI जवाब देने में ज्यादा समय ले रहा है।" : "AI सेवा में समस्या है। थोड़ी देर बाद कोशिश करें।";
      }
    }
    return res.status(lastStatus === 400 || lastStatus === 401 || lastStatus === 403 ? lastStatus : 502).json({ error: lastError });
  } catch (err) {
    console.error("Server error:", err);
    return res.status(500).json({ error: "कुछ गड़बड़ हो गई। दोबारा कोशिश करें।" });
  }
});

// Mic: awaaz record hokar yahan aati hai, Gemini use likh kar deta hai
app.post("/api/stt", async (req, res) => {
  try {
    const key = process.env.GEMINI_API_KEY;
    if (!key) return res.status(503).json({ error: "Gemini API Key सेट नहीं है।" });
    const rawAudio = typeof req.body?.audio === "string" ? req.body.audio : "";
    const base64 = rawAudio.includes(",") ? rawAudio.split(",").pop() : rawAudio;
    const hint = String(req.body?.mime || rawAudio.slice(5, rawAudio.indexOf(";")) || "").toLowerCase();
    let mimeType = "audio/mp4";
    if (hint.includes("webm")) mimeType = "audio/webm";
    else if (hint.includes("wav")) mimeType = "audio/wav";
    else if (hint.includes("ogg")) mimeType = "audio/ogg";
    else if (hint.includes("mpeg") || hint.includes("mp3")) mimeType = "audio/mpeg";
    else if (hint.includes("aac")) mimeType = "audio/aac";
    else if (hint.includes("flac")) mimeType = "audio/flac";
    const parsed = base64 && base64.length > 100 ? { mimeType, data: base64 } : null;
    if (!parsed) return res.status(400).json({ error: "Awaaz nahi mili, dobara bolo." });
    let lastError = "Mic se likh nahi paya, dobara bolo.";
    const sttModels = ["gemini-2.5-flash", ...MODELS.filter(m => m !== "gemini-2.5-flash")];
    for (const model of sttModels) {
      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            signal: AbortSignal.timeout(20000),
            body: JSON.stringify({
              contents: [{
                role: "user",
                parts: [
                  { inlineData: { mimeType: parsed.mimeType, data: parsed.data } },
                  { text: "Transcribe this audio word for word, very carefully. The speaker is usually Hindi/Hinglish from India. If Hindi is spoken, write correct Hindi in Devanagari with correct spelling and matras. If English is spoken, write English. If Hinglish is spoken, write Hinglish in Roman Hindi. Do not guess extra words, do not repeat words, do not add punctuation that was not spoken. Common spoken English/tech words must stay in English exactly: HTML, PDF, file, code, website, YouTube, AI, hello. Write only the spoken words." }
                ]
              }],
              generationConfig: { maxOutputTokens: 1024, thinkingConfig: { thinkingLevel: "MINIMAL" } }
            })
          }
        );
        const data = await response.json().catch(() => ({}));
        const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim();
        if (response.ok && text) return res.json({ text, model });
        console.warn(`STT model ${model} failed:`, response.status, data?.error?.message);
        if (data?.error?.message) lastError = data.error.message;
        if (response.status === 400 || response.status === 401 || response.status === 403) break;
      } catch (err) {
        console.warn(`STT model ${model} error:`, err?.name || err);
      }
    }
    return res.status(502).json({ error: lastError });
  } catch (err) {
    console.error("STT error:", err);
    return res.status(500).json({ error: "Mic se likh nahi paya, dobara bolo." });
  }
});

const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image";

app.post("/api/edit-image", async (req, res) => {
  try {
    const key = process.env.GEMINI_API_KEY;
    if (!key) return res.status(503).json({ error: "Gemini API Key is not configured." });
    const { prompt = "", imageUrl = "" } = req.body || {};
    const parsed = parseDataUrl(imageUrl);
    if (!parsed) return res.status(400).json({ error: "Please attach a valid image to edit." });
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        signal: AbortSignal.timeout(60000),
        body: JSON.stringify({
          contents: [{
            role: "user",
            parts: [
              { inlineData: { mimeType: parsed.mimeType, data: parsed.data } },
              { text: String(prompt || "Edit this photo cleanly.").slice(0, 1500) }
            ]
          }],
          generationConfig: { responseModalities: ["TEXT", "IMAGE"] }
        })
      }
    );
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("Image edit API error:", response.status, data?.error?.message);
      return res.status(502).json({ error: data?.error?.message || "Image editing failed. Try another model or prompt." });
    }
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const imgPart = parts.find(p => p.inlineData?.data);
    const textPart = parts.map(p => p.text || "").join("").trim();
    if (!imgPart) return res.status(502).json({ error: textPart || "No edited image returned." });
    return res.json({
      imageUrl: `data:${imgPart.inlineData.mimeType || "image/png"};base64,${imgPart.inlineData.data}`,
      caption: textPart || "Edited photo"
    });
  } catch (err) {
    console.error("Edit route error:", err);
    return res.status(err.name === "TimeoutError" ? 504 : 500).json({
      error: err.name === "TimeoutError" ? "Image editing timed out." : "Server error while editing."
    });
  }
});

app.listen(port, () => {
  console.log(`FREE AI running on port ${port}`);
});
