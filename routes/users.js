const express = require('express');
const { query, get, run } = require('../db');
const { authenticateToken, optionalToken } = require('../middleware/auth');

const router = express.Router();

// Search users by username (or name)
router.get('/search', optionalToken, async (req, res) => {
  try {
    const q = (req.query.q || '').trim().toLowerCase();
    const currentUserId = req.user ? req.user.id : 0;

    if (!q) {
      return res.json({ users: [] });
    }

    const cleanQuery = q.startsWith('@') ? q.slice(1) : q;

    const users = await query(
      `SELECT u.id, u.username, u.name, u.bio, u.avatar_url,
              (SELECT COUNT(*) FROM followers WHERE following_id = u.id) AS followers_count,
              EXISTS(SELECT 1 FROM followers WHERE follower_id = ? AND following_id = u.id) AS is_following
       FROM users u
       WHERE (LOWER(u.username) LIKE ? OR LOWER(u.name) LIKE ?)
         AND (u.hide_from_search = 0 OR u.id = ?)
       ORDER BY (LOWER(u.username) = ?) DESC,
                (LOWER(u.username) LIKE ?) DESC,
                followers_count DESC
       LIMIT 15`,
      [currentUserId, `%${cleanQuery}%`, `%${cleanQuery}%`, currentUserId, cleanQuery, `${cleanQuery}%`]
    );

    res.json({
      users: users.map(u => ({
        ...u,
        bio: u.bio === 'Joined via Google' ? '' : u.bio,
        followers_count: Number(u.followers_count || 0),
        is_following: Boolean(u.is_following)
      }))
    });
  } catch (error) {
    console.error('Search users error:', error);
    res.status(500).json({ error: 'Failed to search users.' });
  }
});

// Get user profile by username
router.get('/:username', optionalToken, async (req, res) => {
  try {
    const username = req.params.username.toLowerCase();
    const currentUserId = req.user ? req.user.id : null;

    const user = await get(
      `SELECT id, username, email, name, bio, avatar_url, theme, is_private, created_at,
        (SELECT COUNT(*) FROM posts WHERE user_id = users.id) AS post_count,
        (SELECT COUNT(*) FROM followers WHERE following_id = users.id) AS followers_count,
        (SELECT COUNT(*) FROM followers WHERE follower_id = users.id) AS following_count
       FROM users WHERE username = ?`,
      [username]
    );

    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    let isFollowing = false;
    let followRequestPending = false;
    if (currentUserId && currentUserId !== user.id) {
      const followCheck = await get(
        'SELECT 1 FROM followers WHERE follower_id = ? AND following_id = ?',
        [currentUserId, user.id]
      );
      isFollowing = !!followCheck;

      if (!isFollowing && user.is_private) {
        const reqCheck = await get(
          "SELECT 1 FROM follow_requests WHERE requester_id = ? AND target_id = ? AND status = 'pending'",
          [currentUserId, user.id]
        );
        followRequestPending = !!reqCheck;
      }
    }

    const isSelf = currentUserId === user.id;
    const canViewContent = !user.is_private || isSelf || isFollowing;
    if (user.bio === 'Joined via Google') user.bio = '';

    let posts = [];
    if (canViewContent) {
      // Get user's recent posts
      posts = await query(
        `SELECT p.*, u.username, u.name, u.avatar_url,
          (SELECT COUNT(*) FROM likes WHERE post_id = p.id) AS likes_count,
          (SELECT COUNT(*) FROM comments WHERE post_id = p.id) AS comments_count,
          (SELECT COUNT(*) FROM reposts WHERE post_id = p.id) AS reposts_count,
          EXISTS(SELECT 1 FROM likes WHERE post_id = p.id AND user_id = ?) AS user_liked,
          EXISTS(SELECT 1 FROM reposts WHERE post_id = p.id AND user_id = ?) AS user_reposted,
          EXISTS(SELECT 1 FROM bookmarks WHERE post_id = p.id AND user_id = ?) AS user_bookmarked,
          EXISTS(SELECT 1 FROM followers WHERE follower_id = ? AND following_id = p.user_id) AS is_following
         FROM posts p
         JOIN users u ON p.user_id = u.id
         WHERE p.user_id = ?
         ORDER BY p.created_at DESC`,
        [currentUserId || 0, currentUserId || 0, currentUserId || 0, currentUserId || 0, user.id]
      );
    }

    res.json({
      profile: {
        ...user,
        is_following: isFollowing,
        is_self: isSelf,
        follow_request_pending: followRequestPending,
        can_view_content: canViewContent
      },
      posts: posts.map(p => ({
        ...p,
        likes_count: Number(p.likes_count || 0),
        comments_count: Number(p.comments_count || 0),
        reposts_count: Number(p.reposts_count || 0),
        user_liked: Boolean(p.user_liked),
        user_reposted: Boolean(p.user_reposted),
        user_bookmarked: Boolean(p.user_bookmarked),
        is_following: Boolean(p.is_following),
        is_owner: currentUserId === p.user_id
      }))
    });
  } catch (error) {
    console.error('Fetch profile error:', error);
    res.status(500).json({ error: 'Failed to retrieve profile.' });
  }
});

