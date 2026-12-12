const crypto = require('crypto');

class InMemoryDB {
  constructor(options = {}) {
    this.initialBalance = options.initialBalance ?? 0;
    this.registerBonus = options.registerBonus ?? 100;
    this.usersById = new Map();
    this.usersByUsername = new Map();
    this.usersByTelegramId = new Map();
    this.usersByPhone = new Map();
    this.sessions = new Map();
    this.houseBalance = 0;
    this.transactions = [];
  }

  async init() {
    return this;
  }

  async close() {
    return;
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

  recordTx(type, amount, userId = null, note = '', extra = {}) {
    const tx = {
      id: crypto.randomUUID(),
      time: Date.now(),
      type,
      status: extra.status || 'COMPLETED',
      amount: Number(amount.toFixed(2)),
      userId,
      transactionId: extra.transactionId ?? null,
      screenshotRef: extra.screenshotRef ?? null,
      accountNumber: extra.accountNumber ?? null,
      accountName: extra.accountName ?? null,
      note
    };
    this.transactions.unshift(tx);
    if (this.transactions.length > 500) {
      this.transactions.length = 500;
    }
    return tx;
  }

  sanitizeUser(user) {
    if (!user) return null;
    const balance = Number((user.balance || 0).toFixed(2));
    const bonusBalance = Number((user.bonusBalance || 0).toFixed(2));
    return {
      id: user.id,
      username: user.username,
      phoneNumber: user.phoneNumber || null,
      telegramId: user.telegramId || null,
      balance,
      bonusBalance,
      totalBalance: Number((balance + bonusBalance).toFixed(2)),
      createdAt: user.createdAt
    };
  }

  issueToken(userId) {
    const token = crypto.randomUUID();
    this.sessions.set(token, userId);
    return token;
  }

  register(username, password) {
    const cleanUsername = String(username || '').trim();
    if (cleanUsername.length < 2 || cleanUsername.length > 24) {
      return { ok: false, reason: 'Username must be between 2 and 24 characters.' };
    }
    if (!password || String(password).length < 4) {
      return { ok: false, reason: 'Password must be at least 4 characters.' };
    }

    const key = cleanUsername.toLowerCase();
    if (this.usersByUsername.has(key)) {
      return { ok: false, reason: 'Username is already registered.' };
    }

    const id = crypto.randomUUID();
    const user = {
      id,
      username: cleanUsername,
      phoneNumber: null,
      telegramId: null,
      passwordHash: this.hashPassword(password),
      balance: Number(this.initialBalance),
      bonusBalance: Number(this.registerBonus),
      createdAt: Date.now()
    };

    this.usersById.set(id, user);
    this.usersByUsername.set(key, id);
    if (this.registerBonus > 0) {
      this.recordTx(
        'REGISTER_BONUS',
        this.registerBonus,
        id,
        `Unwithdrawable registration bonus for ${cleanUsername}`
      );
    }

    const token = this.issueToken(id);
    return { ok: true, token, user: this.sanitizeUser(user) };
  }

  registerFromTelegram({ telegramId, phoneNumber, username }) {
    const tgId = String(telegramId || '').trim();
    const phone = String(phoneNumber || '').trim();
    if (!tgId) return { ok: false, reason: 'Telegram ID is required.' };
    if (!phone) return { ok: false, reason: 'Phone number from Telegram contact is required.' };

    const existingTgUserId = this.usersByTelegramId.get(tgId);
    if (existingTgUserId) {
      const existing = this.usersById.get(existingTgUserId);
      return {
        ok: true,
        alreadyRegistered: true,
        token: this.issueToken(existing.id),
        user: this.sanitizeUser(existing)
      };
    }

    if (this.usersByPhone.has(phone)) {
      return { ok: false, reason: 'This phone number is already registered.' };
    }

    let baseName = String(username || '').trim().replace(/[^a-zA-Z0-9_]/g, '').slice(0, 18);
    if (baseName.length < 2) {
      baseName = `tg_${tgId.slice(-6)}`;
    }
    let finalName = baseName;
    let suffix = 1;
    while (this.usersByUsername.has(finalName.toLowerCase())) {
      finalName = `${baseName.slice(0, 18)}_${suffix++}`;
    }

    const id = crypto.randomUUID();
    const user = {
      id,
      username: finalName,
      phoneNumber: phone,
      telegramId: tgId,
      passwordHash: this.hashPassword(crypto.randomBytes(16).toString('hex')),
      balance: Number(this.initialBalance),
      bonusBalance: Number(this.registerBonus),
      createdAt: Date.now()
    };

    this.usersById.set(id, user);
    this.usersByUsername.set(finalName.toLowerCase(), id);
    this.usersByTelegramId.set(tgId, id);
    this.usersByPhone.set(phone, id);

    if (this.registerBonus > 0) {
      this.recordTx(
        'REGISTER_BONUS',
        this.registerBonus,
        id,
        `Unwithdrawable registration bonus for ${finalName}`
      );
    }

    return {
      ok: true,
      alreadyRegistered: false,
      token: this.issueToken(id),
      user: this.sanitizeUser(user)
    };
  }

  login(username, password) {
    const key = String(username || '').trim().toLowerCase();
    const userId = this.usersByUsername.get(key);
    if (!userId) {
      return { ok: false, reason: 'Invalid username or password.' };
    }

    const user = this.usersById.get(userId);
    if (!this.verifyPassword(password, user.passwordHash)) {
      return { ok: false, reason: 'Invalid username or password.' };
    }

    return { ok: true, token: this.issueToken(user.id), user: this.sanitizeUser(user) };
  }

  getUserByToken(token) {
    if (!token) return null;
    const userId = this.sessions.get(token);
    if (!userId) return null;
    return this.usersById.get(userId) || null;
  }

  getUserById(userId) {
    return this.usersById.get(userId) || null;
  }

  getUserByTelegramId(telegramId) {
    const userId = this.usersByTelegramId.get(String(telegramId || '').trim());
    return userId ? this.usersById.get(userId) || null : null;
  }

  deposit(userId, amount, meta = {}) {
    const user = this.usersById.get(userId);
    const num = Number(amount);
    if (!user) return { ok: false, reason: 'User not found.' };
    if (!Number.isFinite(num) || num <= 0 || num > 100000) {
      return { ok: false, reason: 'Deposit amount must be between 1 and 100,000 ETB.' };
    }
    user.balance = Number((user.balance + num).toFixed(2));
    const tx = this.recordTx('DEPOSIT', num, userId, `${user.username} deposited ${num} ETB`, {
      status: 'APPROVED',
      transactionId: meta.transactionId ?? null,
      screenshotRef: meta.screenshotRef ?? null
    });
    return {
      ok: true,
      transaction: tx,
      balance: user.balance,
      bonusBalance: user.bonusBalance,
      totalBalance: Number((user.balance + user.bonusBalance).toFixed(2))
    };
  }

  withdraw(userId, amount, meta = {}) {
    const user = this.usersById.get(userId);
    const num = Number(amount);
    if (!user) return { ok: false, reason: 'User not found.' };
    if (!Number.isFinite(num) || num <= 0) {
      return { ok: false, reason: 'Withdrawal amount must be greater than 0 ETB.' };
    }
    if (user.balance < num) {
      return {
        ok: false,
        reason: `Insufficient withdrawable balance (${user.balance.toFixed(2)} ETB). Bonus (${user.bonusBalance.toFixed(2)} ETB) is unwithdrawable.`
      };
    }

    user.balance = Number((user.balance - num).toFixed(2));
    const tx = this.recordTx('WITHDRAW', -num, userId, `Withdrawal request (${meta.accountName || user.username})`, {
      status: 'PENDING',
      accountNumber: meta.accountNumber ? String(meta.accountNumber).trim() : null,
      accountName: meta.accountName ? String(meta.accountName).trim() : null
    });

    return {
      ok: true,
      transaction: tx,
      balance: user.balance,
      bonusBalance: user.bonusBalance,
      totalBalance: Number((user.balance + user.bonusBalance).toFixed(2))
    };
  }

  getUserTransactions(userId, limit = 15) {
    return this.transactions.filter((tx) => tx.userId === userId).slice(0, limit);
  }

  listWithdrawals(status = 'PENDING') {
    return this.transactions
      .filter((tx) => tx.type === 'WITHDRAW' && (!status || status === 'ALL' || tx.status === status))
      .map((tx) => {
        const u = this.usersById.get(tx.userId);
        return {
          ...tx,
          amountAbs: Number(Math.abs(tx.amount).toFixed(2)),
          username: u ? u.username : 'Unknown',
          phoneNumber: u ? u.phoneNumber : null,
          telegramId: u ? u.telegramId : null
        };
      });
  }

  approveWithdrawal(txId) {
    const tx = this.transactions.find((t) => t.id === txId && t.type === 'WITHDRAW');
    if (!tx) return { ok: false, reason: 'Withdrawal transaction not found.' };
    if (tx.status !== 'PENDING') {
      return { ok: false, reason: `Withdrawal is already ${tx.status}.` };
    }
    tx.status = 'APPROVED';
    const u = this.usersById.get(tx.userId);
    return {
      ok: true,
      transaction: {
        ...tx,
        amountAbs: Number(Math.abs(tx.amount).toFixed(2)),
        username: u ? u.username : 'Unknown',
        telegramId: u ? u.telegramId : null
      }
    };
  }

  rejectWithdrawal(txId, reason = 'Rejected by admin') {
    const tx = this.transactions.find((t) => t.id === txId && t.type === 'WITHDRAW');
    if (!tx) return { ok: false, reason: 'Withdrawal transaction not found.' };
    if (tx.status !== 'PENDING') {
      return { ok: false, reason: `Withdrawal is already ${tx.status}.` };
    }
    tx.status = 'REJECTED';
    const refundAmount = Number(Math.abs(tx.amount).toFixed(2));
    const u = this.usersById.get(tx.userId);
    if (u) {
      u.balance = Number((u.balance + refundAmount).toFixed(2));
      this.recordTx('REFUND', refundAmount, u.id, `Withdrawal rejected & refunded: ${reason}`);
    }
    return {
      ok: true,
      transaction: {
        ...tx,
        amountAbs: refundAmount,
        username: u ? u.username : 'Unknown',
        telegramId: u ? u.telegramId : null
      }
    };
  }

  chargeEntryFee(userId, amount, roundNumber) {
    const user = this.usersById.get(userId);
    if (!user) return { ok: false, reason: 'User not found.' };
    const total = Number((user.balance + user.bonusBalance).toFixed(2));
    if (total < amount) {
      return {
        ok: false,
        reason: `Insufficient balance (${total.toFixed(2)} ETB). Need ${amount} ETB to join.`
      };
    }

    const bonusUsed = Number(Math.min(user.bonusBalance, amount).toFixed(2));
    const realUsed = Number((amount - bonusUsed).toFixed(2));

    user.bonusBalance = Number((user.bonusBalance - bonusUsed).toFixed(2));
    user.balance = Number((user.balance - realUsed).toFixed(2));

    this.recordTx(
      'ENTRY_FEE',
      -amount,
      userId,
      `Round #${roundNumber} entry (${bonusUsed} bonus, ${realUsed} real)`
    );

    return {
      ok: true,
      balance: user.balance,
      bonusBalance: user.bonusBalance,
      totalBalance: Number((user.balance + user.bonusBalance).toFixed(2)),
      bonusUsed,
      realUsed
    };
  }

  refundEntryFee(userId, amount, roundNumber, split = null) {
    const user = this.usersById.get(userId);
    if (!user) return { ok: false, reason: 'User not found.' };

    const bonusRefund = split ? Number(split.bonusUsed || 0) : 0;
    const realRefund = split ? Number(split.realUsed || 0) : Number(amount);

    user.bonusBalance = Number((user.bonusBalance + bonusRefund).toFixed(2));
    user.balance = Number((user.balance + realRefund).toFixed(2));

    this.recordTx(
      'REFUND',
      bonusRefund + realRefund,
      userId,
      `Round #${roundNumber} entry fee refunded`
    );

    return {
      ok: true,
      balance: user.balance,
      bonusBalance: user.bonusBalance,
      totalBalance: Number((user.balance + user.bonusBalance).toFixed(2))
    };
  }

  payoutWinner(userId, winnerAmount, houseCut, roundNumber) {
    const user = this.usersById.get(userId);
    if (!user) return { ok: false, reason: 'Winner user not found.' };

    const winVal = Number(winnerAmount.toFixed(2));
    const houseVal = Number(houseCut.toFixed(2));

    user.balance = Number((user.balance + winVal).toFixed(2));
    this.houseBalance = Number((this.houseBalance + houseVal).toFixed(2));

    this.recordTx('WINNER_PAYOUT', winVal, userId, `Round #${roundNumber} prize (90% of pot)`);
    this.recordTx('HOUSE_FEE', houseVal, null, `Round #${roundNumber} house fee (10%)`);

    return {
      ok: true,
      winnerBalance: user.balance,
      houseBalance: this.houseBalance
    };
  }
}

module.exports = { InMemoryDB };
