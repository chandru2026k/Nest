const express = require('express');
const { query, get, run } = require('../db');
const { authenticateToken, optionalToken } = require('../middleware/auth');

const router = express.Router();

// Get active stories (from all users or users you follow, grouped by user)
router.get('/', optionalToken, async (req, res) => {
  try {
    const currentUserId = req.user ? req.user.id : 0;

    // Fetch active stories (less than 24 hours old)
    // Visible if user is public OR self OR followed
    const stories = await query(`
      SELECT s.id, s.user_id, s.media_url, s.caption, s.created_at, s.expires_at,
             u.username, u.name, u.avatar_url, u.is_private
      FROM stories s
      JOIN users u ON s.user_id = u.id
      WHERE s.expires_at > CURRENT_TIMESTAMP
        AND (u.is_private = 0 OR s.user_id = ? OR s.user_id IN (SELECT following_id FROM followers WHERE follower_id = ?))
      ORDER BY s.created_at ASC
    `, [currentUserId, currentUserId]);

    // Group stories by user
    const grouped = {};
    for (const s of stories) {
      if (!grouped[s.user_id]) {
        grouped[s.user_id] = {
          user_id: s.user_id,
          username: s.username,
          name: s.name,
          avatar_url: s.avatar_url,
          is_self: currentUserId === s.user_id,
          stories: []
        };
      }
      grouped[s.user_id].stories.push({
        id: s.id,
        media_url: s.media_url,
        caption: s.caption,
        created_at: s.created_at,
        expires_at: s.expires_at
      });
    }

    const groupsList = Object.values(grouped);

    // Put current user's story first if present
    groupsList.sort((a, b) => (b.is_self ? 1 : 0) - (a.is_self ? 1 : 0));

    res.json({ storyGroups: groupsList });
  } catch (error) {
    console.error('Fetch stories error:', error);
    res.status(500).json({ error: 'Failed to fetch stories.' });
  }
});

// Create new story
router.post('/', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const { media_url, caption } = req.body;

    if (!media_url || !media_url.trim()) {
      return res.status(400).json({ error: 'Story media is required.' });
    }

    const cleanCaption = caption ? caption.trim() : '';

    const result = await run(
      'INSERT INTO stories (user_id, media_url, caption) VALUES (?, ?, ?)',
      [userId, media_url.trim(), cleanCaption]
    );

    const story = await get('SELECT * FROM stories WHERE id = ?', [result.id]);

    if (req.io) {
      req.io.emit('new_story', { user_id: userId, story_id: result.id });
    }

    res.status(201).json({
      message: 'Story added successfully! 📸',
      story
    });
  } catch (error) {
    console.error('Create story error:', error);
    res.status(500).json({ error: 'Failed to create story.' });
  }
});

// Delete own story
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const storyId = req.params.id;

    const story = await get('SELECT id, user_id FROM stories WHERE id = ?', [storyId]);
    if (!story) {
      return res.status(404).json({ error: 'Story not found.' });
    }

    if (story.user_id !== userId) {
      return res.status(403).json({ error: 'Not authorized to delete this story.' });
    }

    await run('DELETE FROM stories WHERE id = ?', [storyId]);

    if (req.io) {
      req.io.emit('delete_story', { story_id: storyId, user_id: userId });
    }

    res.json({ message: 'Story deleted.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete story.' });
  }
});

module.exports = router;