// Update own profile
router.put('/me', authenticateToken, async (req, res) => {
  try {
    const { name, bio, avatar_url, theme, username, is_private, allow_dms_from, show_online_status, allow_tagging, hide_from_search } = req.body;
    const userId = req.user.id;

    if (!name || !name.trim()) {
      return res.status(400).json({ error: 'Name cannot be empty.' });
    }

    // If username is being changed, verify uniqueness
    if (username && username.trim()) {
      const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
      if (cleanUsername.length < 3) {
        return res.status(400).json({ error: 'Username must be at least 3 characters (letters, numbers, underscores).' });
      }

      const existing = await get('SELECT id FROM users WHERE username = ? AND id != ?', [cleanUsername, userId]);
      if (existing) {
        return res.status(409).json({ error: `@${cleanUsername} is already taken by another creator.` });
      }

      await run('UPDATE users SET username = ? WHERE id = ?', [cleanUsername, userId]);
    }

    const cleanTheme = (theme === 'light' || theme === 'dark') ? theme : 'dark';
    const cleanIsPrivate = is_private === 1 || is_private === true || is_private === '1' ? 1 : 0;
    const cleanAllowDms = ['everyone', 'following', 'nobody'].includes(allow_dms_from) ? allow_dms_from : 'everyone';
    const cleanShowOnline = show_online_status === 0 || show_online_status === false ? 0 : 1;
    const cleanAllowTagging = allow_tagging === 0 || allow_tagging === false ? 0 : 1;
    const cleanHideSearch = hide_from_search === 1 || hide_from_search === true ? 1 : 0;

    await run(
      `UPDATE users SET 
        name = ?, 
        bio = ?, 
        avatar_url = COALESCE(NULLIF(?, ''), avatar_url), 
        theme = ?, 
        is_private = ?,
        allow_dms_from = ?,
        show_online_status = ?,
        allow_tagging = ?,
        hide_from_search = ?
       WHERE id = ?`,
      [
        name.trim(),
        bio !== undefined ? bio.trim() : '',
        avatar_url || null,
        cleanTheme,
        cleanIsPrivate,
        cleanAllowDms,
        cleanShowOnline,
        cleanAllowTagging,
        cleanHideSearch,
        userId
      ]
    );

    const updatedUser = await get('SELECT id, username, email, name, bio, avatar_url, theme, is_private, allow_dms_from, show_online_status, allow_tagging, hide_from_search FROM users WHERE id = ?', [userId]);

    res.json({ message: 'Profile & Privacy settings updated successfully', user: updatedUser });
  } catch (error) {
    console.error('Update profile error:', error);
    if ((error.message && error.message.includes('UNIQUE constraint failed: users.username')) || error.code === '23505') {
      return res.status(409).json({ error: 'This username is already taken.' });
    }
    res.status(500).json({ error: 'Failed to update profile.' });
  }
});

