import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import cors from "cors";
import multer from "multer";
import path from "path";
import fs from "fs";

const app = express();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: "http://localhost:5173", // Vite dev server
    methods: ["GET", "POST"]
  }
});

const port = 3116;

// Create uploads directory if it doesn't exist
const uploadsDir = path.join(process.cwd(), "uploads");
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir);
}

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadsDir);
  },
  filename: function (req, file, cb) {
    // Generate unique filename
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(
      null,
      file.fieldname + "-" + uniqueSuffix + path.extname(file.originalname)
    );
  }
});

const upload = multer({
  storage: storage,
  fileFilter: function (req, file, cb) {
    // Only allow audio files
    if (file.mimetype.startsWith("audio/")) {
      cb(null, true);
    } else {
      cb(new Error("Only audio files are allowed!"), false);
    }
  },
  limits: {
    fileSize: 50 * 1024 * 1024 // 50MB limit
  }
});

// Middleware
app.use(cors());
app.use(express.json());

// Serve uploaded files statically
app.use("/uploads", express.static(uploadsDir));

// Store connected clients and timeline state
const connectedClients = new Map();
const timelineState = {
  isPlaying: false,
  currentTime: 0,
  tracks: [
    { id: 1, name: "Track 1 (Headphone 1)", blocks: [] },
    { id: 2, name: "Track 2 (Headphone 2)", blocks: [] },
    { id: 3, name: "Track 3 (Headphone 3)", blocks: [] },
    { id: 4, name: "Track 4 (Headphone 4)", blocks: [] }
  ]
};

// WebSocket connection handling
io.on("connection", (socket) => {
  console.log(`Client connected: ${socket.id}`);

  // Store client info
  connectedClients.set(socket.id, {
    id: socket.id,
    type: "unknown", // 'admin' or 'client'
    connectedAt: Date.now()
  });

  // Send current timeline state to new connections
  socket.emit("timeline-state", timelineState);

  // Handle client type registration
  socket.on("register", (data) => {
    const client = connectedClients.get(socket.id);
    if (client) {
      client.type = data.type; // 'admin' or 'client'
      console.log(`Client ${socket.id} registered as ${data.type}`);
    }
  });

  // Handle timeline updates from admin
  socket.on("timeline-update", (data) => {
    const client = connectedClients.get(socket.id);
    if (client && client.type === "admin") {
      // Update timeline state
      if (data.tracks) {
        timelineState.tracks = data.tracks;
      }

      // Broadcast to all clients
      socket.broadcast.emit("timeline-update", data);
      console.log("Timeline updated by admin");
    }
  });

  // Handle playback controls
  socket.on("playback-control", (data) => {
    const client = connectedClients.get(socket.id);
    if (client && client.type === "admin") {
      const timestamp = Date.now() / 1000; // Unix timestamp

      switch (data.action) {
        case "play":
          timelineState.isPlaying = true;
          timelineState.currentTime = data.time || 0;

          // Calculate and send schedule messages for all active blocks
          const scheduleMessages = calculateScheduleMessages(
            data.time || 0,
            timestamp
          );
          scheduleMessages.forEach((msg) => {
            io.emit("schedule", msg);
          });

          io.emit("playback-control", {
            action: "play",
            time: data.time || 0,
            serverTimestamp: timestamp
          });
          break;

        case "pause":
          timelineState.isPlaying = false;
          timelineState.currentTime = data.time || 0;
          io.emit("playback-control", {
            action: "pause",
            time: data.time || 0,
            serverTimestamp: timestamp
          });
          break;

        case "stop":
          timelineState.isPlaying = false;
          timelineState.currentTime = 0;
          io.emit("playback-control", {
            action: "stop",
            serverTimestamp: timestamp
          });
          break;

        case "seek":
          timelineState.currentTime = data.time;
          if (timelineState.isPlaying) {
            // Recalculate schedules for new position
            const scheduleMessages = calculateScheduleMessages(
              data.time,
              timestamp
            );
            scheduleMessages.forEach((msg) => {
              io.emit("schedule", msg);
            });
          }
          io.emit("playback-control", {
            action: "seek",
            time: data.time,
            serverTimestamp: timestamp
          });
          break;
      }

      console.log(`Playback ${data.action} at time ${data.time}`);
    }
  });

  // Handle disconnect
  socket.on("disconnect", () => {
    console.log(`Client disconnected: ${socket.id}`);
    connectedClients.delete(socket.id);
  });
});

// Calculate schedule messages for audio blocks
function calculateScheduleMessages(playheadTime, serverTimestamp) {
  const messages = [];

  timelineState.tracks.forEach((track) => {
    track.blocks.forEach((block) => {
      // Only schedule blocks that should play after current playhead time
      if (block.startTime >= playheadTime) {
        const delay = block.startTime - playheadTime;
        const startTimestamp = serverTimestamp + delay;

        messages.push({
          action: "schedule",
          track: block.audioFile,
          output: track.id,
          startTime: startTimestamp,
          duration: block.duration
        });
      }
    });
  });

  return messages;
}

// REST endpoints
app.get("/", (req, res) => {
  res.json({
    message: "Multiplayer Sound Box Server",
    connectedClients: connectedClients.size,
    timelineState: timelineState
  });
});

app.get("/status", (req, res) => {
  res.json({
    connectedClients: Array.from(connectedClients.values()),
    timelineState: timelineState
  });
});

// File upload endpoint
app.post("/upload", upload.single("audioFile"), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }

    // Return file info including server URL
    const fileInfo = {
      id: Date.now() + Math.random(),
      name:
        req.body.originalName || req.file.originalname.replace(/\.[^/.]+$/, ""),
      fileName: req.file.originalname,
      serverPath: req.file.filename,
      url: `http://localhost:${port}/uploads/${req.file.filename}`,
      size: req.file.size,
      duration: parseFloat(req.body.duration) || 30, // Duration should be sent from client
      mimetype: req.file.mimetype
    };

    console.log(
      `File uploaded: ${req.file.originalname} -> ${req.file.filename}`
    );
    res.json(fileInfo);
  } catch (error) {
    console.error("Upload error:", error);
    res.status(500).json({ error: "Upload failed" });
  }
});

// Delete uploaded file endpoint
app.delete("/uploads/:filename", (req, res) => {
  try {
    const filename = req.params.filename;
    const filePath = path.join(uploadsDir, filename);

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
      console.log(`File deleted: ${filename}`);
      res.json({ message: "File deleted successfully" });
    } else {
      res.status(404).json({ error: "File not found" });
    }
  } catch (error) {
    console.error("Delete error:", error);
    res.status(500).json({ error: "Delete failed" });
  }
});

server.listen(port, () => {
  console.log(
    `Multiplayer Sound Box Server running at http://localhost:${port}`
  );
  console.log(`WebSocket server ready for connections`);
});
