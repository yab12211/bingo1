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
      phoneNumber: user.phone_number ?? user.phoneNumber ?? null,
      telegramId: user.telegram_id ?? user.telegramId ?? null,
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
        phone_number VARCHAR(32) NULL,
        telegram_id VARCHAR(64) NULL,
        password_hash VARCHAR(255) NOT NULL,
        balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        bonus_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
        created_at BIGINT NOT NULL
      )
    `);

    const userAlters = [
      'ALTER TABLE bingo_users ADD COLUMN IF NOT EXISTS bonus_balance DECIMAL(12, 2) NOT NULL DEFAULT 0.00',
      'ALTER TABLE bingo_users ADD COLUMN IF NOT EXISTS phone_number VARCHAR(32) NULL',
      'ALTER TABLE bingo_users ADD COLUMN IF NOT EXISTS telegram_id VARCHAR(64) NULL'
    ];
    for (const sql of userAlters) {
      await this.pool.query(sql).catch(() => {});
    }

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
        status VARCHAR(24) NOT NULL DEFAULT 'COMPLETED',
        amount DECIMAL(12, 2) NOT NULL,
        user_id VARCHAR(36) NULL,
        transaction_id VARCHAR(128) NULL,
        screenshot_ref VARCHAR(512) NULL,
        account_number VARCHAR(128) NULL,
        account_name VARCHAR(128) NULL,
        note VARCHAR(255) NOT NULL,
        created_at BIGINT NOT NULL
      )
    `);

    const txAlters = [
      "ALTER TABLE bingo_transactions ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'COMPLETED'",
      'ALTER TABLE bingo_transactions ADD COLUMN IF NOT EXISTS transaction_id VARCHAR(128) NULL',
      'ALTER TABLE bingo_transactions ADD COLUMN IF NOT EXISTS screenshot_ref VARCHAR(512) NULL',
      'ALTER TABLE bingo_transactions ADD COLUMN IF NOT EXISTS account_number VARCHAR(128) NULL',
      'ALTER TABLE bingo_transactions ADD COLUMN IF NOT EXISTS account_name VARCHAR(128) NULL'
    ];
    for (const sql of txAlters) {
      await this.pool.query(sql).catch(() => {});
    }

    await this.pool.query('INSERT IGNORE INTO bingo_house (id, balance) VALUES (1, 0.00)');
    const [houseRows] = await this.pool.query('SELECT balance FROM bingo_house WHERE id = 1');
    this.houseBalance = Number(houseRows[0]?.balance || 0);

    const [users] = await this.pool.query(
      'SELECT id, username, phone_number, telegram_id, balance, bonus_balance, created_at FROM bingo_users'
    );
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

  async issueToken(userId) {
    const token = crypto.randomUUID();
    await this.pool.query(
      'INSERT INTO bingo_sessions (token, user_id, created_at) VALUES (?, ?, ?)',
      [token, userId, Date.now()]
    );
    return token;
  }

  async getUserByToken(token) {
    if (!token) return null;
    const [rows] = await this.pool.query(
      `SELECT u.id, u.username, u.phone_number, u.telegram_id, u.balance, u.bonus_balance, u.created_at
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

  async getUserByTelegramId(telegramId) {
    const tgId = String(telegramId || '').trim();
    if (!tgId) return null;
    const [rows] = await this.pool.query(
      'SELECT id, username, phone_number, telegram_id, balance, bonus_balance, created_at FROM bingo_users WHERE telegram_id = ?',
      [tgId]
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
    const now = Date.now();
    const passwordHash = this.hashPassword(password);

    await this.pool.query(
      'INSERT INTO bingo_users (id, username, username_lower, password_hash, balance, bonus_balance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, cleanUsername, key, passwordHash, this.initialBalance, this.registerBonus, now]
    );
    const token = await this.issueToken(id);

    if (this.registerBonus > 0) {
      await this.pool.query(
        'INSERT INTO bingo_transactions (id, type, status, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), 'REGISTER_BONUS', 'COMPLETED', this.registerBonus, id, `Unwithdrawable registration bonus for ${cleanUsername}`, now]
      );
    }

    const user = this.sanitizeUser({
      id,
      username: cleanUsername,
      balance: this.initialBalance,
      bonus_balance: this.registerBonus,
      created_at: now
    });
    this.userCache.set(id, user);

    return { ok: true, token, user };
  }

  async registerFromTelegram({ telegramId, phoneNumber, username }) {
    const tgId = String(telegramId || '').trim();
    const phone = String(phoneNumber || '').trim();
    if (!tgId) return { ok: false, reason: 'Telegram ID is required.' };
    if (!phone) return { ok: false, reason: 'Phone number from Telegram contact is required.' };

    const existingTg = await this.getUserByTelegramId(tgId);
    if (existingTg) {
      const token = await this.issueToken(existingTg.id);
      return { ok: true, alreadyRegistered: true, token, user: existingTg };
    }

    const [existingPhone] = await this.pool.query(
      'SELECT id FROM bingo_users WHERE phone_number = ?',
      [phone]
    );
    if (existingPhone.length > 0) {
      return { ok: false, reason: 'This phone number is already registered.' };
    }

    let baseName = String(username || '').trim().replace(/[^a-zA-Z0-9_]/g, '').slice(0, 18);
    if (baseName.length < 2) {
      baseName = `tg_${tgId.slice(-6)}`;
    }
    let finalName = baseName;
    let suffix = 1;
    while (true) {
      const [rows] = await this.pool.query('SELECT id FROM bingo_users WHERE username_lower = ?', [
        finalName.toLowerCase()
      ]);
      if (rows.length === 0) break;
      finalName = `${baseName.slice(0, 18)}_${suffix++}`;
    }

    const id = crypto.randomUUID();
    const now = Date.now();
    const passwordHash = this.hashPassword(crypto.randomBytes(16).toString('hex'));

    await this.pool.query(
      'INSERT INTO bingo_users (id, username, username_lower, phone_number, telegram_id, password_hash, balance, bonus_balance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, finalName, finalName.toLowerCase(), phone, tgId, passwordHash, this.initialBalance, this.registerBonus, now]
    );
    const token = await this.issueToken(id);

    if (this.registerBonus > 0) {
      await this.pool.query(
        'INSERT INTO bingo_transactions (id, type, status, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), 'REGISTER_BONUS', 'COMPLETED', this.registerBonus, id, `Unwithdrawable registration bonus for ${finalName}`, now]
      );
    }

    const user = this.sanitizeUser({
      id,
      username: finalName,
      phone_number: phone,
      telegram_id: tgId,
      balance: this.initialBalance,
      bonus_balance: this.registerBonus,
      created_at: now
    });
    this.userCache.set(id, user);

    return { ok: true, alreadyRegistered: false, token, user };
  }

  async login(username, password) {
    const key = String(username || '').trim().toLowerCase();
    const [rows] = await this.pool.query(
      'SELECT id, username, phone_number, telegram_id, password_hash, balance, bonus_balance, created_at FROM bingo_users WHERE username_lower = ?',
      [key]
    );
    if (!rows.length || !this.verifyPassword(password, rows[0].password_hash)) {
      return { ok: false, reason: 'Invalid username or password.' };
    }

    const token = await this.issueToken(rows[0].id);
    const user = this.sanitizeUser(rows[0]);
    this.userCache.set(user.id, user);
    return { ok: true, token, user };
  }

  async deposit(userId, amount, meta = {}) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0 || num > 100000) {
      return { ok: false, reason: 'Deposit amount must be between 1 and 100,000 ETB.' };
    }

    const [res] = await this.pool.query(
      'UPDATE bingo_users SET balance = balance + ? WHERE id = ?',
      [num, userId]
    );
    if (res.affectedRows === 0) {
      return { ok: false, reason: 'User not found.' };
    }

    const [rows] = await this.pool.query(
      'SELECT id, username, phone_number, telegram_id, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?',
      [userId]
    );
    const user = this.sanitizeUser(rows[0]);
    this.userCache.set(userId, user);

    const txId = crypto.randomUUID();
    const now = Date.now();
    await this.pool.query(
      'INSERT INTO bingo_transactions (id, type, status, amount, user_id, transaction_id, screenshot_ref, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        txId,
        'DEPOSIT',
        'APPROVED',
        num,
        userId,
        meta.transactionId ?? null,
        meta.screenshotRef ?? null,
        `${user.username} deposited ${num} ETB`,
        now
      ]
    );

    return {
      ok: true,
      transaction: { id: txId, type: 'DEPOSIT', status: 'APPROVED', amount: num, transactionId: meta.transactionId ?? null, time: now },
      balance: user.balance,
      bonusBalance: user.bonusBalance,
      totalBalance: user.totalBalance
    };
  }

  async withdraw(userId, amount, meta = {}) {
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

    const [rows] = await this.pool.query(
      'SELECT id, username, phone_number, telegram_id, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?',
      [userId]
    );
    const user = this.sanitizeUser(rows[0]);
    this.userCache.set(userId, user);

    const txId = crypto.randomUUID();
    const now = Date.now();
    const accNum = meta.accountNumber ? String(meta.accountNumber).trim() : null;
    const accName = meta.accountName ? String(meta.accountName).trim() : null;

    await this.pool.query(
      'INSERT INTO bingo_transactions (id, type, status, amount, user_id, account_number, account_name, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [txId, 'WITHDRAW', 'PENDING', -num, userId, accNum, accName, `Withdrawal request (${accName || user.username})`, now]
    );

    return {
      ok: true,
      transaction: {
        id: txId,
        type: 'WITHDRAW',
        status: 'PENDING',
        amount: -num,
        accountNumber: accNum,
        accountName: accName,
        time: now
      },
      balance: user.balance,
      bonusBalance: user.bonusBalance,
      totalBalance: user.totalBalance
    };
  }

  async getUserTransactions(userId, limit = 15) {
    const [rows] = await this.pool.query(
      `SELECT id, type, status, amount, transaction_id AS transactionId, account_number AS accountNumber,
              account_name AS accountName, note, created_at AS time
       FROM bingo_transactions
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      [userId, Number(limit)]
    );
    return rows.map((r) => ({ ...r, amount: Number(r.amount), time: Number(r.time) }));
  }

  async listWithdrawals(status = 'PENDING') {
    const hasFilter = status && status !== 'ALL';
    const [rows] = await this.pool.query(
      `SELECT t.id, t.type, t.status, t.amount, t.user_id AS userId, t.account_number AS accountNumber,
              t.account_name AS accountName, t.note, t.created_at AS time,
              u.username, u.phone_number AS phoneNumber, u.telegram_id AS telegramId
       FROM bingo_transactions t
       LEFT JOIN bingo_users u ON u.id = t.user_id
       WHERE t.type = 'WITHDRAW' ${hasFilter ? 'AND t.status = ?' : ''}
       ORDER BY t.created_at DESC
       LIMIT 100`,
      hasFilter ? [status] : []
    );
    return rows.map((r) => ({
      ...r,
      amount: Number(r.amount),
      amountAbs: Number(Math.abs(Number(r.amount)).toFixed(2)),
      time: Number(r.time)
    }));
  }

  async approveWithdrawal(txId) {
    const [res] = await this.pool.query(
      "UPDATE bingo_transactions SET status = 'APPROVED' WHERE id = ? AND type = 'WITHDRAW' AND status = 'PENDING'",
      [txId]
    );
    if (res.affectedRows === 0) {
      return { ok: false, reason: 'Pending withdrawal transaction not found.' };
    }
    const [rows] = await this.pool.query(
      `SELECT t.id, t.type, t.status, t.amount, t.user_id AS userId, t.account_number AS accountNumber,
              t.account_name AS accountName, u.username, u.telegram_id AS telegramId
       FROM bingo_transactions t
       LEFT JOIN bingo_users u ON u.id = t.user_id
       WHERE t.id = ?`,
      [txId]
    );
    const tx = rows[0];
    return {
      ok: true,
      transaction: { ...tx, amountAbs: Number(Math.abs(Number(tx.amount)).toFixed(2)) }
    };
  }

  async rejectWithdrawal(txId, reason = 'Rejected by admin') {
    const conn = await this.pool.getConnection();
    let tx;
    let refundAmount = 0;

    try {
      await conn.beginTransaction();
      const [rows] = await conn.query(
        "SELECT id, user_id, amount, status, account_number, account_name FROM bingo_transactions WHERE id = ? AND type = 'WITHDRAW' FOR UPDATE",
        [txId]
      );
      if (!rows.length) {
        await conn.rollback();
        return { ok: false, reason: 'Withdrawal transaction not found.' };
      }
      tx = rows[0];
      if (tx.status !== 'PENDING') {
        await conn.rollback();
        return { ok: false, reason: `Withdrawal is already ${tx.status}.` };
      }

      refundAmount = Number(Math.abs(Number(tx.amount)).toFixed(2));
      await conn.query("UPDATE bingo_transactions SET status = 'REJECTED' WHERE id = ?", [txId]);
      if (tx.user_id) {
        await conn.query('UPDATE bingo_users SET balance = balance + ? WHERE id = ?', [refundAmount, tx.user_id]);
        await conn.query(
          'INSERT INTO bingo_transactions (id, type, status, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [crypto.randomUUID(), 'REFUND', 'COMPLETED', refundAmount, tx.user_id, `Withdrawal rejected & refunded: ${reason}`, Date.now()]
        );
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    if (tx.user_id) {
      const [uRows] = await this.pool.query(
        'SELECT id, username, phone_number, telegram_id, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?',
        [tx.user_id]
      );
      if (uRows.length) this.userCache.set(tx.user_id, this.sanitizeUser(uRows[0]));
    }

    const u = tx.user_id ? this.userCache.get(tx.user_id) : null;
    return {
      ok: true,
      transaction: {
        id: tx.id,
        status: 'REJECTED',
        amountAbs: refundAmount,
        userId: tx.user_id,
        username: u ? u.username : 'Unknown',
        telegramId: u ? u.telegramId : null
      }
    };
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
        'INSERT INTO bingo_transactions (id, type, status, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), 'ENTRY_FEE', 'COMPLETED', -amount, userId, `Round #${roundNumber} entry (${bonusUsed} bonus, ${realUsed} real)`, Date.now()]
      );

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    const [uRows] = await this.pool.query(
      'SELECT id, username, phone_number, telegram_id, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?',
      [userId]
    );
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

    const [rows] = await this.pool.query(
      'SELECT id, username, phone_number, telegram_id, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?',
      [userId]
    );
    const user = this.sanitizeUser(rows[0]);
    this.userCache.set(userId, user);

    await this.pool.query(
      'INSERT INTO bingo_transactions (id, type, status, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [crypto.randomUUID(), 'REFUND', 'COMPLETED', bonusRefund + realRefund, userId, `Round #${roundNumber} entry fee refunded`, Date.now()]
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
        'INSERT INTO bingo_transactions (id, type, status, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), 'WINNER_PAYOUT', 'COMPLETED', winVal, userId, `Round #${roundNumber} prize (90% of pot)`, now]
      );
      await conn.query(
        'INSERT INTO bingo_transactions (id, type, status, amount, user_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [crypto.randomUUID(), 'HOUSE_FEE', 'COMPLETED', houseVal, null, `Round #${roundNumber} house fee (10%)`, now]
      );

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    const [uRows] = await this.pool.query(
      'SELECT id, username, phone_number, telegram_id, balance, bonus_balance, created_at FROM bingo_users WHERE id = ?',
      [userId]
    );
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
