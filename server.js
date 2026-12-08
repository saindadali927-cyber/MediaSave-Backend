
const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const https = require("https");
const dns = require("dns").promises;
const net = require("net");
const path = require("path");
const { Transform } = require("stream");
const { pipeline } = require("stream");

const app = express();
const PORT = process.env.PORT || 3000;

const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100 MB
const MAX_REDIRECTS = 3;

const allowedExtensions = new Set([
  ".mp4", ".webm", ".mov",
  ".mp3", ".m4a", ".wav", ".ogg"
]);

const allowedMimeTypes = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/webm",
  "application/octet-stream"
]);

app.use(helmet());

app.use(cors({
  origin: ["https://saindadali927-cyber.github.io"],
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
    version: "3.0.0"
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "MediaSave Pro API is running"
  });
});

function isPublicIPv4(ip) {
  if (net.isIP(ip) !== 4) return false;

  const p = ip.split(".").map(Number);
  const [a, b, c] = p;

  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 0 && c === 2) return false;
  if (a === 192 && b === 88 && c === 99) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;

  return true;
}

async function getSafeAddress(hostname) {
  if (net.isIP(hostname)) {
    if (!isPublicIPv4(hostname)) {
      throw new Error("This server address is not allowed.");
    }
    return hostname;
  }

  const records = await dns.lookup(hostname, { all: true });

  if (!records.length) {
    throw new Error("Could not find the media server.");
  }

  // Only public IPv4 destinations are accepted.
  if (records.some(record => !isPublicIPv4(record.address))) {
    throw new Error("This server address is not allowed.");
  }

  return records[0].address;
}

function sendError(res, status, message) {
  if (res.headersSent) {
    res.destroy();
    return;
  }

  res.status(status).json({
    success: false,
    message
  });
}

function safeFilename(url) {
  let name = path.basename(url.pathname);

  try {
    name = decodeURIComponent(name);
  } catch {}

  name = name.replace(/[^a-zA-Z0-9._-]/g, "_");

  if (!name || name === "." || name === "..") {
    name = "mediasave-download";
  }

  return name.slice(0, 120);
}

async function downloadMedia(rawUrl, res, redirects = 0) {
  if (redirects > MAX_REDIRECTS) {
    return sendError(res, 400, "Too many redirects.");
  }

  let url;

  try {
    url = new URL(rawUrl);
  } catch {
    return sendError(res, 400, "Invalid media URL.");
  }

  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port && url.port !== "443"
  ) {
    return sendError(res, 400, "Only secure public HTTPS links are supported.");
  }

  let address;

  try {
    address = await getSafeAddress(url.hostname);
  } catch (error) {
    return sendError(res, 400, error.message);
  }

  const options = {
    hostname: url.hostname,
    port: 443,
    path: url.pathname + url.search,
    method: "GET",
    headers: {
      "User-Agent": "MediaSave-Pro/3.0",
      "Accept": "*/*",
      "Accept-Encoding": "identity"
    },
    lookup: (hostname, lookupOptions, callback) => {
      callback(null, address, 4);
    }
  };

  const request = https.request(options, async upstream => {
    try {
      if ([301, 302, 303, 307, 308].includes(upstream.statusCode)) {
        const location = upstream.headers.location;
        upstream.resume();

        if (!location) {
          return sendError(res, 400, "Invalid redirect.");
        }

        await new Promise(resolve => upstream.on("end", resolve));

        return downloadMedia(
          new URL(location, url).toString(),
          res,
          redirects + 1
        );
      }

      if (upstream.statusCode !== 200 && upstream.statusCode !== 206) {
        upstream.resume();
        return sendError(res, 400, "The media server could not provide this file.");
      }

      const contentType = (
        upstream.headers["content-type"] || ""
      ).split(";")[0].trim().toLowerCase();

      const filename = safeFilename(url);
      const extension = path.extname(filename).toLowerCase();

      if (
        !allowedMimeTypes.has(contentType) ||
        (
          contentType === "application/octet-stream" &&
          !allowedExtensions.has(extension)
        ) ||
        (
          contentType !== "application/octet-stream" &&
          !contentType.startsWith("video/") &&
          !contentType.startsWith("audio/")
        )
      ) {
        upstream.resume();
        return sendError(res, 415, "This link does not provide a supported audio or video file.");
      }

      const length = Number(upstream.headers["content-length"] || 0);

      if (length > MAX_FILE_SIZE) {
        upstream.resume();
        return sendError(res, 413, "File is larger than the 100 MB limit.");
      }

      res.status(200);
      res.setHeader("Content-Type", contentType);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"`
      );
      res.setHeader("X-Content-Type-Options", "nosniff");

      if (length > 0) {
        res.setHeader("Content-Length", length);
      }

      let received = 0;

      const sizeLimiter = new Transform({
        transform(chunk, encoding, callback) {
          received += chunk.length;

          if (received > MAX_FILE_SIZE) {
            return callback(new Error("File is larger than the 100 MB limit."));
          }

          callback(null, chunk);
        }
      });

      pipeline(upstream, sizeLimiter, res, error => {
        if (error && !res.destroyed) {
          if (!res.headersSent) {
            sendError(res, 500, error.message);
          } else {
            res.destroy(error);
          }
        }
      });

    } catch (error) {
      upstream.destroy();
      sendError(res, 500, "Download could not be started.");
    }
  });

  request.setTimeout(30000, () => {
    request.destroy(new Error("Media server timed out."));
  });

  request.on("error", error => {
    sendError(res, 502, "Could not connect to the media server.");
  });

  request.end();
}

app.post("/api/validate-link", (req, res) => {
  const { url } = req.body || {};

  if (!url || typeof url !== "string" || url.length > 2048) {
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

  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password
  ) {
    return res.status(400).json({
      success: false,
      message: "Only secure HTTPS links are supported."
    });
  }

  const extension = path.extname(parsed.pathname).toLowerCase();
  const supported = allowedExtensions.has(extension);

  return res.json({
    success: true,
    supported,
    message: supported
      ? "Direct media link format detected."
      : "Use a direct, authorized audio or video file link.",
    format: supported ? extension.slice(1) : null
  });
});

app.get("/api/download", async (req, res) => {
  const url = req.query.url;

  if (!url || typeof url !== "string" || url.length > 2048) {
    return sendError(res, 400, "Please provide a valid media link.");
  }

  await downloadMedia(url, res);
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
