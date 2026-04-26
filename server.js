const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: "*", methods: ["GET", "POST"] },
});

// rooms: { roomCode -> { host: socketId, members: Set<socketId>, state: {...} } }
const rooms = {};

function generateRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
}

io.on("connection", (socket) => {
  console.log(`[+] Connected: ${socket.id}`);

  // Create a new room
  socket.on("create_room", ({ displayName }, callback) => {
    let code = generateRoomCode();
    while (rooms[code]) code = generateRoomCode();

    rooms[code] = {
      host: socket.id,
      members: new Set([socket.id]),
      names: { [socket.id]: displayName || "Host" },
      state: null,
    };

    socket.join(code);
    socket.roomCode = code;
    console.log(`[Room] Created: ${code} by ${displayName}`);
    callback({ success: true, roomCode: code, isHost: true });
  });

  // Join existing room
  socket.on("join_room", ({ roomCode, displayName }, callback) => {
    const code = roomCode.toUpperCase().trim();
    const room = rooms[code];

    if (!room) return callback({ success: false, error: "Room not found" });
    if (room.members.size >= 10) return callback({ success: false, error: "Room is full" });

    room.members.add(socket.id);
    room.names[socket.id] = displayName || "Guest";
    socket.join(code);
    socket.roomCode = code;

    // Send current playback state to new joiner
    if (room.state) {
      socket.emit("sync_state", {
        ...room.state,
        sentAt: Date.now(),
      });
    }

    // Notify others
    socket.to(code).emit("member_joined", {
      name: displayName,
      count: room.members.size,
    });

    const members = Array.from(room.members).map((id) => room.names[id]);
    console.log(`[Room] ${displayName} joined ${code}`);
    callback({ success: true, roomCode: code, isHost: false, members, state: room.state });
  });

  // Host pushes playback state
  socket.on("push_state", (state) => {
    const code = socket.roomCode;
    if (!code || !rooms[code]) return;
    if (rooms[code].host !== socket.id) return; // only host can push

    rooms[code].state = { ...state, sentAt: Date.now() };
    socket.to(code).emit("sync_state", rooms[code].state);
  });

  // Guest requests resync
  socket.on("request_sync", () => {
    const code = socket.roomCode;
    if (!code || !rooms[code] || !rooms[code].state) return;
    socket.emit("sync_state", { ...rooms[code].state, sentAt: Date.now() });
  });

  // Chat message
  socket.on("chat_message", ({ text }) => {
    const code = socket.roomCode;
    if (!code || !rooms[code]) return;
    const name = rooms[code].names[socket.id] || "?";
    io.to(code).emit("chat_message", { name, text, time: Date.now() });
  });

  // Disconnect
  socket.on("disconnect", () => {
    const code = socket.roomCode;
    if (!code || !rooms[code]) return;

    const room = rooms[code];
    room.members.delete(socket.id);
    const name = room.names[socket.id];
    delete room.names[socket.id];

    if (room.members.size === 0) {
      delete rooms[code];
      console.log(`[Room] ${code} closed (empty)`);
      return;
    }

    // If host left, promote next member
    if (room.host === socket.id) {
      room.host = Array.from(room.members)[0];
      io.to(room.host).emit("promoted_to_host");
      console.log(`[Room] ${code} new host: ${room.host}`);
    }

    io.to(code).emit("member_left", { name, count: room.members.size });
    console.log(`[-] ${name} left ${code}`);
  });
});

app.get("/health", (_, res) => res.json({ ok: true, rooms: Object.keys(rooms).length }));

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => console.log(`SyncRoom server running on :${PORT}`));
