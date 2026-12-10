const tmi = require('tmi.js');
const axios = require('axios');
const prisma = require('./db');
const { getIO } = require('./socket');
const { encrypt } = require('./utils/crypto');
const { encryptToken, decryptToken } = require('./utils/tokenCrypto');

const connectedClients = {};
const connecting = new Set(); // usernames with a connection attempt in progress
const lockedGiveaways = new Set();

// Per-streamer facts kept in memory so ordinary chat messages cost no database work.
// twitchId -> { userId, command, giveawayId, entered:Set, kicked:Set, loadedAt }
const CACHE_TTL_MS = 60 * 1000; // backstop: re-read from the database at least this often
const streamerState = new Map();
const stateLoads = new Map();   // twitchId -> promise (so concurrent messages share one load)

// Idle tracking: twitchUsername -> { twitchId, lastActivity }
const listenerMeta = new Map();
const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
const IDLE_MS = num(process.env.LISTENER_IDLE_HOURS, 2) * 60 * 60 * 1000;
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

// 🔄 Ensure locks are cleared on server restart
lockedGiveaways.clear();

// Lock control functions
function lockGiveaway(userId) {
  lockedGiveaways.add(userId);
}

function unlockGiveaway(userId) {
  lockedGiveaways.delete(userId);
}

function isGiveawayLocked(userId) {
  return lockedGiveaways.has(userId);
}

async function refreshTwitchToken(user) {
  try {
    const currentRefreshToken = decryptToken(user.refreshToken);
    if (!currentRefreshToken) return null;

    const response = await axios.post('https://id.twitch.tv/oauth2/token', null, {
      params: {
        grant_type: 'refresh_token',
        refresh_token: currentRefreshToken,
        client_id: process.env.TWITCH_CLIENT_ID,
        client_secret: process.env.TWITCH_CLIENT_SECRET
      }
    });

    const newAccessToken = response.data.access_token;
    const newRefreshToken = response.data.refresh_token || currentRefreshToken;

    await prisma.user.update({
      where: { id: user.id },
      data: {
        accessToken: encryptToken(newAccessToken),
        refreshToken: encryptToken(newRefreshToken),
        lastLoginAt: user.lastLoginAt // a token refresh is not a login
      }
    });

    console.log(`🔁 Refreshed access token for ${user.username}`);
    return newAccessToken;

  } catch (err) {
    console.error(`❌ Failed to refresh token for ${user.username}`, err.response?.data || err.message);
    return null;
  }
}

function buildClient(twitchUsername, accessToken) {
  return new tmi.Client({
    options: { debug: false },
    identity: {
      username: twitchUsername,
      password: `oauth:${accessToken}`
    },
    channels: [twitchUsername]
  });
}

// tmi.js rejects a failed connect with a plain string, not an Error object.
async function tryConnect(twitchUsername, accessToken) {
  const client = buildClient(twitchUsername, accessToken);
  try {
    await client.connect();
    return { client };
  } catch (err) {
    const message = typeof err === 'string' ? err : (err && err.message) || String(err);
    return { error: message };
  }
}

async function connectClient(user, twitchUsername) {
  const accessToken = decryptToken(user.accessToken);
  if (!accessToken) {
    console.warn(`⚠️ No usable access token for ${twitchUsername}; they need to log in again.`);
    return null;
  }

  const first = await tryConnect(twitchUsername, accessToken);
  if (first.client) return first.client;

  if (!/login authentication failed/i.test(first.error)) {
    console.error(`❌ Failed to connect to chat for ${twitchUsername}`, first.error);
    return null;
  }

  // Twitch access tokens only last a few hours: get a fresh one and try once more.
  console.warn(`⚠️ Token expired for ${twitchUsername}. Attempting refresh...`);
  const newToken = await refreshTwitchToken(user);
  if (!newToken) return null; // refresh failed; the streamer needs to log in again

  const second = await tryConnect(twitchUsername, newToken);
  if (second.client) return second.client;

  console.error(`❌ Reconnection failed for ${twitchUsername}`, second.error);
  return null;
}

async function loadStreamerState(twitchId) {
  const user = await prisma.user.findUnique({ where: { twitchId } });
  if (!user) return null;

  const giveaway = await prisma.giveaway.findFirst({ where: { userId: user.id, isActive: true } });
  const state = {
    userId: user.id,
    command: (user.command || '').trim().toLowerCase(),
    giveawayId: giveaway ? giveaway.id : null,
    entered: new Set(),
    kicked: new Set(),
    loadedAt: Date.now()
  };

  if (giveaway) {
    const [entries, kicked] = await Promise.all([
      prisma.entry.findMany({ where: { giveawayId: giveaway.id }, select: { username: true } }),
      prisma.kickedUser.findMany({ where: { giveawayId: giveaway.id }, select: { username: true } })
    ]);
    entries.forEach(e => state.entered.add(e.username));
    kicked.forEach(k => state.kicked.add(k.username));
  }
  return state;
}

async function getStreamerState(twitchId) {
  const cached = streamerState.get(twitchId);
  if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) return cached;

  if (!stateLoads.has(twitchId)) {
    const load = loadStreamerState(twitchId)
      .then(state => {
        if (state) streamerState.set(twitchId, state); else streamerState.delete(twitchId);
        return state;
      })
      .finally(() => stateLoads.delete(twitchId));
    stateLoads.set(twitchId, load);
  }
  return stateLoads.get(twitchId);
}

// Call after anything changes a streamer's giveaway (kick, reset, cleanup...).
// The next chat message re-reads the facts from the database.
function invalidateStreamerCache(twitchId) {
  streamerState.delete(twitchId);
}

