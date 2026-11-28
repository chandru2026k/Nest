const express = require('express');
const { query, get, run } = require('../db');
const { authenticateToken, optionalToken } = require('../middleware/auth');

const router = express.Router();

// 1. Get Matchmaker Suggestions (based on shared interests & vibe)
router.get('/matchmaker', optionalToken, async (req, res) => {
  try {
    const currentUserId = req.user ? req.user.id : 0;
    let myInterests = [];
    let myCity = '';
    let myLookingFor = 'friends';

    if (currentUserId > 0) {
      const me = await get('SELECT interests, city, looking_for FROM users WHERE id = ?', [currentUserId]);
      if (me) {
        myInterests = (me.interests || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        myCity = (me.city || '').trim().toLowerCase();
        myLookingFor = me.looking_for || 'friends';
      }
    }

    // Get candidate users
    const candidates = await query(`
      SELECT u.id, u.username, u.name, u.bio, u.avatar_url, u.interests, u.city, u.looking_for, u.vibe_status,
             (SELECT COUNT(*) FROM followers WHERE following_id = u.id) AS followers_count,
             EXISTS(SELECT 1 FROM followers WHERE follower_id = ? AND following_id = u.id) AS is_following
      FROM users u
      WHERE u.id != ? AND u.hide_from_search = 0
      LIMIT 50
    `, [currentUserId, currentUserId]);

    // Score candidates based on shared interests & location
    const scoredCandidates = candidates.map(user => {
      const userInterests = (user.interests || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      const sharedInterests = myInterests.filter(i => userInterests.includes(i));
      
      let matchScore = 50; // base score
      matchScore += sharedInterests.length * 15;
      if (myCity && user.city && myCity === user.city.trim().toLowerCase()) {
        matchScore += 25;
      }
      if (user.looking_for && user.looking_for === myLookingFor) {
        matchScore += 10;
      }

      return {
        ...user,
        match_score: Math.min(matchScore, 99),
        shared_interests: sharedInterests,
        all_interests: userInterests,
        is_following: Boolean(user.is_following)
      };
    });

    // Sort by highest match score
    scoredCandidates.sort((a, b) => b.match_score - a.match_score);

    res.json({ matches: scoredCandidates });
  } catch (error) {
    console.error('Matchmaker error:', error);
    res.status(500).json({ error: 'Failed to fetch matchmaker connections.' });
  }
});

// 2. Discover by Specific Interest Topic Tag
router.get('/interest/:tag', optionalToken, async (req, res) => {
  try {
    const currentUserId = req.user ? req.user.id : 0;
    const tag = req.params.tag.trim().toLowerCase();

    const users = await query(`
      SELECT u.id, u.username, u.name, u.bio, u.avatar_url, u.interests, u.city, u.vibe_status,
             EXISTS(SELECT 1 FROM followers WHERE follower_id = ? AND following_id = u.id) AS is_following
      FROM users u
      WHERE LOWER(u.interests) LIKE ? AND u.id != ? AND u.hide_from_search = 0
      LIMIT 20
    `, [currentUserId, `%${tag}%`, currentUserId]);

    res.json({ users: users.map(u => ({ ...u, is_following: Boolean(u.is_following) })) });
  } catch (error) {
    res.status(500).json({ error: 'Failed to search by interest.' });
  }
});

// 3. Update Own Connecting Profile (Interests, City, Vibe Status, Looking For)
router.put('/profile', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const { interests, city, looking_for, vibe_status } = req.body;

    const cleanInterests = typeof interests === 'string' ? interests.trim() : (Array.isArray(interests) ? interests.join(', ') : '');
    const cleanCity = city ? city.trim() : '';
    const cleanLookingFor = ['friends', 'creators', 'chill', 'collab'].includes(looking_for) ? looking_for : 'friends';
    const cleanVibe = vibe_status ? vibe_status.trim() : '🌿 Exploring nature';

    await run(`
      UPDATE users SET 
        interests = ?, 
        city = ?, 
        looking_for = ?, 
        vibe_status = ? 
      WHERE id = ?
    `, [cleanInterests, cleanCity, cleanLookingFor, cleanVibe, userId]);

    const updatedUser = await get('SELECT id, username, name, interests, city, looking_for, vibe_status FROM users WHERE id = ?', [userId]);

    res.json({
      message: 'Connecting profile updated! ✨',
      profile: updatedUser
    });
  } catch (error) {
    console.error('Update connect profile error:', error);
    res.status(500).json({ error: 'Failed to update connect profile.' });
  }
});

// 4. Voice Rooms / Live Huddles
router.get('/rooms', optionalToken, async (req, res) => {
  try {
    const rooms = await query(`
      SELECT r.id, r.topic, r.category, r.active_count, r.created_at,
             u.id AS host_id, u.username AS host_username, u.name AS host_name, u.avatar_url AS host_avatar
      FROM voice_rooms r
      JOIN users u ON r.host_id = u.id
      ORDER BY r.created_at DESC
      LIMIT 20
    `);

    res.json({ rooms });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch live rooms.' });
  }
});

router.post('/rooms', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const { topic, category } = req.body;

    if (!topic || !topic.trim()) {
      return res.status(400).json({ error: 'Room topic is required.' });
    }

    const cleanTopic = topic.trim();
    const cleanCategory = category ? category.trim() : 'Chilling';

    const result = await run(
      'INSERT INTO voice_rooms (host_id, topic, category) VALUES (?, ?, ?)',
      [userId, cleanTopic, cleanCategory]
    );

    const room = await get(`
      SELECT r.*, u.username AS host_username, u.name AS host_name, u.avatar_url AS host_avatar
      FROM voice_rooms r
      JOIN users u ON r.host_id = u.id
      WHERE r.id = ?
    `, [result.id]);

    if (req.io) {
      req.io.emit('new_voice_room', room);
    }

    res.status(201).json({ message: 'Live Huddle created! 🎙️', room });
  } catch (error) {
    res.status(500).json({ error: 'Failed to create room.' });
  }
});

module.exports = router;
