const express = require('express');
const router = express.Router();
const postLimiter = require('../middleware/ratelimit');
const { ensureAuthenticated } = require('../middleware/authMiddleware');
const prisma = require('../db');
const asyncHandler = require('../utils/asyncHandler');
const { getIO } = require('../socket');
const { sampleSize } = require('lodash');
const { startChatListenerForStreamer, stopChatListenerForStreamer, lockGiveaway, unlockGiveaway, invalidateStreamerCache, markActive } = require('../chatBot');
const { encrypt } = require('../utils/crypto');
const styleLimiter = require('../middleware/styleRatelimit');
const OverlayStyle = require('../../public/js/overlayStyle.js');

// Any dashboard request counts as activity, so an in-use chat listener is never closed as idle.
router.use((req, res, next) => {
  if (req.user && req.user.username) markActive(req.user.username);
  next();
});

// Standalone route (was nested before)
router.get('/instructions', (req, res) => {
  res.render('instructions');
});

// GET /dashboard
router.get('/dashboard', ensureAuthenticated, asyncHandler(async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { twitchId: req.user.twitchId }
  });

  if (!user) return res.redirect('/auth/twitch');

  // After a deploy/restart the chat listener is gone until someone logs in again.
  // Opening the dashboard brings it back (no-op if it is already connected).
  startChatListenerForStreamer(user.username, user.twitchId)
    .catch(err => console.error('❌ Could not start chat listener:', err.message || err));

  const latestGiveaway = await prisma.giveaway.findFirst({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    include: { entries: true }
  });

  const entries = latestGiveaway?.entries ?? [];
  const encryptedTwitchId = encrypt(user.twitchId);

  const commandUpdated = req.session.commandUpdated ?? null;
  const winners = req.session.winners ?? [];
  const warning = req.session.warning ?? null;

  req.session.commandUpdated = null;
  req.session.winners = null;
  req.session.warning = null;

  const isAdmin = !!(process.env.ADMIN_TWITCH_ID && String(user.twitchId) === String(process.env.ADMIN_TWITCH_ID));

  res.render('dashboard', {
    user,
    entries,
    commandUpdated,
    winners,
    warning,
    encryptedTwitchId,
    isAdmin
  });
}));

// GET /dashboard/customize - the overlay customiser has its own page
router.get('/dashboard/customize', ensureAuthenticated, asyncHandler(async (req, res) => {
  const user = await prisma.user.findUnique({ where: { twitchId: req.user.twitchId } });
  if (!user) return res.redirect('/auth/twitch');

  res.render('customize', {
    user,
    encryptedTwitchId: encrypt(user.twitchId),
    overlayStyle: OverlayStyle.sanitize(user.overlayStyle)
  });
}));

// POST /dashboard/overlay-style  (JSON). Saves how the streamer's overlay looks and updates
// any open OBS overlay instantly. Everything is re-checked here; the browser is never trusted.
router.post('/dashboard/overlay-style', ensureAuthenticated, styleLimiter, asyncHandler(async (req, res) => {
  const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
  const isReset = body.reset === true;
  const hasSettings = Object.keys(OverlayStyle.DEFAULTS).some(k => Object.prototype.hasOwnProperty.call(body, k));
  if (!isReset && !hasSettings) {
    return res.status(400).json({ ok: false, error: 'No settings received.' });
  }

  const style = OverlayStyle.sanitize(isReset ? {} : body);
  await prisma.user.update({
    where: { id: req.user.id },
    data: { overlayStyle: OverlayStyle.compact(style) } // only what differs from the defaults
  });

  try {
    getIO().to(encrypt(req.user.twitchId)).emit('styleUpdated', { style });
  } catch (err) {
    console.error('❌ Could not push overlay style:', err.message || err);
  }

  res.json({ ok: true, style });
}));

// POST /dashboard/command
router.post('/dashboard/command', ensureAuthenticated, postLimiter, asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const twitchId = req.user.twitchId;
  const command = req.body.command?.trim();

  if (!command || command.length > 30) {
    return res.redirect('/dashboard');
  }

  try {
    await prisma.$transaction([
      prisma.user.update({
        where: { id: userId },
        data: { command }
      }),
      prisma.giveaway.updateMany({
        where: { userId, isActive: true },
        data: { isActive: false }
      }),
      prisma.giveaway.create({
        data: {
          title: 'Untitled Giveaway',
          command,
          isActive: true,
          userId
        }
      })
    ]);

    // Unlock on set command
    unlockGiveaway(userId);

    const io = getIO();
    const encryptedTwitchId = encrypt(twitchId);
    io.to(encryptedTwitchId).emit('giveawayReset');
    io.to(encryptedTwitchId).emit('forceResync');
    io.to(encryptedTwitchId).emit('commandUpdated', { command });

    setTimeout(() => {
      stopChatListenerForStreamer(req.user.username);
      startChatListenerForStreamer(req.user.username, twitchId);
    }, 250);

    req.session.commandUpdated = "Command updated successfully!";
    res.redirect('/dashboard');
  } catch (err) {
    console.error("❌ Failed to set command:", err);
    res.redirect('/dashboard');
  }
}));

