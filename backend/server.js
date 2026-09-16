const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');
const multer = require('multer');
const fs = require('fs');
const FormData = require('form-data');

const app = express();
app.use(cors());
app.use(express.json());

const upload = multer({ dest: '/tmp/uploads/' });

const db = new Database('ugonna.db');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    message_count INTEGER DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    role TEXT,
    content TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

const GROQ_KEY = process.env.GROQ_KEY || "PASTE_YOUR_GROQ_KEY_HERE";
const MODEL = "openai/gpt-oss-20b";
const DAILY_LIMIT = 100;

function ensureUser(userId) {
  const existing = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  if (!existing) {
    db.prepare("INSERT INTO users (id) VALUES (?)").run(userId);
  }
}

app.post('/chat', async (req, res) => {
  const { userId, message } = req.body;

  if (!userId || !message) {
    return res.status(400).json({ error: "Missing userId or message" });
  }

  ensureUser(userId);

  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(userId);
  if (user.message_count >= DAILY_LIMIT) {
    return res.status(429).json({ error: "Daily limit reached" });
  }

  db.prepare("INSERT INTO messages (user_id, role, content) VALUES (?, 'user', ?)").run(userId, message);

  const recentMessages = db.prepare(
    "SELECT role, content FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT 10"
  ).all(userId).reverse();

  const conversation = [
    { role: "system", content: "You are Ugonna, a friendly and helpful voice assistant. Use the conversation history to stay consistent and remember what the user has told you." },
    ...recentMessages.map(m => ({ role: m.role, content: m.content }))
  ];

  try {
    const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${GROQ_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: MODEL,
        messages: conversation
      })
    });

    const data = await response.json();

    if (!data.choices) {
      console.error("Groq error:", data);
      return res.status(500).json({ error: "AI service error" });
    }

    const reply = data.choices[0].message.content.trim();

    db.prepare("INSERT INTO messages (user_id, role, content) VALUES (?, 'assistant', ?)").run(userId, reply);
    db.prepare("UPDATE users SET message_count = message_count + 1 WHERE id = ?").run(userId);

    res.json({ reply });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

app.post('/transcribe', upload.single('audio'), async (req, res) => {
  try {
    const form = new FormData();
    form.append('file', fs.createReadStream(req.file.path), 'audio.m4a');
    form.append('model', 'whisper-large-v3');

    const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${GROQ_KEY}`,
        ...form.getHeaders()
      },
      body: form
    });

    const data = await response.json();
    fs.unlinkSync(req.file.path);

    if (!data.text) {
      console.error("Whisper error:", data);
      return res.status(500).json({ error: "Transcription failed" });
    }

    res.json({ text: data.text });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Server error" });
  }
});

app.get('/', (req, res) => {
  res.send("Ugonna backend is running.");
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Ugonna backend running on port ${PORT}`);
});
