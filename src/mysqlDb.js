const crypto = require('crypto');
const mysql = require('mysql2/promise');

class MySQLDB {
  constructor(options = {}) {
    this.initialBalance = options.initialBalance ?? 0;
    this.registerBonus = options.registerBonus ?? 100;
    this.connectionConfig = options.connectionConfig || {};
    this.databaseUrl = options.databaseUrl || null;
    this.pool = null;
    this.houseBalance = 0;
    this.userCache = new Map();
  }

  hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
    const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return `${salt}:${hash}`;
  }

  verifyPassword(password, stored) {
    const [salt, originalHash] = String(stored).split(':');
    if (!salt || !originalHash) return false;
    const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(originalHash, 'hex'));
  }

  sanitizeUser(user) {
    if (!user) return null;
    const balance = Number(Number(user.balance || 0).toFixed(2));
    const bonusBalance = Number(Number(user.bonus_balance ?? user.bonusBalance ?? 0).toFixed(2));
    return {
      id: user.id,
      username: user.username,
      balance,
      bonusBalance,
      totalBalance: Number((balance + bonusBalance).toFixed(2)),
      createdAt: Number(user.created_at ?? user.createdAt)
    };
  }

  async init() {
    if (this.databaseUrl) {
      const { ssl } = this.connectionConfig;
      this.pool = mysql.createPool({
        uri: this.databaseUrl,
        ...(ssl ? { ssl } : {}),
        connectTimeout: 20000,
        waitForConnections: true,
        connectionLimit: 10
      });
    } else {
      const { host, port, user, password, database, ssl } = this.connectionConfig;
      const poolOpts = {
        host,
        port,
        user,
        password,
        database,
        ...(ssl ? { ssl } : {}),
        connectTimeout: 20000,
        waitForConnections: true,
        connectionLimit: 10
      };

      this.pool = mysql.createPool(poolOpts);
      try {
        await this.pool.query('SELECT 1');
      } catch (err) {
        if (err && err.code === 'ER_BAD_DB_ERROR' && database) {
          await this.pool.end().catch(() => {});
          const bootstrap = await mysql.createConnection({
            host,
            port,
            user,
            password,
            ...(ssl ? { ssl } : {}),
            connectTimeout: 20000
          });
          await bootstrap.query(`CREATE DATABASE IF NOT EXISTS \`${database.replace(/`/g, '')}\``);
          await bootstrap.end();
          this.pool = mysql.createPool(poolOpts);
        } else {
          throw err;
        }
      }
    }

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS bingo_users (
        id VARCHAR(36) PRIMARY KEY,
        username VARCHAR(24) NOT NULL,
        username_lower VARCHAR(24) NOT NULL UNIQUE,
        password_hash VARCHAR(255) NOT NULL,
        balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        bonus_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        created_at BIGINT NOT NULL
      )
    `);

    // Ensure bonus_balance exists if upgrading an existing table
    await this.pool.query(
      'ALTER TABLE bingo_users ADD COLUMN IF NOT EXISTS bonus_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00'
    ).catch(() => {});

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS bingo_sessions (
        token VARCHAR(36) PRIMARY KEY,
        user_id VARCHAR(36) NOT NULL,
        created_at BIGINT NOT NULL,
        INDEX idx_user_id (user_id)
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS bingo_house (
        id INT PRIMARY KEY,
        balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00
      )
    `);

    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS bingo_transactions (
        id VARCHAR(36) PRIMARY KEY,
        type VARCHAR(32) NOT NULL,
        amount DECIMAL(12, 2) NOT NULL,
        user_id VARCHAR(36) NULL,
        note VARCHAR(255) NOT NULL,
        created_at BIGINT NOT NULL
      )
    `);

    await this.pool.query('INSERT IGNORE INTO bingo_house (id, balance) VALUES (1, 0.00)');
    const [houseRows] = await this.pool.query('SELECT balance FROM bingo_house WHERE id = 1');
    this.houseBalance = Number(houseRows[0]?.balance || 0);

    const [users] = await this.pool.query('SELECT id, username, balance, bonus_balance, created_at FROM bingo_users');
    this.userCache.clear();
    for (const row of users) {
      this.userCache.set(row.id, this.sanitizeUser(row));
    }
  }

  async close() {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }

  getUserById(userId) {
    return this.userCache.get(userId) || null;
  }

  async getUserByToken(token) {
    if (!token) return null;
    const [rows] = await this.pool.query(
      `SELECT u.id, u.username, u.balance, u.bonus_balance, u.created_at
       FROM bingo_sessions s
       JOIN bingo_users u ON u.id = s.user_id
       WHERE s.token = ?`,
      [token]
    );
    if (!rows.length) return null;
    const sanitized = this.sanitizeUser(rows[0]);
    this.userCache.set(sanitized.id, sanitized);
    return sanitized;
  }

  async register(username, password) {
    const cleanUsername = String(username || '').trim();
    if (cleanUsername.length < 2 || cleanUsername.length > 24) {
      return { ok: false, reason: 'Username must be between 2 and 24 characters.' };
    }
    if (!password || String(password).length < 4) {
      return { ok: false, reason: 'Password must be at least 4 characters.' };
    }

    const key = cleanUsername.toLowerCase();
    const [existing] = await this.pool.query(
      'SELECT id FROM bingo_users WHERE username_lower = ?',
      [key]
    );
    if (existing.length > 0) {
      return { ok: false, reason: 'Username is already registered.' };
    }

    const id = crypto.randomUUID();
    const token = crypto.randomUUID();
    const now = Date.now();
    const passwordHash = this.hashPassword(password);

    await this.pool.query(
      'INSERT INTO bingo_users (id, username, username_lower, password_hash, balance, bonus_balance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, cleanUsername, key, passwordHash, this.initialBalance, this.registerBonus, now]
    );
    await this.pool.query(
      'INSERT INTO bingo_sessions (token, user_id, created_at) VALUES (?, ?, ?)',
      [token, id, now]
    );
    if (this.registerBonus > 0) {
      await this.pool.query(
        'INSERT INTO bingo_transactions (id, type, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), 'REGISTER_BONUS', this.registerBonus, id, `Unwithdrawable registration bonus for ${cleanUsername}`, now]
      );
    }

    const user = {
      id,
      username: cleanUsername,
      balance: Number(Number(this.initialBalance).toFixed(2)),
      bonusBalance: Number(Number(this.registerBonus).toFixed(2)),
      totalBalance: Number((Number(this.initialBalance) + Number(this.registerBonus)).toFixed(2)),
      createdAt: now
    };
    this.userCache.set(id, user);

    return { ok: true, token, user };
  }

  async login(username, password) {
    const key = String(username || '').trim().toLowerCase();
    const [rows] = await this.pool.query(
      'SELECT id, username, password_hash, balance, bonus_balance, created_at FROM bingo_users WHERE username_lower = ?',
      [key]
    );
    if (!rows.length || !this.verifyPassword(password, rows[0].password_hash)) {
      return { ok: false, reason: 'Invalid username or password.' };
    }

    const token = crypto.randomUUID();
    await this.pool.query(
      'INSERT INTO bingo_sessions (token, user_id, created_at) VALUES (?, ?, ?)',
      [token, rows[0].id, Date.now()]
    );

    const user = this.sanitizeUser(rows[0]);
    this.userCache.set(user.id, user);
    return { ok: true, token, user };
  }

  async deposit(userId, amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0 || num > 10000) {
      return { ok: false, reason: 'Deposit amount must be between 1 and 10,000 ETB.' };
    }

    const [res] = await this.pool.query(
      'UPDATE bingo_users SET balance = balance + ? WHERE id = ?',
      [num, userId]
    );
    if (res.affectedRows === 0) {
      return { ok: false, reason: 'User not found.' };
    }

    const [rows] = await this.pool.query('SELECT id, username, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?', [userId]);
    const user = this.sanitizeUser(rows[0]);
    this.userCache.set(userId, user);

    await this.pool.query(
      'INSERT INTO bingo_transactions (id, type, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), 'DEPOSIT', num, userId, `${user.username} deposited ${num} ETB`, Date.now()]
    );

    return { ok: true, balance: user.balance, bonusBalance: user.bonusBalance, totalBalance: user.totalBalance };
  }

  async withdraw(userId, amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      return { ok: false, reason: 'Withdrawal amount must be greater than 0 ETB.' };
    }

    const [res] = await this.pool.query(
      'UPDATE bingo_users SET balance = balance - ? WHERE id = ? AND balance >= ?',
      [num, userId, num]
    );
    if (res.affectedRows === 0) {
      const [rows] = await this.pool.query('SELECT balance, bonus_balance FROM bingo_users WHERE id = ?', [userId]);
      if (!rows.length) return { ok: false, reason: 'User not found.' };
      const bal = Number(rows[0].balance);
      const bonus = Number(rows[0].bonus_balance);
      return {
        ok: false,
        reason: `Insufficient withdrawable balance (${bal.toFixed(2)} ETB). Bonus (${bonus.toFixed(2)} ETB) is unwithdrawable.`
      };
    }

    const [rows] = await this.pool.query('SELECT id, username, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?', [userId]);
    const user = this.sanitizeUser(rows[0]);
    this.userCache.set(userId, user);

    await this.pool.query(
      'INSERT INTO bingo_transactions (id, type, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), 'WITHDRAW', -num, userId, `${user.username} withdrew ${num} ETB`, Date.now()]
    );

    return { ok: true, balance: user.balance, bonusBalance: user.bonusBalance, totalBalance: user.totalBalance };
  }

  async chargeEntryFee(userId, amount, roundNumber) {
    const conn = await this.pool.getConnection();
    let bonusUsed = 0;
    let realUsed = 0;

    try {
      await conn.beginTransaction();
      const [rows] = await conn.query(
        'SELECT balance, bonus_balance FROM bingo_users WHERE id = ? FOR UPDATE',
        [userId]
      );
      if (!rows.length) {
        await conn.rollback();
        return { ok: false, reason: 'User not found.' };
      }

      const realBal = Number(rows[0].balance);
      const bonusBal = Number(rows[0].bonus_balance);
      const total = Number((realBal + bonusBal).toFixed(2));

      if (total < amount) {
        await conn.rollback();
        return {
          ok: false,
          reason: `Insufficient balance (${total.toFixed(2)} ETB). Need ${amount} ETB to join.`
        };
      }

      bonusUsed = Number(Math.min(bonusBal, amount).toFixed(2));
      realUsed = Number((amount - bonusUsed).toFixed(2));

      await conn.query(
        'UPDATE bingo_users SET bonus_balance = bonus_balance - ?, balance = balance - ? WHERE id = ?',
        [bonusUsed, realUsed, userId]
      );
      await conn.query(
        'INSERT INTO bingo_transactions (id, type, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), 'ENTRY_FEE', -amount, userId, `Round #${roundNumber} entry (${bonusUsed} bonus, ${realUsed} real)`, Date.now()]
      );

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    const [uRows] = await this.pool.query('SELECT id, username, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?', [userId]);
    const user = this.sanitizeUser(uRows[0]);
    this.userCache.set(userId, user);

    return {
      ok: true,
      balance: user.balance,
      bonusBalance: user.bonusBalance,
      totalBalance: user.totalBalance,
      bonusUsed,
      realUsed
    };
  }

  async refundEntryFee(userId, amount, roundNumber, split = null) {
    const bonusRefund = split ? Number(split.bonusUsed || 0) : 0;
    const realRefund = split ? Number(split.realUsed || 0) : Number(amount);

    const [res] = await this.pool.query(
      'UPDATE bingo_users SET bonus_balance = bonus_balance + ?, balance = balance + ? WHERE id = ?',
      [bonusRefund, realRefund, userId]
    );
    if (res.affectedRows === 0) return { ok: false, reason: 'User not found.' };

    const [rows] = await this.pool.query('SELECT id, username, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?', [userId]);
    const user = this.sanitizeUser(rows[0]);
    this.userCache.set(userId, user);

    await this.pool.query(
      'INSERT INTO bingo_transactions (id, type, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), 'REFUND', bonusRefund + realRefund, userId, `Round #${roundNumber} entry fee refunded`, Date.now()]
    );

    return { ok: true, balance: user.balance, bonusBalance: user.bonusBalance, totalBalance: user.totalBalance };
  }

  async payoutWinner(userId, winnerAmount, houseCut, roundNumber) {
    const winVal = Number(winnerAmount.toFixed(2));
    const houseVal = Number(houseCut.toFixed(2));
    const conn = await this.pool.getConnection();

    try {
      await conn.beginTransaction();
      await conn.query('UPDATE bingo_users SET balance = balance + ? WHERE id = ?', [winVal, userId]);
      await conn.query('UPDATE bingo_house SET balance = balance + ? WHERE id = 1', [houseVal]);

      const now = Date.now();
      await conn.query(
        'INSERT INTO bingo_transactions (id, type, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), 'WINNER_PAYOUT', winVal, userId, `Round #${roundNumber} prize (90% of pot)`, now]
      );
      await conn.query(
        'INSERT INTO bingo_transactions (id, type, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), 'HOUSE_FEE', houseVal, null, `Round #${roundNumber} house fee (10%)`, now]
      );

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    const [uRows] = await this.pool.query('SELECT id, username, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?', [userId]);
    if (uRows.length) {
      this.userCache.set(userId, this.sanitizeUser(uRows[0]));
    }
    const [hRows] = await this.pool.query('SELECT balance FROM bingo_house WHERE id = 1');
    this.houseBalance = Number(hRows[0]?.balance || this.houseBalance + houseVal);

    return {
      ok: true,
      winnerBalance: this.userCache.get(userId)?.balance ?? 0,
      houseBalance: this.houseBalance
    };
  }
}

module.exports = { MySQLDB };