// POST /dashboard/restart
router.post('/dashboard/restart', ensureAuthenticated, postLimiter, asyncHandler(async (req, res) => {
  const { twitchId, username, id: userId } = req.user;

  try {
    const current = await prisma.giveaway.findFirst({
      where: { userId, isActive: true }
    });

    if (current) {
      await prisma.$transaction([
        prisma.giveaway.update({
          where: { id: current.id },
          data: { isActive: false }
        }),
        prisma.entry.deleteMany({
          where: { giveawayId: current.id }
        }),
        prisma.kickedUser.deleteMany({
          where: { giveawayId: current.id }
        })
      ]);
    }

    await prisma.user.update({
      where: { id: userId },
      data: { command: '!' }
    });

    await prisma.giveaway.create({
      data: {
        title: 'Untitled Giveaway',
        command: '!',
        isActive: true,
        userId
      }
    });

    // Unlock on restart
    unlockGiveaway(userId);

    const io = getIO();
    const encryptedTwitchId = encrypt(twitchId);
    io.to(encryptedTwitchId).emit('giveawayReset');
    io.to(encryptedTwitchId).emit('forceResync');
    io.to(encryptedTwitchId).emit('commandUpdated', { command: '!' });

    setTimeout(() => {
      stopChatListenerForStreamer(username);
      startChatListenerForStreamer(username, twitchId);
    }, 250);

    req.session.commandUpdated = "Giveaway restarted!";
    res.redirect('/dashboard');
  } catch (err) {
    console.error("❌ Failed to restart giveaway:", err);
    res.redirect('/dashboard');
  }
}));

// POST /dashboard/kick/:username
router.post('/dashboard/kick/:username', ensureAuthenticated, asyncHandler(async (req, res) => {
  const { username } = req.params;
  const { id: userId, twitchId } = req.user;

  try {
    const activeGiveaway = await prisma.giveaway.findFirst({
      where: { userId, isActive: true }
    });

    if (!activeGiveaway) return res.redirect('/dashboard');

    const lowerName = username.toLowerCase();

    await prisma.$transaction([
      // remove from entries
      prisma.entry.deleteMany({
        where: {
          giveawayId: activeGiveaway.id,
          username: lowerName
        }
      }),
      // remember as kicked
      prisma.kickedUser.upsert({
        where: {
          giveawayId_username: {
            giveawayId: activeGiveaway.id,
            username: lowerName
          }
        },
        update: {},
        create: {
          giveawayId: activeGiveaway.id,
          username: lowerName
        }
      })
    ]);

    invalidateStreamerCache(twitchId); // the next chat message re-reads entries/kicked

    // Send the fresh full list so overlay redraws accurately
    const updatedEntries = await prisma.entry.findMany({
      where: { giveawayId: activeGiveaway.id }
    });

    const io = getIO();
    const encryptedTwitchId = encrypt(twitchId);
    io.to(encryptedTwitchId).emit('entriesSynced', {
      entries: updatedEntries.map(e => e.username)
    });

    res.redirect('/dashboard');
  } catch (err) {
    console.error("❌ Failed to kick user:", err);
    res.redirect('/dashboard');
  }
}));

// POST /dashboard/pick-winners
router.post('/dashboard/pick-winners', ensureAuthenticated, postLimiter, asyncHandler(async (req, res) => {
  const { twitchId, id: userId } = req.user;
  const numRaw = req.body.numWinners;
  const numWinners = Number.isInteger(Number(numRaw)) && Number(numRaw) > 0
    ? Math.min(Number(numRaw), 10) // the dashboard offers 1-10
    : 1;

  try {
    const latestGiveaway = await prisma.giveaway.findFirst({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      include: { entries: true }
    });

    if (!latestGiveaway || latestGiveaway.entries.length === 0) {
      req.session.winners = [];
      req.session.warning = "No entries available to pick a winner.";
      return res.redirect('/dashboard');
    }

    if (latestGiveaway.entries.length < numWinners) {
      req.session.winners = [];
      req.session.warning = `Only ${latestGiveaway.entries.length} entr${latestGiveaway.entries.length === 1 ? 'y' : 'ies'} available — please reduce the number of winners.`;
      return res.redirect('/dashboard');
    }

    const winners = sampleSize(latestGiveaway.entries, numWinners);
    req.session.winners = winners.map(w => w.username);

    // Lock entries after picking winners (prevents new joiners)
    lockGiveaway(userId);

    const io = getIO();
    const encryptedTwitchId = encrypt(twitchId);

    setTimeout(() => {
      io.to(encryptedTwitchId).emit('winnersAnnounced', {
        winners: req.session.winners
      });
    }, 100);

    res.redirect('/dashboard');
  } catch (err) {
    console.error("❌ Failed to pick winners:", err);
    req.session.warning = "Something went wrong when picking winners.";
    res.redirect('/dashboard');
  }
}));

module.exports = router;
