let io = null;

function initIO(server) {
  const { Server } = require('socket.io');
  const { isValidOverlayId } = require('./utils/crypto');

  io = new Server(server);

  io.on('connection', (socket) => {
    // The room name is the encrypted overlay ID. Only genuine IDs may join, so
    // random strings can't create rooms. (The ID itself is never logged.)
    socket.on('joinRoom', (roomId) => {
      if (typeof roomId !== 'string' || roomId.length < 8 || roomId.length > 200) return;
      if (!isValidOverlayId(roomId)) return;
      socket.join(roomId);
    });
  });

  return io;
}

function getIO() {
  if (!io) {
    throw new Error("Socket.io not initialized");
  }
  return io;
}

module.exports = { initIO, getIO };