// Update user theme preference quickly
router.put('/me/theme', authenticateToken, async (req, res) => {
  try {
    const { theme } = req.body;
    const cleanTheme = theme === 'light' ? 'light' : 'dark';
    await run('UPDATE users SET theme = ? WHERE id = ?', [cleanTheme, req.user.id]);
    res.json({ message: 'Theme updated', theme: cleanTheme });
  } catch (error) {
    console.error('Update theme error:', error);
    res.status(500).json({ error: 'Failed to update theme.' });
  }
});

// Follow user (handles private account request vs instant public follow)
router.post('/:username/follow', authenticateToken, async (req, res) => {
  try {
    const targetUsername = req.params.username.toLowerCase();
    const currentUserId = req.user.id;

    const targetUser = await get('SELECT id, is_private, username, name FROM users WHERE username = ?', [targetUsername]);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found.' });
    }

    if (targetUser.id === currentUserId) {
      return res.status(400).json({ error: 'You cannot follow yourself.' });
    }

    // Check if already following
    const alreadyFollowing = await get(
      'SELECT 1 FROM followers WHERE follower_id = ? AND following_id = ?',
      [currentUserId, targetUser.id]
    );

    if (alreadyFollowing) {
      return res.json({ message: 'Already following', is_following: true });
    }

    // If target account is private, create or check a follow request
    if (targetUser.is_private) {
      const existingReq = await get(
        'SELECT id, status FROM follow_requests WHERE requester_id = ? AND target_id = ?',
        [currentUserId, targetUser.id]
      );

      if (existingReq && existingReq.status === 'pending') {
        // Cancel request (toggle behavior)
        await run('DELETE FROM follow_requests WHERE id = ?', [existingReq.id]);
        return res.json({
          message: 'Follow request canceled',
          is_following: false,
          request_pending: false
        });
      }

      if (existingReq) {
        await run("UPDATE follow_requests SET status = 'pending' WHERE id = ?", [existingReq.id]);
      } else {
        await run(
          "INSERT INTO follow_requests (requester_id, target_id, status) VALUES (?, ?, 'pending')",
          [currentUserId, targetUser.id]
        );
      }

      // Create notification
      await run(
        "INSERT INTO notifications (recipient_id, sender_id, type) VALUES (?, ?, 'follow_request')",
        [targetUser.id, currentUserId]
      );

      if (req.io) {
        req.io.emit(`notification_${targetUser.id}`, {
          type: 'follow_request',
          sender_id: currentUserId,
          sender_username: req.user.username
        });
      }

      return res.json({
        message: 'Follow request sent to @' + targetUser.username,
        is_following: false,
        request_pending: true
      });
    }

    // Public account: instant follow
    try {
      await run('INSERT INTO followers (follower_id, following_id) VALUES (?, ?)', [currentUserId, targetUser.id]);
      
      // Notify target user
      await run(
        'INSERT INTO notifications (recipient_id, sender_id, type) VALUES (?, ?, ?)',
        [targetUser.id, currentUserId, 'follow']
      );
      if (req.io) {
        req.io.emit(`notification_${targetUser.id}`, { type: 'follow' });
      }
    } catch (e) {
      // already following
    }

    const followersCount = await get('SELECT COUNT(*) AS count FROM followers WHERE following_id = ?', [targetUser.id]);

    res.json({
      message: 'Followed successfully',
      is_following: true,
      request_pending: false,
      followers_count: followersCount.count
    });
  } catch (error) {
    console.error('Follow error:', error);
    res.status(500).json({ error: 'Failed to follow user.' });
  }
});

