const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const { WebSocketServer, WebSocket } = require('ws');
const { createDatabaseFromEnv } = require('./src/createDb');
const { GameManager } = require('./src/gameManager');

const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

function readNumberEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const num = Number(raw);
  return Number.isFinite(num) ? num : fallback;
}

function createBingoServer(options = {}) {
  const port = options.port ?? readNumberEnv('PORT', 3000);
  const db = options.db || createDatabaseFromEnv({
    initialBalance: options.initialBalance ?? readNumberEnv('INITIAL_BALANCE', 0),
    registerBonus: options.registerBonus ?? readNumberEnv('REGISTER_BONUS', 100)
  });

  const houseFeeRate =
    options.houseFeeRate ??
    (process.env.HOUSE_CUT_PERCENT !== undefined && process.env.HOUSE_CUT_PERCENT !== ''
      ? readNumberEnv('HOUSE_CUT_PERCENT', 10) / 100
      : readNumberEnv('HOUSE_FEE_RATE', 0.10));

  const selectionDurationMs =
    options.selectionDurationMs ??
    (process.env.WAITING_SECONDS !== undefined && process.env.WAITING_SECONDS !== ''
      ? readNumberEnv('WAITING_SECONDS', 60) * 1000
      : readNumberEnv('SELECTION_MS', 60_000));

  const drawIntervalMs =
    options.drawIntervalMs ??
    (process.env.CALL_OUT_SECONDS !== undefined && process.env.CALL_OUT_SECONDS !== ''
      ? readNumberEnv('CALL_OUT_SECONDS', 3) * 1000
      : readNumberEnv('DRAW_INTERVAL_MS', 3_000));

  const resetDelayMs =
    options.resetDelayMs ??
    (process.env.WINNER_SCREEN_SECONDS !== undefined && process.env.WINNER_SCREEN_SECONDS !== ''
      ? readNumberEnv('WINNER_SCREEN_SECONDS', 10) * 1000
      : readNumberEnv('RESET_DELAY_MS', 10_000));

  const game = new GameManager({
    db,
    cardCount: options.cardCount ?? readNumberEnv('CARD_COUNT', 100),
    minPlayers: options.minPlayers ?? readNumberEnv('MIN_PLAYERS', 2),
    entryFee: options.entryFee ?? readNumberEnv('ENTRY_FEE', 10),
    houseFeeRate,
    selectionDurationMs,
    drawIntervalMs,
    resetDelayMs
  });

  const app = express();
  app.use(express.json());
  app.use(express.static(path.join(__dirname, 'public')));

  function extractToken(req) {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      return auth.slice(7).trim();
    }
    return null;
  }

  app.post('/api/register', async (req, res) => {
    try {
      const { username, password } = req.body || {};
      const result = await db.register(username, password);
      if (!result.ok) {
        return res.status(400).json(result);
      }
      return res.status(201).json(result);
    } catch (err) {
      return res.status(500).json({ ok: false, reason: err.message });
    }
  });

  app.post('/api/login', async (req, res) => {
    try {
      const { username, password } = req.body || {};
      const result = await db.login(username, password);
      if (!result.ok) {
        return res.status(401).json(result);
      }
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ ok: false, reason: err.message });
    }
  });

  app.get('/api/me', async (req, res) => {
    const user = await db.getUserByToken(extractToken(req));
    if (!user) {
      return res.status(401).json({ ok: false, reason: 'Unauthorized' });
    }
    return res.json({ ok: true, user: db.sanitizeUser(user) });
  });

  app.post('/api/deposit', async (req, res) => {
    try {
      const user = await db.getUserByToken(extractToken(req));
      if (!user) {
        return res.status(401).json({ ok: false, reason: 'Unauthorized' });
      }
      const { amount } = req.body || {};
      const result = await db.deposit(user.id, amount);
      if (!result.ok) {
        return res.status(400).json(result);
      }
      broadcastState('BALANCE_UPDATED');
      const updated = db.getUserById(user.id);
      return res.json({
        ok: true,
        balance: result.balance,
        bonusBalance: result.bonusBalance,
        totalBalance: result.totalBalance,
        user: db.sanitizeUser(updated || user)
      });
    } catch (err) {
      return res.status(500).json({ ok: false, reason: err.message });
    }
  });

  app.post('/api/withdraw', async (req, res) => {
    try {
      const user = await db.getUserByToken(extractToken(req));
      if (!user) {
        return res.status(401).json({ ok: false, reason: 'Unauthorized' });
      }
      const { amount } = req.body || {};
      const result = await db.withdraw(user.id, amount);
      if (!result.ok) {
        return res.status(400).json(result);
      }
      broadcastState('BALANCE_UPDATED');
      const updated = db.getUserById(user.id);
      return res.json({
        ok: true,
        balance: result.balance,
        bonusBalance: result.bonusBalance,
        totalBalance: result.totalBalance,
        user: db.sanitizeUser(updated || user)
      });
    } catch (err) {
      return res.status(500).json({ ok: false, reason: err.message });
    }
  });

  app.get('/health', (_req, res) => {
    res.json({
      ok: true,
      dbDriver: db.pool ? 'mysql' : 'memory',
      roundNumber: game.roundNumber,
      phase: game.phase,
      players: game.players.size,
      claimedCards: game.cardClaims.size,
      minPlayers: game.minPlayers,
      entryFee: game.entryFee,
      houseBalance: db.houseBalance,
      registeredUsers: db.userCache ? db.userCache.size : db.usersById.size
    });
  });

  app.get('/api/state', (_req, res) => {
    res.json(game.getPublicStateForPlayer(null, { includeCards: true }));
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server });

  function sendJson(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function broadcastState(eventType, detail = null) {
    const includeCards = eventType === 'NEW_ROUND';
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        sendJson(client, {
          type: 'STATE',
          eventType,
          detail,
          state: game.getPublicStateForPlayer(client.playerId || null, { includeCards })
        });
      }
    }
  }

  game.on('stateChange', ({ eventType, detail }) => {
    broadcastState(eventType, detail);
  });

  wss.on('connection', (ws) => {
    ws.playerId = null;

    sendJson(ws, {
      type: 'STATE',
      eventType: 'INITIAL_SNAPSHOT',
      detail: null,
      state: game.getPublicStateForPlayer(null, { includeCards: true })
    });

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        sendJson(ws, { type: 'ERROR', message: 'Invalid JSON payload.' });
        return;
      }

      if (!msg || typeof msg.type !== 'string') {
        sendJson(ws, { type: 'ERROR', message: 'Missing message type.' });
        return;
      }

      switch (msg.type) {
        case 'JOIN': {
          const user = await db.getUserByToken(msg.token);
          if (!user) {
            sendJson(ws, { type: 'AUTH_REQUIRED', message: 'Please register or log in first.' });
            return;
          }
          ws.playerId = user.id;
          const player = game.registerPlayer({ userId: user.id, name: user.username });
          sendJson(ws, {
            type: 'STATE',
            eventType: 'JOINED',
            detail: { playerId: player.id },
            state: game.getPublicStateForPlayer(player.id, { includeCards: true })
          });
          break;
        }

        case 'SELECT_CARD': {
          if (!ws.playerId) {
            sendJson(ws, { type: 'ACTION_RESULT', action: 'SELECT_CARD', ok: false, reason: 'Please register or log in first.' });
            return;
          }
          const result = await game.selectCard(ws.playerId, msg.cardId);
          sendJson(ws, { type: 'ACTION_RESULT', action: 'SELECT_CARD', ...result });
          break;
        }

        case 'RELEASE_CARD': {
          if (!ws.playerId) return;
          const result = await game.releaseCard(ws.playerId);
          sendJson(ws, { type: 'ACTION_RESULT', action: 'RELEASE_CARD', ...result });
          break;
        }

        case 'TOGGLE_DAUB': {
          if (!ws.playerId) return;
          const result = game.toggleDaub(ws.playerId, msg.row, msg.col);
          if (result.ok) {
            sendJson(ws, { type: 'DAUB_SYNC', daubed: result.daubed });
          }
          break;
        }

        case 'CLAIM_BINGO': {
          if (!ws.playerId) {
            sendJson(ws, { type: 'ACTION_RESULT', action: 'CLAIM_BINGO', ok: false, reason: 'Please register or log in first.' });
            return;
          }
          const result = await game.claimBingo(ws.playerId);
          sendJson(ws, { type: 'ACTION_RESULT', action: 'CLAIM_BINGO', ...result });
          break;
        }

        default:
          sendJson(ws, { type: 'ERROR', message: `Unknown message type: ${msg.type}` });
      }
    });

    ws.on('close', async () => {
      if (!ws.playerId) return;
      let stillConnected = false;
      for (const client of wss.clients) {
        if (client !== ws && client.readyState === WebSocket.OPEN && client.playerId === ws.playerId) {
          stillConnected = true;
          break;
        }
      }
      if (!stillConnected) {
        await game.disconnectPlayer(ws.playerId);
      }
    });
  });

  async function start() {
    if (typeof db.init === 'function') {
      await db.init();
    }
    return new Promise((resolve) => {
      server.listen(port, () => {
        const address = server.address();
        resolve({ server, wss, game, db, port: address.port });
      });
    });
  }

  function stop() {
    return new Promise((resolve) => {
      game.destroy();
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close(() => {
        server.close(async () => {
          if (typeof db.close === 'function') {
            await db.close();
          }
          resolve();
        });
      });
    });
  }

  return { app, server, wss, game, db, start, stop };
}

if (require.main === module) {
  const instance = createBingoServer();
  instance.start().then(({ port, game }) => {
    console.log(`Online Multiplayer Bingo server running at http://localhost:${port}`);
    console.log(
      `Config: ${game.cardCount} cards | Min ${game.minPlayers} players | ${game.entryFee} ETB entry | ${Math.round(game.houseFeeRate * 100)}% house | ${game.selectionDurationMs / 1000}s wait | ${game.drawIntervalMs / 1000}s callout | ${game.resetDelayMs / 1000}s winner screen`
    );
  });
}

module.exports = { createBingoServer };
