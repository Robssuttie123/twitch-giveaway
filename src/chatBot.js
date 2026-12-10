const tmi = require('tmi.js');
const axios = require('axios');
const prisma = require('./db');
const { getIO } = require('./socket');
const { encrypt } = require('./utils/crypto');
const { encryptToken, decryptToken } = require('./utils/tokenCrypto');

const connectedClients = {};
const connecting = new Set(); // usernames with a connection attempt in progress
const lockedGiveaways = new Set();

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

async function startChatListenerForStreamer(twitchUsername, twitchId) {
  if (connectedClients[twitchUsername] || connecting.has(twitchUsername)) return;
  connecting.add(twitchUsername);

  try {
    const user = await prisma.user.findUnique({ where: { twitchId } });
    if (!user || !user.accessToken) return;

    const client = await connectClient(user, twitchUsername);
    if (!client) return;

    console.log('🟢 Connected to chat as:', twitchUsername);

    client.on('message', async (channel, tags, message, self) => {
      if (self) return;

      const username = tags.username.toLowerCase();
      const command = message.trim().toLowerCase();

      const freshUser = await prisma.user.findUnique({ where: { twitchId } });
      if (!freshUser) return;

      // ✅ Check if giveaway is locked (no new entries allowed)
      if (isGiveawayLocked(freshUser.id)) {
        return; // Ignore new entries
      }

      const expected = freshUser.command.toLowerCase();
      if (command !== expected) return;

      const activeGiveaway = await prisma.giveaway.findFirst({
        where: { userId: freshUser.id, isActive: true }
      });
      if (!activeGiveaway) return;

      // ✅ Check if user was previously kicked from this giveaway
      const isKicked = await prisma.kickedUser.findFirst({
        where: {
          giveawayId: activeGiveaway.id,
          username
        }
      });
      if (isKicked) {
        return;
      }

      // ✅ Check for existing entry
      const alreadyEntered = await prisma.entry.findFirst({
        where: {
          giveawayId: activeGiveaway.id,
          username
        }
      });
      if (alreadyEntered) return;

      try {
        await prisma.entry.create({
          data: {
            username,
            twitchId,
            giveawayId: activeGiveaway.id
          }
        });

        const io = getIO();
        const encryptedTwitchId = encrypt(twitchId);
        io.to(encryptedTwitchId).emit('entryUpdate', { entry: username });

        console.log(`${username} entered the giveaway for ${channel}`);
      } catch (err) {
        if (err.code === 'P2002') {
          console.log(`⚠️ Duplicate entry prevented for ${username} in giveaway ${activeGiveaway.id}`);
        } else {
          console.error('❌ Error creating entry:', err);
        }
      }
    });

    connectedClients[twitchUsername] = client;
  } finally {
    connecting.delete(twitchUsername);
  }
}

function stopChatListenerForStreamer(twitchUsername) {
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
  lockGiveaway,
  unlockGiveaway
};
