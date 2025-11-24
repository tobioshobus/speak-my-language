// server.js - Backend server for real-time translation
import express from "express";
import fetch from "node-fetch";
import dotenv from "dotenv";
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

dotenv.config();
const app = express();

// Get directory path for serving static files
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Middleware
app.use(express.json());
app.use(express.static(__dirname)); // Serve HTML and JS files

// Serve the main HTML file at root
app.get('/', (req, res) => {
  res.sendFile(join(__dirname, 'client.html'));
});

// Check for OpenAI API key
const OPENAI_KEY = process.env.OPENAI_API_KEY;
if (!OPENAI_KEY) {
  console.error("❌ ERROR: Set OPENAI_API_KEY in .env file");
  process.exit(1);
}

/**
 * ENDPOINT 1: Create ephemeral session for WebRTC connection
 * The client calls this to get a temporary token for the Realtime API
 */
app.get("/session", async (req, res) => {
  try {
    console.log("📞 Creating new Realtime session...");
    const sessionResp = await fetch("https://api.openai.com/v1/realtime/sessions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${OPENAI_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-realtime-preview-2024-12-17",
        modalities: ["text"],  // Only text modality - no audio output
        instructions: "You are a transcription service. Only transcribe what the user says. Do not respond or engage in conversation. Only output the transcription.",
        turn_detection: null,  // Disable to prevent automatic responses
        input_audio_transcription: {
          model: "whisper-1"
        }
      }),
    });

    if (!sessionResp.ok) {
      const errorText = await sessionResp.text();
      console.error("Session creation failed:", errorText);
      return res.status(sessionResp.status).json({ error: errorText });
    }

    const data = await sessionResp.json();
    console.log("✅ Session created successfully");
    res.json(data);
  } catch (err) {
    console.error("❌ Session error:", err);
    res.status(500).json({ error: "Failed to create session" });
  }
});

/**
 * ENDPOINT 2: Translate text from one language to another
 * The client sends partial transcripts here for translation
 */
app.post("/translate", async (req, res) => {
  const { text, target } = req.body;
  
  if (!text || !target) {
    return res.status(400).json({ error: "Missing text or target language" });
  }

  console.log(`🌍 Translating to ${target}: "${text.substring(0, 50)}..."`);

  // Translation prompt
  const system = `You are a professional translator. Translate the following text to ${target}. 
Respond ONLY with the translation, no explanations or additional text.`;

  try {
    const chatResp = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${OPENAI_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: system },
          { role: "user", content: text },
        ],
        max_tokens: 150, // Reduced from 500 for speed
        temperature: 0.3, // Lower temperature for more consistent translations
      }),
    });

    if (!chatResp.ok) {
      const errorText = await chatResp.text();
      console.error("Translation failed:", errorText);
      return res.status(chatResp.status).json({ error: errorText });
    }

    const chatJson = await chatResp.json();
    const translated = chatJson.choices?.[0]?.message?.content?.trim() ?? "";
    console.log(`✅ Translated: "${translated.substring(0, 50)}..."`);
    
    res.json({ translated });
  } catch (err) {
    console.error("❌ Translation error:", err);
    res.status(500).json({ error: "Translation failed" });
  }
});

/**
 * ENDPOINT 3: Convert text to speech
 * Takes translated text and returns audio
 */
app.post("/tts", async (req, res) => {
  const { text, voice = "alloy", format = "wav" } = req.body;
  
  if (!text) {
    return res.status(400).json({ error: "Missing text" });
  }

  console.log(`🔊 Generating TTS: "${text.substring(0, 50)}..."`);

  try {
    const ttsResp = await fetch("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${OPENAI_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "tts-1", // Fast standard model
        voice: voice,
        input: text,
        response_format: "opus", // Opus is faster to encode than WAV
        speed: 1.1 // Slightly faster speech = quicker delivery
      }),
    });

    if (!ttsResp.ok) {
      const errorText = await ttsResp.text();
      console.error("TTS failed:", errorText);
      return res.status(ttsResp.status).json({ error: errorText });
    }

    console.log("✅ TTS audio generated");
    res.setHeader("Content-Type", "audio/ogg");
    ttsResp.body.pipe(res);
  } catch (err) {
    console.error("❌ TTS error:", err);
    res.status(500).json({ error: "TTS failed" });
  }
});

// Start server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════╗
║  🌍 Translation Server Running             ║
║  📡 http://localhost:${PORT}                  ║
║  ✅ OpenAI API Key: Connected              ║
╚════════════════════════════════════════════╝
  `);
});