// Record that a streamer (or their overlay) is doing something, so the idle sweep leaves them alone.
function markActive(twitchUsername) {
  const meta = listenerMeta.get(twitchUsername);
  if (meta) meta.lastActivity = Date.now();
}

async function startChatListenerForStreamer(twitchUsername, twitchId) {
  markActive(twitchUsername);
  if (connectedClients[twitchUsername] || connecting.has(twitchUsername)) return;
  connecting.add(twitchUsername);

  try {
    const user = await prisma.user.findUnique({ where: { twitchId } });
    if (!user || !user.accessToken) return;

    const client = await connectClient(user, twitchUsername);
    if (!client) return;

    console.log('🟢 Connected to chat as:', twitchUsername);

    client.on('message', async (channel, tags, message, self) => {
      if (self || !tags || !tags.username) return;

      try {
        const state = await getStreamerState(twitchId);
        if (!state) return;

        // Almost every chat message ends here, without touching the database.
        if (message.trim().toLowerCase() !== state.command) return;

        if (isGiveawayLocked(state.userId)) return; // winners picked: no new entries
        if (!state.giveawayId) return;               // no active giveaway

        const username = tags.username.toLowerCase();
        if (state.kicked.has(username) || state.entered.has(username)) return;

        state.entered.add(username); // claim it first so a double-post can't race
        try {
          await prisma.entry.create({
            data: { username, twitchId, giveawayId: state.giveawayId }
          });
        } catch (err) {
          if (err.code === 'P2002') {
            console.log(`⚠️ Duplicate entry prevented for ${username} in giveaway ${state.giveawayId}`);
          } else {
            state.entered.delete(username);
            console.error('❌ Error creating entry:', err);
          }
          return;
        }

        markActive(twitchUsername);
        const io = getIO();
        io.to(encrypt(twitchId)).emit('entryUpdate', { entry: username });
        console.log(`${username} entered the giveaway for ${channel}`);
      } catch (err) {
        console.error('❌ Error handling chat message:', err.message || err);
      }
    });

    connectedClients[twitchUsername] = client;
    listenerMeta.set(twitchUsername, { twitchId, lastActivity: Date.now() });
  } finally {
    connecting.delete(twitchUsername);
  }
}

function stopChatListenerForStreamer(twitchUsername) {
  const meta = listenerMeta.get(twitchUsername);
  if (meta) {
    streamerState.delete(meta.twitchId);
    listenerMeta.delete(twitchUsername);
  }

  const client = connectedClients[twitchUsername];
  if (client) {
    client.disconnect()
      .then(() => {
        console.log(`🔌 Disconnected chat listener for ${twitchUsername}`);
      })
      .catch(err => {
        console.warn(`⚠️ Failed to disconnect chat listener for ${twitchUsername}: ${err.message}`);
      });
    delete connectedClients[twitchUsername];
  }
}

// Does this streamer have an overlay or dashboard page open right now?
// Both join the streamer's socket room, so an open OBS source counts as "in use".
function hasOpenPage(twitchId) {
  try {
    const room = getIO().sockets.adapter.rooms.get(encrypt(twitchId));
    return !!room && room.size > 0;
  } catch (_) {
    return false;
  }
}

// Disconnect listeners nobody has used for IDLE_MS. They come back by themselves when
// the streamer opens their dashboard or presses Set Command / Restart.
function sweepIdleListeners(now = Date.now()) {
  let closed = 0;
  for (const [username, meta] of [...listenerMeta.entries()]) {
    if (hasOpenPage(meta.twitchId)) {
      meta.lastActivity = now;
      continue;
    }
    if (now - meta.lastActivity < IDLE_MS) continue;

    console.log(`💤 Closing idle chat listener for ${username} (no activity for ${Math.round((now - meta.lastActivity) / 360000) / 10}h).`);
    stopChatListenerForStreamer(username);
    closed++;
  }
  return closed;
}

function startIdleSweeper() {
  setInterval(() => {
    try { sweepIdleListeners(); } catch (err) { console.error('❌ Idle sweep failed:', err.message || err); }
  }, SWEEP_INTERVAL_MS).unref();
  console.log(`💤 Idle listener sweep every ${SWEEP_INTERVAL_MS / 3600000}h (closing listeners unused for ${IDLE_MS / 3600000}h or more).`);
}

// After a deploy/restart every listener is gone. Reconnect the ones that matter:
// streamers with an active giveaway AND a session that is still valid (logged in
// within the last 7 days). Dormant accounts are deliberately skipped.
async function restoreChatListeners() {
  try {
    const rows = await prisma.$queryRaw`
      SELECT DISTINCT u."twitchId" AS "twitchId", u."username" AS "username"
      FROM "User" u
      JOIN "Giveaway" g ON g."userId" = u."id" AND g."isActive" = true
      JOIN user_sessions s ON s.sess->'passport'->>'user' = u."id"
      WHERE s.expire > NOW()`;

    for (const row of rows) {
      await startChatListenerForStreamer(row.username, row.twitchId);
      await new Promise(resolve => setTimeout(resolve, 400)); // be gentle with Twitch
    }
    console.log(`🔄 Restored chat listeners for ${rows.length} streamer(s) with an active giveaway.`);
  } catch (err) {
    console.error('❌ Failed to restore chat listeners:', err.message || err);
  }
}

module.exports = {
  startChatListenerForStreamer,
  stopChatListenerForStreamer,
  restoreChatListeners,
  invalidateStreamerCache,
  markActive,
  sweepIdleListeners,
  startIdleSweeper,
  lockGiveaway,
  unlockGiveaway
};
