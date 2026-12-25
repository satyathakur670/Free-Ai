import express from "express";
import OpenAI from "openai";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();
const app = express();
const port = process.env.PORT || 3000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.use(express.json({ limit: "12mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, configured: Boolean(process.env.OPENAI_API_KEY) });
});

app.post("/api/chat", async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return res.status(503).json({
        error: "AI सेवा अभी सेट नहीं है। सर्वर पर OPENAI_API_KEY जोड़ें।"
      });
    }
    const { messages = [] } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "कृपया अपना सवाल लिखें।" });
    }
    const safeMessages = messages.slice(-12).map((m) => {
      const role = m.role === "assistant" ? "assistant" : "user";
      if (typeof m.content === "string") return { role, content: m.content.slice(0, 8000) };
      if (Array.isArray(m.content)) {
        const content = m.content.filter((part) => {
          if (part.type === "text") return typeof part.text === "string";
          if (part.type === "image_url") return typeof part.image_url?.url === "string" &&
            part.image_url.url.startsWith("data:image/");
          return false;
        }).slice(0, 3);
        return { role, content };
      }
      return { role, content: "" };
    });
    const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    const completion = await client.chat.completions.create({
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: "You are FREE AI, a helpful assistant. Reply in the language used by the user, preferably simple Hindi when they write Hindi. Be clear, friendly, and honest." },
        ...safeMessages
      ],
      max_tokens: 900
    });
    res.json({ reply: completion.choices?.[0]?.message?.content || "माफ़ कीजिए, जवाब नहीं मिला।" });
  } catch (err) {
    console.error("Chat API error:", err?.message || err);
    res.status(500).json({ error: "अभी जवाब नहीं मिल पाया। कृपया थोड़ी देर बाद फिर कोशिश करें।" });
  }
});

app.listen(port, () => console.log(`FREE AI is running on http://localhost:${port}`));
