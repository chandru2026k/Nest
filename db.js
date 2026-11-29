const path = require('path');
const fs = require('fs');

const DATABASE_URL = process.env.DATABASE_URL;

let isPg = false;
let pgPool = null;
let sqliteDb = null;

if (DATABASE_URL) {
  // Use Cloud PostgreSQL
  isPg = true;
  const { Pool } = require('pg');
  pgPool = new Pool({
    connectionString: DATABASE_URL,
    ssl: DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false }
  });
  console.log('Connected to Cloud PostgreSQL database! 🐘');
} else {
  // Use Local SQLite
  const sqlite3 = require('sqlite3').verbose();
  const DB_PATH = path.join(__dirname, 'database.sqlite');
  sqliteDb = new sqlite3.Database(DB_PATH);
  console.log('Connected to Local SQLite database.');
}

// Convert SQLite parameter markers (?) to PostgreSQL ($1, $2, ...)
function convertSql(sql) {
  if (!isPg) return sql;
  let index = 1;
  return sql.replace(/\?/g, () => `$${index++}`);
}

// Initialize Tables
async function initDb() {
  if (isPg) {
    // PostgreSQL Table Initialization
    try {
      await pgPool.query(`
        CREATE TABLE IF NOT EXISTS users (
          id SERIAL PRIMARY KEY,
          username TEXT UNIQUE NOT NULL,
          email TEXT UNIQUE NOT NULL,
          password TEXT NOT NULL,
          name TEXT NOT NULL,
          bio TEXT DEFAULT '',
          avatar_url TEXT DEFAULT '',
          theme TEXT DEFAULT 'dark',
          is_private INTEGER DEFAULT 0,
          allow_dms_from TEXT DEFAULT 'everyone',
          show_online_status INTEGER DEFAULT 1,
          allow_tagging INTEGER DEFAULT 1,
          hide_from_search INTEGER DEFAULT 0,
          interests TEXT DEFAULT '',
          city TEXT DEFAULT '',
          looking_for TEXT DEFAULT 'friends',
          vibe_status TEXT DEFAULT '🌿 Exploring nature',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS posts (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          content TEXT NOT NULL,
          image_url TEXT DEFAULT '',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS comments (
          id SERIAL PRIMARY KEY,
          post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          content TEXT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS likes (
          id SERIAL PRIMARY KEY,
          post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(post_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS bookmarks (
          id SERIAL PRIMARY KEY,
          post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(post_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS reposts (
          id SERIAL PRIMARY KEY,
          post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(post_id, user_id)
        );

        CREATE TABLE IF NOT EXISTS followers (
          id SERIAL PRIMARY KEY,
          follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          following_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(follower_id, following_id)
        );

        CREATE TABLE IF NOT EXISTS messages (
          id SERIAL PRIMARY KEY,
          sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          content TEXT NOT NULL,
          is_read INTEGER DEFAULT 0,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS notifications (
          id SERIAL PRIMARY KEY,
          recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          sender_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          type TEXT NOT NULL,
          post_id INTEGER REFERENCES posts(id) ON DELETE CASCADE,
          is_read INTEGER DEFAULT 0,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS follow_requests (
          id SERIAL PRIMARY KEY,
          requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          status TEXT DEFAULT 'pending',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(requester_id, target_id)
        );

        CREATE TABLE IF NOT EXISTS voice_rooms (
          id SERIAL PRIMARY KEY,
          host_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          topic TEXT NOT NULL,
          category TEXT DEFAULT 'Chilling',
          active_count INTEGER DEFAULT 1,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS stories (
          id SERIAL PRIMARY KEY,
          user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          media_url TEXT NOT NULL,
          caption TEXT DEFAULT '',
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          expires_at TIMESTAMP DEFAULT (CURRENT_TIMESTAMP + INTERVAL '24 hours')
        );
      `);
      console.log('PostgreSQL schema initialized successfully! ✨');
    } catch (err) {
      console.error('PostgreSQL init error:', err);
    }
  } else {
    // SQLite Table Initialization
    sqliteDb.serialize(() => {
      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS users (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          username TEXT UNIQUE NOT NULL,
          email TEXT UNIQUE NOT NULL,
          password TEXT NOT NULL,
          name TEXT NOT NULL,
          bio TEXT DEFAULT '',
          avatar_url TEXT DEFAULT '',
          theme TEXT DEFAULT 'dark',
          is_private INTEGER DEFAULT 0,
          allow_dms_from TEXT DEFAULT 'everyone',
          show_online_status INTEGER DEFAULT 1,
          allow_tagging INTEGER DEFAULT 1,
          hide_from_search INTEGER DEFAULT 0,
          interests TEXT DEFAULT '',
          city TEXT DEFAULT '',
          looking_for TEXT DEFAULT 'friends',
          vibe_status TEXT DEFAULT '🌿 Exploring nature',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);

      const userColumns = [
        ['is_private', 'INTEGER DEFAULT 0'],
        ['allow_dms_from', 'TEXT DEFAULT "everyone"'],
        ['show_online_status', 'INTEGER DEFAULT 1'],
        ['allow_tagging', 'INTEGER DEFAULT 1'],
        ['hide_from_search', 'INTEGER DEFAULT 0'],
        ['interests', 'TEXT DEFAULT ""'],
        ['city', 'TEXT DEFAULT ""'],
        ['looking_for', 'TEXT DEFAULT "friends"'],
        ['vibe_status', 'TEXT DEFAULT "🌿 Exploring nature"']
      ];
      userColumns.forEach(([col, type]) => {
        sqliteDb.run(`ALTER TABLE users ADD COLUMN ${col} ${type}`, () => {});
      });

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS posts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          content TEXT NOT NULL,
          image_url TEXT DEFAULT '',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
        )
      `);

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          post_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          content TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (post_id) REFERENCES posts (id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
        )
      `);

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS likes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          post_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(post_id, user_id),
          FOREIGN KEY (post_id) REFERENCES posts (id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
        )
      `);

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS bookmarks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          post_id INTEGER NOT NULL,
          user_id INTEGER NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(post_id, user_id),
          FOREIGN KEY (post_id) REFERENCES posts (id) ON DELETE CASCADE,
          FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
        )
      `);

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS notifications (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          recipient_id INTEGER NOT NULL,
          sender_id INTEGER NOT NULL,
          type TEXT NOT NULL,
          post_id INTEGER,
          is_read INTEGER DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (recipient_id) REFERENCES users (id) ON DELETE CASCADE,
          FOREIGN KEY (sender_id) REFERENCES users (id) ON DELETE CASCADE,
          FOREIGN KEY (post_id) REFERENCES posts (id) ON DELETE CASCADE
        )
      `);

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS followers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          follower_id INTEGER NOT NULL,
          following_id INTEGER NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(follower_id, following_id),
          FOREIGN KEY (follower_id) REFERENCES users (id) ON DELETE CASCADE,
          FOREIGN KEY (following_id) REFERENCES users (id) ON DELETE CASCADE
        )
      `);

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          sender_id INTEGER NOT NULL,
          recipient_id INTEGER NOT NULL,
          content TEXT NOT NULL,
          is_read INTEGER DEFAULT 0,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (sender_id) REFERENCES users (id) ON DELETE CASCADE,
          FOREIGN KEY (recipient_id) REFERENCES users (id) ON DELETE CASCADE
        )
      `);

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS follow_requests (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          requester_id INTEGER NOT NULL,
          target_id INTEGER NOT NULL,
          status TEXT DEFAULT 'pending',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          UNIQUE(requester_id, target_id),
          FOREIGN KEY (requester_id) REFERENCES users (id) ON DELETE CASCADE,
          FOREIGN KEY (target_id) REFERENCES users (id) ON DELETE CASCADE
        )
      `);

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS voice_rooms (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          host_id INTEGER NOT NULL,
          topic TEXT NOT NULL,
          category TEXT DEFAULT 'Chilling',
          active_count INTEGER DEFAULT 1,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (host_id) REFERENCES users (id) ON DELETE CASCADE
        )
      `);

      sqliteDb.run(`
        CREATE TABLE IF NOT EXISTS stories (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id INTEGER NOT NULL,
          media_url TEXT NOT NULL,
          caption TEXT DEFAULT '',
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          expires_at DATETIME DEFAULT (DATETIME(CURRENT_TIMESTAMP, '+24 hours')),
          FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
        )
      `);
    });
  }
}

initDb();

// Unified Promise-based Query Methods (SQLite & PostgreSQL Compatible)
const query = async (sql, params = []) => {
  if (isPg) {
    const converted = convertSql(sql);
    const res = await pgPool.query(converted, params);
    return res.rows;
  } else {
    return new Promise((resolve, reject) => {
      sqliteDb.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
      });
    });
  }
};

const get = async (sql, params = []) => {
  if (isPg) {
    const converted = convertSql(sql);
    const res = await pgPool.query(converted, params);
    return res.rows[0] || null;
  } else {
    return new Promise((resolve, reject) => {
      sqliteDb.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
      });
    });
  }
};

const run = async (sql, params = []) => {
  if (isPg) {
    let converted = convertSql(sql);
    if (/^\s*insert\s+/i.test(converted) && !/returning/i.test(converted)) {
      converted += ' RETURNING id';
    }
    const res = await pgPool.query(converted, params);
    return {
      id: res.rows && res.rows[0] && res.rows[0].id ? res.rows[0].id : null,
      changes: res.rowCount
    };
  } else {
    return new Promise((resolve, reject) => {
      sqliteDb.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve({ id: this.lastID, changes: this.changes });
      });
    });
  }
};

module.exports = {
  db: sqliteDb,
  query,
  get,
  run
};
