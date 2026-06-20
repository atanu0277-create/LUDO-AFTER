# 🎲 Ludo Online — Real-Time Multiplayer

A complete, production-ready **real-time multiplayer Ludo game** with AAA-quality glassmorphism UI, an authoritative Node.js + Socket.io server, true-crypto dice, captures, extra turns, reconnection, spectator mode, chat, stats, and full mobile responsiveness.

The server is **authoritative**: dice are rolled with `crypto.randomInt`, every move is validated, captures and extra turns are computed server-side. The client only ever sends `roll-dice` and `move-token`.

---

## ✨ Features

- **Real-time multiplayer** — Socket.io rooms with unique 7-char codes
- **Authoritative fair dice** — `crypto.randomInt(1, 7)`, true uniform 1–6, no bias
- **Classic 15×15 Ludo board** — 52-cell track, 4 colored bases, home stretches, 8 safe cells (★), center finish
- **Capture system** — land on an opponent (off safe cells) to send them home + earn an extra turn
- **Extra turns** — on rolling a 6, capturing, or bringing a token home (max 3 in a row)
- **Turn timer** — 30s per turn, server-enforced, auto-skip on timeout
- **Reconnection** — slot reserved 60s, full state restored on reconnect, localStorage session
- **Spectator mode** — join a full/started room; winners keep spectating with a 🏆 badge
- **Chat** — lobby + in-game, anti-spam (1 msg / 2s), winner-highlighted messages
- **Stats** — games played, wins, win rate, captures, moves (localStorage)
- **Animations** — smooth token slides, dice shake/bounce, capture pop, confetti victory
- **Audio** — Web Audio API (dice/move/capture/win), sound + music toggles, graceful fallback
- **AAA UI** — glassmorphism, animated gradient background, pill buttons, glowing turn indicator
- **Mobile-first responsive** — tested at 320/375/414/768/1024/1366/1920px, portrait + landscape
- **PWA** — installable, manifest + service worker with offline caching

---

## 🚀 Installation

```bash
git clone <your-repo-url>
cd ludo-online
npm install
npm start
```

Then open **http://localhost:3000** in your browser.

> Requires Node.js 14+. The only runtime dependencies are `express`, `socket.io`, and `nanoid` (v3).

### Environment variables

| Variable | Default | Description            |
|----------|---------|------------------------|
| `PORT`   | `3000`  | HTTP port to listen on |

---

## 🎮 How to Play

1. **Create Room** — enter a nickname, pick player count (2/3/4), choose your color, create.
2. **Share the code** — copy the 7-character room code (📋 button).
3. **Friends Join** — they enter the code + nickname, pick an available color.
4. **Ready up** — every player clicks **Mark Ready**.
5. **Host starts** — the **Start Game** button activates once everyone is ready.
6. **Roll a 6** to release a token from base onto your start cell.
7. **Move** — tap a glowing token after rolling. Dimmed tokens can't move.
8. **Capture** opponents on non-safe (non-★) cells for an extra turn.
9. **Race all 4 tokens home** to the center. First to finish wins 🏆.

---

## 🗂️ Project Structure

```
ludo-online/
├── package.json
├── server.js              # Authoritative server: rooms, sockets, dice, rules, anti-cheat
├── Dockerfile
├── README.md
└── public/
    ├── index.html         # All screens (home, create, join, lobby, game, game-over)
    ├── style.css          # Glassmorphism + full responsive design
    ├── client.js          # Rendering, animation, input, audio, socket handling
    ├── board-data.js      # 52-cell track, bases, home stretches, safe cells, helpers
    ├── manifest.json      # PWA manifest
    └── service-worker.js  # Offline caching
```

---

## ☁️ Deployment

### Render.com (recommended free option)

1. Push this repo to GitHub.
2. On [render.com](https://render.com): **New → Web Service** → connect your repo.
3. Settings:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Environment:** `Node`
4. Add environment variable `PORT` (optional — Render injects it automatically).
5. Deploy. Your app will be live at `https://<your-service>.onrender.com`.

### Railway.app

1. On [railway.app](https://railway.app): **New Project → Deploy from GitHub repo**.
2. Railway auto-detects Node. It uses `npm start`.
3. Set `PORT` if needed (Railway provides one). Get your public URL from *Settings → Networking*.

### Docker

A `Dockerfile` is included. Build & run:

```bash
docker build -t ludo-online .
docker run -p 3000:3000 ludo-online
```

Then open **http://localhost:3000**.

### VPS (with PM2)

```bash
# on the server
git clone <your-repo-url>
cd ludo-online
npm install
npm install -g pm2
PORT=3000 pm2 start server.js --name ludo-online
pm2 save
pm2 startup        # follow the printed instruction to enable boot
```

Put a reverse proxy (nginx/caddy) in front to terminate TLS and forward to `localhost:3000`.

---

## 🛡️ Security & Fairness

- **Server-authoritative** — all game state lives on the server; clients only request actions.
- **Crypto dice** — `crypto.randomInt(1, 7)` for unbiased rolls.
- **Per-action validation** — turn ownership, dice state, token index, move legality, captures.
- **Anti-cheat** — double-roll prevention, double-move prevention, out-of-turn rejection.
- **Rate limiting** — 1 action / 500ms per socket, 1 chat message / 2s.
- **Input sanitization** — nickname length caps, message length caps, HTML-escaped chat.

---

## ⚙️ Tech Stack

- **Backend:** Node.js, Express.js, Socket.io, Nanoid (v3)
- **Frontend:** HTML5, CSS3, Vanilla JavaScript (no frameworks)
- **Graphics:** HTML5 Canvas (600×600 base, dynamically scaled)
- **Real-time:** Socket.io with automatic reconnection

---

## 📄 License

MIT © Ludo Online. Free to use, modify, and deploy.
