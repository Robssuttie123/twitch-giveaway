const express = require('express');
const passport = require('passport');
const TwitchStrategy = require('passport-twitch-new').Strategy;
const router = express.Router();
const prisma = require('../db');
const { encryptToken } = require('../utils/tokenCrypto');
require('dotenv').config();

const {
  startChatListenerForStreamer,
  stopChatListenerForStreamer,
  unlockGiveaway
} = require('../chatBot');

passport.use(new TwitchStrategy({
  clientID: process.env.TWITCH_CLIENT_ID,
  clientSecret: process.env.TWITCH_CLIENT_SECRET,
  callbackURL: process.env.TWITCH_CALLBACK_URL,
  scope: ['user:read:email', 'chat:read', 'chat:edit']
}, async (accessToken, refreshToken, profile, done) => {
  try {
    const user = await prisma.user.upsert({
      where: { twitchId: profile.id },
      update: {
        username: profile.login, // keep in step with Twitch name changes
        accessToken: encryptToken(accessToken),
        refreshToken: encryptToken(refreshToken),
        lastLoginAt: new Date()
      },
      create: {
        twitchId: profile.id,
        username: profile.login,
        command: "!giveaway",
        accessToken: encryptToken(accessToken),
        refreshToken: encryptToken(refreshToken),
        lastLoginAt: new Date()
      }
    });

    stopChatListenerForStreamer(profile.login);
    await startChatListenerForStreamer(profile.login, profile.id);

    return done(null, user);
  } catch (err) {
    console.error('Twitch strategy error:', err);
    return done(err);
  }
}));

passport.serializeUser((user, done) => done(null, user.id));
passport.deserializeUser(async (id, done) => {
  try {
    const user = await prisma.user.findUnique({ where: { id } });
    // false (not null) tells passport the account is gone, e.g. removed by the daily cleanup
    done(null, user || false);
  } catch (err) {
    done(err);
  }
});

router.get('/auth/twitch', passport.authenticate('twitch'));

router.get('/auth/twitch/callback',
  passport.authenticate('twitch', {
    failureRedirect: '/',
    successRedirect: '/dashboard'
  })
);

// ✅ Logout: clears the session. If this was the streamer's last logged-in
// session it also ends the giveaway (deleting entries); if they are still logged
// in somewhere else (e.g. phone + PC) the giveaway keeps running there.
router.post('/logout', async (req, res, next) => {
  try {
    if (req.user) {
      const { id: userId, twitchId, username } = req.user;

      const otherSessions = await prisma.$queryRaw`
        SELECT 1 FROM user_sessions
        WHERE sess->'passport'->>'user' = ${userId}
          AND expire > NOW()
          AND sid <> ${req.sessionID}
        LIMIT 1`;

      if (otherSessions.length === 0) {
        // Stop chat listener
        stopChatListenerForStreamer(username);
        unlockGiveaway(userId);

        // Find and delete active giveaway + entries + kicked users in the right order
        const activeGiveaway = await prisma.giveaway.findFirst({
          where: { userId, isActive: true }
        });

        if (activeGiveaway) {
          await prisma.$transaction([
            prisma.kickedUser.deleteMany({
              where: { giveawayId: activeGiveaway.id }
            }),
            prisma.entry.deleteMany({
              where: { giveawayId: activeGiveaway.id }
            }),
            prisma.giveaway.delete({
              where: { id: activeGiveaway.id }
            })
          ]);

          // Emit overlay reset
          const { encrypt } = require('../utils/crypto');
          const { getIO } = require('../socket');
          const io = getIO();
          const encryptedTwitchId = encrypt(twitchId);
          io.to(encryptedTwitchId).emit('giveawayReset');
        }
      }
    }

    // Cleanup session
    req.logout(err => {
      if (err) return next(err);
      req.session.destroy(() => {
        res.clearCookie('connect.sid');
        res.redirect('/');
      });
    });
  } catch (err) {
    console.error("❌ Logout cleanup error:", err);
    res.redirect('/');
  }
});

module.exports = router;
