import express from "express";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();
const app = express();
const port = process.env.PORT || 3000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.use(express.json({ limit: "12mb" }));
app.use(express.static(__dirname));

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, configured: Boolean(process.env.GEMINI_API_KEY) });
});

const MODELS = ["gemini-2.5-flash-lite", "gemini-2.5-flash", "gemini-3.8-flash"];

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text || ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

app.post("/api/chat", async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(503).json({
        error: "AI सेवा अभी सेट नहीं है। सर्वर पर GEMINI_API_KEY डालनी बाकी है।",
      });
    }
    const { messages = [] } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: "कोई सवाल नहीं मिला।" });
    }
    const safeMessages = messages
      .slice(-20)
      .filter((m) => m && (m.role === "user" || m.role === "assistant"))
      .map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: textOf(m.content).slice(0, 8000) }],
      }))
      .filter((m) => m.parts[0].text.trim().length > 0);
    if (safeMessages.length === 0) {
      return res.status(400).json({ error: "कोई सवाल नहीं मिला।" });
    }
    let lastError = null;
    for (const model of MODELS) {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": process.env.GEMINI_API_KEY,
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [
                {
                  text: "तुम FREE AI हो, एक मददगार AI सहायक। हमेशा आसान भाषा में जवाब दो। अगर सवाल Hindi में है तो Hindi में जवाब दो, Roman Hindi में है तो Roman Hindi में। जवाब साफ़ और काम का रखो।",
                },
              ],
            },
            contents: safeMessages,
          }),
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        lastError = data?.error?.message || `Gemini error ${response.status}`;
        if (response.status === 404) continue;
        break;
      }
      const reply =
        data?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || "")
          .join("")
          .trim() || "";
      if (!reply) {
        return res.status(502).json({ error: "AI से जवाब नहीं आया, फिर कोशिश करो।" });
      }
      return res.json({ reply, message: reply, content: reply, text: reply });
    }
    console.error("Gemini error:", lastError);
    return res.status(502).json({
      error: "AI से जवाब नहीं आया। थोड़ी देर बाद फिर कोशिश करो।",
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "कुछ गड़बड़ हो गई, फिर कोशिश करो।" });
  }
});

app.listen(port, () => {
  console.log(`FREE AI chal raha hai, port ${port}`);
});
