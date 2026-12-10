const app = require('./app');
const http = require('http');
const { initIO } = require('./socket');

// A rejected promise nobody handled should be logged, not take the whole site down.
process.on('unhandledRejection', (reason) => {
  console.error('❌ Unhandled promise rejection:', reason);
});

const server = http.createServer(app);
initIO(server); // << initialize socket.io once


const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`✅ Server running at http://localhost:${PORT}`);

  // Daily cleanup + one catch-up run shortly after start-up
  require('./tasks/maintenance').startMaintenance();

  // Reconnect chat for streamers with an active giveaway (listeners don't survive a restart)
  setTimeout(() => require('./chatBot').restoreChatListeners(), 5000).unref();

  // Close chat listeners that nobody has used for a while (LISTENER_IDLE_HOURS, default 2)
  require('./chatBot').startIdleSweeper();
});
