const crypto = require('crypto');
const { validateDeposit } = require('./depositValidator');

function verifyTelegramWebAppInitData(initData, botToken) {
  if (!initData || !botToken) return { ok: false, reason: 'Missing initData or bot token.' };
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  if (!hash) return { ok: false, reason: 'Missing hash in initData.' };

  params.delete('hash');
  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const computedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  if (computedHash.length !== hash.length) {
    return { ok: false, reason: 'Invalid initData signature.' };
  }
  const valid = crypto.timingSafeEqual(Buffer.from(computedHash, 'hex'), Buffer.from(hash, 'hex'));
  if (!valid) {
    return { ok: false, reason: 'Invalid initData signature.' };
  }

  let tgUser = null;
  const userRaw = params.get('user');
  if (userRaw) {
    try {
      tgUser = JSON.parse(userRaw);
    } catch {
      return { ok: false, reason: 'Malformed Telegram user payload.' };
    }
  }
  if (!tgUser || !tgUser.id) {
    return { ok: false, reason: 'Missing Telegram user ID in initData.' };
  }

  return { ok: true, tgUser };
}

class TelegramBingoBot {
  constructor(options = {}) {
    this.token = options.token || process.env.TELEGRAM_BOT_TOKEN || '';
    this.webAppUrl = options.webAppUrl || process.env.WEBAPP_URL || '';
    this.supportContact = options.supportContact || process.env.SUPPORT_CONTACT || 'Contact @support for help.';
    this.depositInstructions =
      options.depositInstructions ||
      process.env.DEPOSIT_INSTRUCTIONS ||
      'Send funds to our official Telebirr / Bank account, then upload the receipt screenshot.';
    this.db = options.db;
    this.onBalanceUpdated = options.onBalanceUpdated || (() => {});
    this.running = false;
    this.offset = 0;
    this.chatStates = new Map();
  }

