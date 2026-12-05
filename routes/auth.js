const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { query, get, run } = require('../db');
const { authenticateToken, JWT_SECRET } = require('../middleware/auth');

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '679576777730-r3om9cbrloncgneitb0effo2b3695t2t.apps.googleusercontent.com';
const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

const router = express.Router();

// Google OAuth Login / Registration Endpoint
router.post('/google', async (req, res) => {
  try {
    const { credential } = req.body;
    if (!credential) {
      return res.status(400).json({ error: 'Google credential token is required.' });
    }

    // Verify token with Google
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID
    });

    const payload = ticket.getPayload();
    const { email, name, picture, sub: googleId } = payload;

    if (!email) {
      return res.status(400).json({ error: 'Google account did not return an email address.' });
    }

    const cleanEmail = email.trim().toLowerCase();

    // Check if user exists by email
    let user = await get('SELECT * FROM users WHERE email = ?', [cleanEmail]);

    if (!user) {
      // Generate clean unique username from email
      let baseUsername = cleanEmail.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
      if (!baseUsername || baseUsername.length < 3) baseUsername = 'user';
      let uniqueUsername = baseUsername;
      let counter = 1;

      while (await get('SELECT id FROM users WHERE username = ?', [uniqueUsername])) {
        uniqueUsername = `${baseUsername}${counter++}`;
      }

      // Generate random password hash for Google users
      const randomPassword = Math.random().toString(36).slice(-10) + Date.now();
      const salt = await bcrypt.genSalt(10);
      const hashedPassword = await bcrypt.hash(randomPassword, salt);
      const avatar = picture || `https://api.dicebear.com/7.x/bottts/svg?seed=${uniqueUsername}`;

      const result = await run(
        'INSERT INTO users (username, email, password, name, bio, avatar_url, theme) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [uniqueUsername, cleanEmail, hashedPassword, name || uniqueUsername, '', avatar, 'dark']
      );

      user = await get('SELECT * FROM users WHERE id = ?', [result.id]);
    }

    if (user && user.bio === 'Joined via Google') {
      await run('UPDATE users SET bio = ? WHERE id = ?', ['', user.id]);
      user.bio = '';
    }

    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });
    delete user.password;

    res.json({
      message: 'Google Sign-In successful!',
      token,
      user
    });
  } catch (error) {
    console.error('Google Sign-In verification error:', error);
    res.status(401).json({ error: 'Google authentication failed. Please try again.' });
  }
});

// Check username availability endpoint
router.get('/check-username/:username', async (req, res) => {
  try {
    const raw = req.params.username.trim().toLowerCase();
    const cleanUsername = raw.replace(/[^a-z0-9_]/g, '');

    if (!cleanUsername || cleanUsername.length < 3) {
      return res.json({ available: false, error: 'Username must be at least 3 characters (letters, numbers, underscores).' });
    }

    const existing = await get('SELECT id FROM users WHERE username = ?', [cleanUsername]);
    res.json({
      available: !existing,
      username: cleanUsername,
      message: existing ? 'Username is already taken' : 'Username is available!'
    });
  } catch (error) {
    res.status(500).json({ error: 'Server error checking username.' });
  }
});

// Register
router.post('/register', async (req, res) => {
  try {
    const { username, email, password, name, bio } = req.body;

    if (!username || !email || !password || !name) {
      return res.status(400).json({ error: 'Username, email, password, and name are required.' });
    }

    const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    const cleanEmail = email.trim().toLowerCase();

    if (cleanUsername.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 characters long and contain only letters, numbers, or underscores.' });
    }

    // Strict uniqueness check for username
    const existingUsername = await get('SELECT id FROM users WHERE username = ?', [cleanUsername]);
    if (existingUsername) {
      return res.status(409).json({ error: `@${cleanUsername} is already taken. Please choose another username.` });
    }

    // Strict uniqueness check for email
    const existingEmail = await get('SELECT id FROM users WHERE email = ?', [cleanEmail]);
    if (existingEmail) {
      return res.status(409).json({ error: `An account with ${cleanEmail} already exists. Please sign in instead.` });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    const avatar = `https://api.dicebear.com/7.x/bottts/svg?seed=${cleanUsername}`;

    const result = await run(
      'INSERT INTO users (username, email, password, name, bio, avatar_url, theme) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [cleanUsername, cleanEmail, hashedPassword, name.trim(), bio || '', avatar, 'dark']
    );

    const token = jwt.sign({ id: result.id, username: cleanUsername }, JWT_SECRET, { expiresIn: '7d' });

    res.status(201).json({
      message: 'User registered successfully',
      token,
      user: {
        id: result.id,
        username: cleanUsername,
        email: cleanEmail,
        name: name.trim(),
        bio: bio || '',
        avatar_url: avatar,
        theme: 'dark'
      }
    });
  } catch (error) {
    console.error('Registration error:', error);
    if (error.message && error.message.includes('UNIQUE constraint failed: users.username')) {
      return res.status(409).json({ error: 'This username is already taken. Please pick another.' });
    }
    res.status(500).json({ error: 'Server error during registration.' });
  }
});

// Login
router.post('/login', async (req, res) => {
  try {
    const { login, password } = req.body;
    if (!login || !password) {
      return res.status(400).json({ error: 'Username/email and password are required.' });
    }

    const cleanLogin = login.trim().toLowerCase();
    const user = await get(
      'SELECT * FROM users WHERE username = ? OR email = ?',
      [cleanLogin, cleanLogin]
    );

    if (!user) {
      return res.status(401).json({ error: 'Invalid username/email or password.' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(401).json({ error: 'Invalid username/email or password.' });
    }

    const token = jwt.sign({ id: user.id, username: user.username }, JWT_SECRET, { expiresIn: '7d' });

    delete user.password;
    if (user.bio === 'Joined via Google') user.bio = '';
    res.json({
      message: 'Login successful',
      token,
      user
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Server error during login.' });
  }
});

// Current User Profile (Me)
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await get(
      `SELECT id, username, email, name, bio, avatar_url, theme,
              is_private, allow_dms_from, show_online_status, allow_tagging, hide_from_search,
              created_at,
        (SELECT COUNT(*) FROM posts WHERE user_id = users.id) AS post_count,
        (SELECT COUNT(*) FROM followers WHERE following_id = users.id) AS followers_count,
        (SELECT COUNT(*) FROM followers WHERE follower_id = users.id) AS following_count
       FROM users WHERE id = ?`,
      [req.user.id]
    );

    if (!user) {
      return res.status(404).json({ error: 'User not found.' });
    }

    if (user.bio === 'Joined via Google') user.bio = '';

    res.json({ user });
  } catch (error) {
    console.error('Fetch me error:', error);
    res.status(500).json({ error: 'Server error fetching user profile.' });
  }
});

module.exports = router;
