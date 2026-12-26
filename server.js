
import express from "express";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;
const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.use(express.json({ limit: "5mb" }));
app.use(express.static(__dirname));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    configured: Boolean(process.env.GEMINI_API_KEY)
  });
});

const MODEL = "gemini-3.5-flash-lite";

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map(p => typeof p === "string" ? p : p?.text || "")
      .join("\n");
  }
  return "";
}

app.post("/api/chat", async (req, res) => {
  try {
    const key = process.env.GEMINI_API_KEY;

    if (!key) {
      return res.status(503).json({
        error: "Gemini API Key सेट नहीं है।"
      });
    }

    const { messages = [] } = req.body || {};

    if (!Array.isArray(messages) || !messages.length) {
      return res.status(400).json({
        error: "अपना सवाल लिखें।"
      });
    }

    const safeMessages = messages
      .slice(-8)
      .filter(m => m && ["user", "assistant"].includes(m.role))
      .map(m => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{
          text: textOf(m.content).slice(0, 3000)
        }]
      }))
      .filter(m => m.parts[0].text.trim());

    if (!safeMessages.length) {
      return res.status(400).json({
        error: "सवाल खाली है।"
      });
    }

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": key
        },
        signal: AbortSignal.timeout(45000),
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: "तुम FREE AI हो। आसान, सही और मददगार जवाब दो। यूजर Hindi में लिखे तो Hindi में और Roman Hindi में लिखे तो Roman Hindi में जवाब दो। जवाब संक्षिप्त और साफ रखो।"
            }]
          },
          contents: safeMessages,
          generationConfig: {
            maxOutputTokens: 512,
            thinkingConfig: {
              thinkingLevel: "MINIMAL"
            }
          }
        })
      }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      console.error("Gemini API error:", response.status, data?.error?.message);
      return res.status(502).json({
        error: "AI सेवा में समस्या है। थोड़ी देर बाद कोशिश करें।"
      });
    }

    const reply = data?.candidates?.[0]?.content?.parts
      ?.map(p => p.text || "")
      .join("")
      .trim();

    if (!reply) {
      return res.status(502).json({
        error: "AI से जवाब नहीं मिला। दोबारा कोशिश करें।"
      });
    }

    return res.json({
      reply,
      message: reply,
      content: reply,
      text: reply
    });

  } catch (err) {
    console.error("Server error:", err);

    return res.status(
      err.name === "TimeoutError" ? 504 : 500
    ).json({
      error: err.name === "TimeoutError"
        ? "AI जवाब देने में ज्यादा समय ले रहा है।"
        : "कुछ गड़बड़ हो गई। दोबारा कोशिश करें।"
    });
  }
});

app.listen(port, () => {
  console.log(`FREE AI running on port ${port}`);
});