  async api(method, body = {}) {
    if (!this.token) return null;
    const res = await fetch(`https://api.telegram.org/bot${this.token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const json = await res.json();
    if (!json.ok) {
      throw new Error(`Telegram API ${method} failed: ${json.description || 'Unknown error'}`);
    }
    return json.result;
  }

  async sendMessage(chatId, text, replyMarkup = undefined) {
    const payload = { chat_id: chatId, text, parse_mode: 'HTML' };
    if (replyMarkup) payload.reply_markup = replyMarkup;
    return this.api('sendMessage', payload);
  }

  async notifyUser(telegramId, text) {
    if (!this.token || !telegramId) return;
    try {
      await this.sendMessage(telegramId, text);
    } catch {
      // Ignore notification delivery errors
    }
  }

  
  async showMainMenu(chatId, telegramId, text) {
    const user = await this.db.getUserByTelegramId(telegramId);
    const rows = [];

    if (!user) {
      rows.push([{ text: '📝 Register' }]);
    } else {
      // Normal keyboard button. The handler below sends the Web App button.
      rows.push([{ text: '🎮 Play' }]);
    }

    rows.push([{ text: '💰 Deposit' }, { text: '💸 Withdraw' }]);
    rows.push([{ text: '📜 Transaction History' }, { text: '👛 Balance' }]);
    rows.push([{ text: '🆘 Support' }]);

    await this.sendMessage(chatId, text, {
      keyboard: rows,
      resize_keyboard: true,
      is_persistent: true
    });
  }


  async start() {
    if (!this.token) return;
    this.running = true;
    this.pollLoop();
  }

  stop() {
    this.running = false;
  }

  async pollLoop() {
    while (this.running) {
      try {
        const updates = await this.api('getUpdates', {
          offset: this.offset,
          timeout: 25,
          allowed_updates: ['message']
        });
        for (const upd of updates || []) {
          this.offset = upd.update_id + 1;
          if (upd.message) {
            await this.handleMessage(upd.message).catch((err) => {
              console.error('Telegram message error:', err.message);
            });
          }
        }
      } catch {
        if (this.running) {
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    }
  }

  async handleMessage(msg) {
    const chatId = msg.chat.id;
    const tgId = String(msg.from.id);
    const text = (msg.text || '').trim();

    if (text === '/start' || text === '❌ Cancel') {
      this.chatStates.delete(chatId);
      const user = await this.db.getUserByTelegramId(tgId);
      const welcome = user
        ? `Welcome back, <b>${user.username}</b>!\nCash: <b>${user.balance.toFixed(2)} ETB</b> | Bonus: <b>${user.bonusBalance.toFixed(2)} ETB</b>\nTap <b>🎮 Play</b> to launch Bingo!`
        : `Welcome to <b>Royal Bingo 75</b>!\nTap <b>📝 Register</b> to share your phone number and get your unwithdrawable welcome bonus.`;
      await this.showMainMenu(chatId, tgId, welcome);
      return;
    }

    // Registration must come from Telegram contact sharing, not manual text input
    if (msg.contact) {
      if (String(msg.contact.user_id || '') !== tgId) {
        await this.sendMessage(chatId, 'Please share your own phone number using the button.');
        return;
      }
      const res = await this.db.registerFromTelegram({
        telegramId: tgId,
        phoneNumber: msg.contact.phone_number,
        username: msg.from.username || msg.from.first_name
      });
      this.chatStates.delete(chatId);
      if (!res.ok) {
        await this.showMainMenu(chatId, tgId, `❌ Registration failed: ${res.reason}`);
        return;
      }
      const u = res.user;
      const note = res.alreadyRegistered
        ? `You are already registered as <b>${u.username}</b>!`
        : `✅ Registration complete!\nUsername: <b>${u.username}</b>\nPhone: <b>${u.phoneNumber}</b>\nUnwithdrawable Bonus: <b>${u.bonusBalance.toFixed(2)} ETB</b>`;
      await this.showMainMenu(chatId, tgId, `${note}\n\nTap <b>🎮 Play</b> to enter the arena!`);
      return;
    }

    if (text === '📝 Register') {
      this.chatStates.set(chatId, { flow: 'REGISTER', step: 'CONTACT', data: {} });
      await this.sendMessage(
        chatId,
        'Tap the button below to share your Telegram phone number to register:',
        {
          keyboard: [[{ text: '📱 Share Phone Number', request_contact: true }], [{ text: '❌ Cancel' }]],
          resize_keyboard: true,
          one_time_keyboard: true
        }
      );
      return;
    }

    
    
if (text === '🎮 Play') {
  const user = await this.db.getUserByTelegramId(tgId);

  if (!user) {
    await this.showMainMenu(
      chatId,
      tgId,
      'Please tap 📝 Register first before playing.'
    );
    return;
  }

  if (!this.webAppUrl || !this.webAppUrl.startsWith('https://')) {
    console.error('Invalid WEBAPP_URL:', this.webAppUrl);

    await this.sendMessage(
      chatId,
      'The game is temporarily unavailable. Please contact support.'
    );
    return;
  }

  console.log('Launching Telegram Mini App:', this.webAppUrl);

  await this.sendMessage(
    chatId,
    'Welcome back to Royal Bingo 75! 🎮\n\nTap below to enter the arena:',
    {
      inline_keyboard: [
        [
          {
            text: '🎮 Play Bingo',
            web_app: {
              url: this.webAppUrl
            }
          }
        ]
      ]
    }
  );

  return;
}


    if (text === '👛 Balance') {
      const user = await this.db.getUserByTelegramId(tgId);
      if (!user) {
        await this.showMainMenu(chatId, tgId, 'Please tap <b>📝 Register</b> first.');
        return;
      }
      await this.showMainMenu(
        chatId,
        tgId,
        `👛 <b>Your Wallet</b>\nWithdrawable Cash: <b>${user.balance.toFixed(2)} ETB</b>\nUnwithdrawable Bonus: <b>${user.bonusBalance.toFixed(2)} ETB</b>`
      );
      return;
    }

    if (text === '🆘 Support') {
      await this.showMainMenu(chatId, tgId, `🆘 <b>Support</b>\n${this.supportContact}`);
      return;
    }

    if (text === '📜 Transaction History') {
      const user = await this.db.getUserByTelegramId(tgId);
      if (!user) {
        await this.showMainMenu(chatId, tgId, 'Please tap <b>📝 Register</b> first.');
        return;
      }
      const txs = await this.db.getUserTransactions(user.id, 10);
      if (!txs.length) {
        await this.showMainMenu(chatId, tgId, '📜 No transactions yet.');
        return;
      }
      const lines = txs.map((t) => {
        const sign = t.amount >= 0 ? '+' : '';
        return `• <b>${t.type}</b> (${t.status}): ${sign}${Number(t.amount).toFixed(2)} ETB`;
      });
      await this.showMainMenu(chatId, tgId, `📜 <b>Recent Transactions</b>\n${lines.join('\n')}`);
      return;
    }

    if (text === '💰 Deposit') {
      const user = await this.db.getUserByTelegramId(tgId);
      if (!user) {
        await this.showMainMenu(chatId, tgId, 'Please tap <b>📝 Register</b> first.');
        return;
      }
      this.chatStates.set(chatId, { flow: 'DEPOSIT', step: 'AMOUNT', data: { userId: user.id } });
      await this.sendMessage(
        chatId,
        `💰 <b>Deposit Funds</b>\n${this.depositInstructions}\n\nEnter the deposit amount in ETB (e.g. 50):`,
        { keyboard: [[{ text: '❌ Cancel' }]], resize_keyboard: true }
      );
      return;
    }

    if (text === '💸 Withdraw') {
      const user = await this.db.getUserByTelegramId(tgId);
      if (!user) {
        await this.showMainMenu(chatId, tgId, 'Please tap <b>📝 Register</b> first.');
        return;
      }
      if (user.balance <= 0) {
        await this.showMainMenu(
          chatId,
          tgId,
          `❌ Your withdrawable cash balance is <b>0.00 ETB</b>.\n(Bonus balance of ${user.bonusBalance.toFixed(2)} ETB is unwithdrawable.)`
        );
        return;
      }
      this.chatStates.set(chatId, { flow: 'WITHDRAW', step: 'AMOUNT', data: { userId: user.id } });
      await this.sendMessage(
        chatId,
        `💸 <b>Withdraw Funds</b>\nWithdrawable balance: <b>${user.balance.toFixed(2)} ETB</b>\n\nEnter the amount to withdraw:`,
        { keyboard: [[{ text: '❌ Cancel' }]], resize_keyboard: true }
      );
      return;
    }

    const state = this.chatStates.get(chatId);
    if (!state) {
      await this.showMainMenu(chatId, tgId, 'Please choose an option from the menu below.');
      return;
    }

    if (state.flow === 'DEPOSIT') {
      if (state.step === 'AMOUNT') {
        const amt = Number(text);
        if (!Number.isFinite(amt) || amt <= 0 || amt > 100000) {
          await this.sendMessage(chatId, 'Please enter a valid positive amount (1 - 100,000 ETB):');
          return;
        }
        state.data.amount = amt;
        state.step = 'SCREENSHOT';
        await this.sendMessage(chatId, 'Now please send the <b>receipt screenshot</b> (as a photo):');
        return;
      }

      if (state.step === 'SCREENSHOT') {
        const photo = Array.isArray(msg.photo) && msg.photo.length > 0 ? msg.photo[msg.photo.length - 1] : null;
        if (!photo && !msg.document) {
          await this.sendMessage(chatId, 'Please send a receipt <b>photo/screenshot</b>:');
          return;
        }
        state.data.screenshotRef = photo ? `tg_photo:${photo.file_id}` : `tg_doc:${msg.document.file_id}`;
        state.step = 'TX_ID';
        await this.sendMessage(
          chatId,
          'Enter the <b>Transaction ID</b> from your receipt, or tap <b>Skip</b>:',
          { keyboard: [[{ text: 'Skip' }], [{ text: '❌ Cancel' }]], resize_keyboard: true }
        );
        return;
      }

      if (state.step === 'TX_ID') {
        const txId = text.toLowerCase() === 'skip' || !text ? null : text;
        const { userId, amount, screenshotRef } = state.data;
        const check = await validateDeposit({
          screenshot: screenshotRef,
          transactionId: txId,
          amount,
          userId
        });
        this.chatStates.delete(chatId);
        if (!check || !check.valid) {
          await this.showMainMenu(chatId, tgId, `❌ Deposit validation failed: ${check?.reason || 'Invalid receipt'}`);
          return;
        }
        const dep = await this.db.deposit(userId, amount, { transactionId: txId, screenshotRef });
        if (!dep.ok) {
          await this.showMainMenu(chatId, tgId, `❌ Deposit failed: ${dep.reason}`);
          return;
        }
        this.onBalanceUpdated();
        await this.showMainMenu(
          chatId,
          tgId,
          `✅ <b>Deposit Approved!</b>\nAdded: <b>${amount.toFixed(2)} ETB</b>\nNew Cash Balance: <b>${dep.balance.toFixed(2)} ETB</b>`
        );
        return;
      }
    }

    if (state.flow === 'WITHDRAW') {
      if (state.step === 'AMOUNT') {
        const amt = Number(text);
        if (!Number.isFinite(amt) || amt <= 0) {
          await this.sendMessage(chatId, 'Please enter a valid withdrawal amount greater than 0:');
          return;
        }
        state.data.amount = amt;
        state.step = 'ACCOUNT_NUMBER';
        await this.sendMessage(chatId, 'Enter your <b>Account Number</b> (or Telebirr phone):');
        return;
      }

      if (state.step === 'ACCOUNT_NUMBER') {
        if (text.length < 3) {
          await this.sendMessage(chatId, 'Please enter a valid account number:');
          return;
        }
        state.data.accountNumber = text;
        state.step = 'ACCOUNT_NAME';
        await this.sendMessage(chatId, 'Enter the <b>Account Holder Name</b>:');
        return;
      }

      if (state.step === 'ACCOUNT_NAME') {
        if (text.length < 2) {
          await this.sendMessage(chatId, 'Please enter the account holder name:');
          return;
        }
        const { userId, amount, accountNumber } = state.data;
        this.chatStates.delete(chatId);

        const res = await this.db.withdraw(userId, amount, {
          accountNumber,
          accountName: text
        });
        if (!res.ok) {
          await this.showMainMenu(chatId, tgId, `❌ Withdrawal failed: ${res.reason}`);
          return;
        }
        this.onBalanceUpdated();
        await this.showMainMenu(
          chatId,
          tgId,
          `⏳ <b>Withdrawal Pending</b>\nAmount: <b>${amount.toFixed(2)} ETB</b>\nAccount: <b>${accountNumber}</b> (${text})\nStatus: <b>PENDING</b>\nAdmin will review and send your funds shortly.`
        );
      }
    }
  }
}

module.exports = { TelegramBingoBot, verifyTelegramWebAppInitData };
