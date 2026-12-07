
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet());

app.use(cors({
  origin: [
    "https://saindadali927-cyber.github.io"
  ],
  methods: ["GET", "POST"],
  allowedHeaders: ["Content-Type"]
}));

app.use(express.json({ limit: "10kb" }));

app.use(rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: "draft-8",
  legacyHeaders: false
}));

app.get("/", (req, res) => {
  res.json({
    app: "MediaSave Pro",
    status: "online",
    version: "2.0.0"
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "MediaSave Pro API is running"
  });
});

app.post("/api/validate-link", (req, res) => {
  const { url } = req.body || {};

  if (!url || typeof url !== "string") {
    return res.status(400).json({
      success: false,
      message: "Please provide a valid link."
    });
  }

  let parsed;

  try {
    parsed = new URL(url);
  } catch {
    return res.status(400).json({
      success: false,
      message: "Invalid URL."
    });
  }

  if (parsed.protocol !== "https:") {
    return res.status(400).json({
      success: false,
      message: "Only secure HTTPS links are supported."
    });
  }

  const allowedFormats = [
    ".mp4", ".webm", ".mov",
    ".mp3", ".m4a", ".wav", ".ogg"
  ];

  const pathname = parsed.pathname.toLowerCase();
  const supported = allowedFormats.some(
    format => pathname.endsWith(format)
  );

  if (!supported) {
    return res.json({
      success: true,
      supported: false,
      message: "This link is not a supported direct media file. Use an official download option or an authorized media URL."
    });
  }

  return res.json({
    success: true,
    supported: true,
    message: "Supported direct media link format detected.",
    format: pathname.split(".").pop()
  });
});

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "API endpoint not found."
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`MediaSave Pro API running on port ${PORT}`);
});
