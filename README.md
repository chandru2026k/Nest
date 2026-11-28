# 🐝 ChatBees - Social Media Application

A modern, responsive full-stack social media application built with **Express.js**, **SQLite**, and vanilla **HTML, CSS, and JavaScript**.

## 🚀 Features Implemented

1. **User Profiles**:
   - Customizable profiles with avatar, bio, and full name.
   - Profile statistics: Buzzes count, Followers count, Following count.
   - User timeline showing all buzzes posted by that user.
   - Edit profile modal to update name, bio, and avatar.

2. **Posts & Comments**:
   - Create text posts with optional media / image links.
   - Interactive comment thread under each post.
   - Add and delete comments with instant counter updates.
   - Post deletion for authors.
   - Responsive feed filter: **"For You"** (all public posts) and **"Following"** (curated posts from people you follow).

3. **Like & Follow System**:
   - Instant like/unlike toggle with animated heart feedback.
   - Follow / unfollow creators from profile pages or suggestions list.
   - Dynamic recommendation widget ("Who to follow") and Discover Creators view.
   - Real-time search across buzz content, authors, and usernames.

4. **Authentication & Security**:
   - User registration and login with bcrypt password hashing.
   - JWT (JSON Web Token) authentication for protected endpoints.
   - Guest browsing allowed (public feed & profile view).

---

## 🛠️ Tech Stack

- **Frontend**: HTML5, Modern CSS3 (CSS Variables, Flexbox, Grid), Vanilla JavaScript (ES6+), FontAwesome Icons.
- **Backend**: Node.js & Express.js.
- **Database**: SQLite3 (`users`, `posts`, `comments`, `likes`, `followers` tables with foreign keys and cascading deletes).

---

## 🏃 Running the Application

### 1. Install Dependencies
```bash
npm install
```

### 2. Seed Initial Demo Data
```bash
node seed.js
```
*Pre-configured demo users (Password for all: `password123`):*
- `@sarah_bee`
- `@alex_tech`
- `@maya_design`

### 3. Start the Server
```bash
npm start
```
Open **[http://localhost:3000](http://localhost:3000)** in your web browser!