// Follow requests management
router.get('/requests/pending', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const requests = await query(
      `SELECT r.id AS request_id, r.created_at, u.id AS requester_id, u.username, u.name, u.avatar_url, u.bio
       FROM follow_requests r
       JOIN users u ON r.requester_id = u.id
       WHERE r.target_id = ? AND r.status = 'pending'
       ORDER BY r.created_at DESC`,
      [userId]
    );

    res.json({ requests });
  } catch (error) {
    res.status(500).json({ error: 'Failed to fetch follow requests.' });
  }
});

// Accept follow request
router.post('/requests/:requestId/accept', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const requestId = req.params.requestId;

    const request = await get(
      "SELECT id, requester_id, target_id FROM follow_requests WHERE id = ? AND target_id = ? AND status = 'pending'",
      [requestId, userId]
    );

    if (!request) {
      return res.status(404).json({ error: 'Follow request not found.' });
    }

    // Add to followers safely across SQLite & PostgreSQL
    const alreadyFollowing = await get(
      'SELECT 1 FROM followers WHERE follower_id = ? AND following_id = ?',
      [request.requester_id, userId]
    );
    if (!alreadyFollowing) {
      await run('INSERT INTO followers (follower_id, following_id) VALUES (?, ?)', [request.requester_id, userId]);
    }
    // Delete or update request
    await run('DELETE FROM follow_requests WHERE id = ?', [requestId]);

    // Notify requester
    await run("INSERT INTO notifications (recipient_id, sender_id, type) VALUES (?, ?, 'follow_accept')", [request.requester_id, userId]);
    if (req.io) {
      req.io.emit(`notification_${request.requester_id}`, { type: 'follow_accept' });
    }

    res.json({ message: 'Follow request accepted!' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to accept follow request.' });
  }
});

// Decline follow request
router.post('/requests/:requestId/decline', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const requestId = req.params.requestId;

    await run('DELETE FROM follow_requests WHERE id = ? AND target_id = ?', [requestId, userId]);
    res.json({ message: 'Follow request declined.' });
  } catch (error) {
    res.status(500).json({ error: 'Failed to decline follow request.' });
  }
});

// Unfollow user
router.post('/:username/unfollow', authenticateToken, async (req, res) => {
  try {
    const targetUsername = req.params.username.toLowerCase();
    const currentUserId = req.user.id;

    const targetUser = await get('SELECT id FROM users WHERE username = ?', [targetUsername]);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found.' });
    }

    await run('DELETE FROM followers WHERE follower_id = ? AND following_id = ?', [currentUserId, targetUser.id]);

    const followersCount = await get('SELECT COUNT(*) AS count FROM followers WHERE following_id = ?', [targetUser.id]);

    res.json({
      message: 'Unfollowed successfully',
      is_following: false,
      followers_count: followersCount.count
    });
  } catch (error) {
    console.error('Unfollow error:', error);
    res.status(500).json({ error: 'Failed to unfollow user.' });
  }
});

// Discover users / suggestions
router.get('/explore/suggestions', optionalToken, async (req, res) => {
  try {
    const currentUserId = req.user ? req.user.id : 0;
    const users = await query(
      `SELECT u.id, u.username, u.name, u.bio, u.avatar_url,
        (SELECT COUNT(*) FROM followers WHERE following_id = u.id) AS followers_count,
        EXISTS(SELECT 1 FROM followers WHERE follower_id = ? AND following_id = u.id) AS is_following
       FROM users u
       WHERE u.id != ?
       ORDER BY followers_count DESC, u.id DESC
       LIMIT 10`,
      [currentUserId, currentUserId]
    );

    res.json({
      users: users.map(u => ({
        ...u,
        bio: u.bio === 'Joined via Google' ? '' : u.bio,
        followers_count: Number(u.followers_count || 0),
        is_following: Boolean(u.is_following)
      }))
    });
  } catch (error) {
    console.error('Explore users error:', error);
    res.status(500).json({ error: 'Failed to retrieve suggestions.' });
  }
});

module.exports = router;
