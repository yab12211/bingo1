const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { WebSocket } = require('ws');
const { generateCards, validateBingo, formatBall } = require('../src/bingo');
const { formatAmharicCall, numberToAmharic } = require('../public/amharic');
const { InMemoryDB } = require('../src/db');
const { createDatabaseFromEnv, MySQLDB } = require('../src/createDb');
const { GameManager, PHASES } = require('../src/gameManager');
const { verifyTelegramWebAppInitData } = require('../src/telegramBot');
const { createBingoServer } = require('../server');

test('generates 100 unique valid 5x5 Bingo cards', () => {
  const cards = generateCards(100);
  assert.equal(cards.length, 100);

  const signatures = new Set();
  const ranges = [
    [1, 15],
    [16, 30],
    [31, 45],
    [46, 60],
    [61, 75]
  ];

  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    assert.equal(card.id, i + 1);
    assert.equal(card.grid.length, 5);
    assert.equal(card.grid[2][2], 'FREE');

    const numsOnCard = new Set();
    for (let r = 0; r < 5; r++) {
      assert.equal(card.grid[r].length, 5);
      for (let c = 0; c < 5; c++) {
        if (r === 2 && c === 2) continue;
        const val = card.grid[r][c];
        assert.equal(typeof val, 'number');
        assert.ok(val >= ranges[c][0] && val <= ranges[c][1], `Col ${c} out of range: ${val}`);
        assert.ok(!numsOnCard.has(val), `Duplicate number ${val} on card ${card.id}`);
        numsOnCard.add(val);
      }
    }

    const sig = card.grid.flat().join(',');
    assert.ok(!signatures.has(sig), 'Duplicate card generated');
    signatures.add(sig);
  }
});

test('validateBingo verifies rows, columns, diagonals (with FREE), and rejects incomplete lines', () => {
  const [card] = generateCards(1);

  const partialRow = new Set([card.grid[0][0], card.grid[0][1], card.grid[0][2], card.grid[0][3]]);
  assert.equal(validateBingo(card, partialRow).valid, false);

  const fullRow = new Set(card.grid[0]);
  const rowRes = validateBingo(card, fullRow);
  assert.equal(rowRes.valid, true);
  assert.equal(rowRes.winningLine, 'Row 1');
  assert.equal(rowRes.winningCells.length, 5);

  const colN = new Set([card.grid[0][2], card.grid[1][2], card.grid[3][2], card.grid[4][2]]);
  const colRes = validateBingo(card, colN);
  assert.equal(colRes.valid, true);
  assert.equal(colRes.winningLine, 'Column N');

  const antiDiag = new Set([card.grid[0][4], card.grid[1][3], card.grid[3][1], card.grid[4][0]]);
  const diagRes = validateBingo(card, antiDiag);
  assert.equal(diagRes.valid, true);
  assert.equal(diagRes.winningLine, 'Diagonal (TR-BL)');
});

test('InMemoryDB handles registration bonus (unwithdrawable), login, deposits, and withdrawals', () => {
  const db = new InMemoryDB({ initialBalance: 0, registerBonus: 100 });
  const reg = db.register('Alice', 'secret123');
  assert.equal(reg.ok, true);
  assert.equal(reg.user.balance, 0);
  assert.equal(reg.user.bonusBalance, 100);
  assert.equal(reg.user.totalBalance, 100);

  // Cannot withdraw unwithdrawable bonus
  const badWithdraw = db.withdraw(reg.user.id, 10);
  assert.equal(badWithdraw.ok, false);

  // Duplicate username rejected
  assert.equal(db.register('alice', 'otherpass').ok, false);

  // Wrong password rejected
  assert.equal(db.login('Alice', 'wrong').ok, false);

  // Valid login succeeds
  const login = db.login('Alice', 'secret123');
  assert.equal(login.ok, true);

  // Deposit increases withdrawable balance
  const dep = db.deposit(reg.user.id, 50);
  assert.equal(dep.ok, true);
  assert.equal(dep.balance, 50);
  assert.equal(dep.bonusBalance, 100);

  // Can withdraw from real balance
  const okWithdraw = db.withdraw(reg.user.id, 20);
  assert.equal(okWithdraw.ok, true);
  assert.equal(okWithdraw.balance, 30);
});

test('GameManager requires min 2 players, charges 10 ETB, takes 10% house fee, and pays winner 90%', async () => {
  const db = new InMemoryDB({ initialBalance: 100, registerBonus: 0 });
  const u1 = db.register('Alice', 'pass1234').user;
  const u2 = db.register('Bob', 'pass1234').user;

  // Low balance user (< 10 ETB)
  const poorDbUser = db.register('PoorUser', 'pass1234').user;
  db.getUserById(poorDbUser.id).balance = 5;

  const gm = new GameManager({
    db,
    selectionDurationMs: 50,
    drawIntervalMs: 25,
    resetDelayMs: 60
  });

  try {
    assert.equal(gm.cards.length, 100);
    assert.equal(gm.minPlayers, 2);
    assert.equal(gm.entryFee, 10);
    assert.equal(gm.houseFeeRate, 0.10);

    const p1 = gm.registerPlayer({ userId: u1.id, name: u1.username });
    const p2 = gm.registerPlayer({ userId: u2.id, name: u2.username });
    const pPoor = gm.registerPlayer({ userId: poorDbUser.id, name: poorDbUser.username });

    // PoorUser cannot join with < 10 ETB
    const poorClaim = await gm.selectCard(pPoor.id, 3);
    assert.equal(poorClaim.ok, false);

    // 1st player selects card -> 10 ETB deducted, still WAITING because minPlayers = 2
    assert.equal((await gm.selectCard(p1.id, 10)).ok, true);
    assert.equal(db.getUserById(u1.id).balance, 90);
    assert.equal(gm.phase, PHASES.WAITING);

    // Switching card does NOT double-charge
    assert.equal((await gm.selectCard(p1.id, 11)).ok, true);
    assert.equal(db.getUserById(u1.id).balance, 90);

    // Bob cannot steal Alice's card #11
    assert.equal((await gm.selectCard(p2.id, 11)).ok, false);

    // 2nd player selects card -> 10 ETB deducted, starts SELECTING countdown
    assert.equal((await gm.selectCard(p2.id, 25)).ok, true);
    assert.equal(db.getUserById(u2.id).balance, 90);
    assert.equal(gm.phase, PHASES.SELECTING);

    // If Bob releases his card before round starts, he gets 10 ETB refunded and timer pauses back to WAITING
    assert.equal((await gm.releaseCard(p2.id)).ok, true);
    assert.equal(db.getUserById(u2.id).balance, 100);
    assert.equal(gm.phase, PHASES.WAITING);

    // Bob rejoins with card #25 -> SELECTING starts again
    assert.equal((await gm.selectCard(p2.id, 25)).ok, true);
    assert.equal(db.getUserById(u2.id).balance, 90);
    assert.equal(gm.phase, PHASES.SELECTING);

    // Wait for selection to finish -> PLAYING
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(gm.phase, PHASES.PLAYING);
    assert.equal(gm.roundPot.totalIncome, 20);
    assert.equal(gm.roundPot.houseCut, 2);
    assert.equal(gm.roundPot.winnerPrize, 18);

    // False Bingo rejected
    if (gm.drawnNumbers.length < 4) {
      assert.equal((await gm.claimBingo(p1.id)).ok, false);
      assert.equal(gm.phase, PHASES.PLAYING);
    }

    // Wait until Alice's card #11 has a valid Bingo
    await new Promise((resolve) => {
      const check = setInterval(() => {
        if (validateBingo(gm.cards[10], gm.drawnSet).valid) {
          clearInterval(check);
          resolve();
        }
      }, 15);
    });

    const winClaim = await gm.claimBingo(p1.id);
    assert.equal(winClaim.ok, true);
    assert.equal(gm.phase, PHASES.FINISHED);
    assert.equal(gm.winner.prize, 18);
    assert.equal(gm.winner.houseCut, 2);

    // Alice: 100 - 10 + 18 = 108 ETB; Bob: 90 ETB; House: 2 ETB
    assert.equal(db.getUserById(u1.id).balance, 108);
    assert.equal(db.getUserById(u2.id).balance, 90);
    assert.equal(db.houseBalance, 2);

    // Wait for automatic reset to Round #2
    await new Promise((r) => setTimeout(r, 85));
    assert.equal(gm.roundNumber, 2);
    assert.equal(gm.phase, PHASES.WAITING);
  } finally {
    gm.destroy();
  }
});

test('End-to-end HTTP auth + WebSocket multiplayer round with 10 ETB pot and 10% house fee', async () => {
  const srv = createBingoServer({
    port: 0,
    initialBalance: 0,
    registerBonus: 100,
    selectionDurationMs: 60,
    drawIntervalMs: 25,
    resetDelayMs: 500
  });

  const { port } = await srv.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Manual password signup/login endpoints are disabled
  const oldReg = await fetch(`${baseUrl}/api/register`, { method: 'POST' });
  const oldLogin = await fetch(`${baseUrl}/api/login`, { method: 'POST' });
  assert.equal(oldReg.status, 404);
  assert.equal(oldLogin.status, 404);

  const reg1 = await fetch(`${baseUrl}/api/register/telegram`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ telegramId: '10001', phoneNumber: '+251911000001', username: 'PlayerOne' })
  }).then((r) => r.json());

  const reg2 = await fetch(`${baseUrl}/api/register/telegram`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ telegramId: '10002', phoneNumber: '+251911000002', username: 'PlayerTwo' })
  }).then((r) => r.json());

  assert.equal(reg1.ok, true);
  assert.equal(reg2.ok, true);

  const ws1 = new WebSocket(`ws://127.0.0.1:${port}`);
  const ws2 = new WebSocket(`ws://127.0.0.1:${port}`);

  const state1 = { latest: null, actionResults: [] };
  const state2 = { latest: null, actionResults: [] };

  const wire = (ws, store) =>
    new Promise((resolve) => {
      ws.on('open', resolve);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'STATE') {
          store.latest = msg.state;
        } else if (msg.type === 'ACTION_RESULT') {
          store.actionResults.push(msg);
        }
      });
    });

  try {
    await Promise.all([wire(ws1, state1), wire(ws2, state2)]);

    ws1.send(JSON.stringify({ type: 'JOIN', token: reg1.token }));
    ws2.send(JSON.stringify({ type: 'JOIN', token: reg2.token }));

    await new Promise((r) => setTimeout(r, 30));

    ws1.send(JSON.stringify({ type: 'SELECT_CARD', cardId: 1 }));
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(state1.latest.phase, PHASES.WAITING); // Still 1 player

    ws2.send(JSON.stringify({ type: 'SELECT_CARD', cardId: 2 }));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(state1.latest.phase, PHASES.PLAYING);
    assert.equal(state2.latest.phase, PHASES.PLAYING);

    // Wait for Card #1 to achieve a valid Bingo
    await new Promise((resolve) => {
      const card1 = srv.game.cards[0];
      const poll = setInterval(() => {
        if (validateBingo(card1, srv.game.drawnSet).valid) {
          clearInterval(poll);
          resolve();
        }
      }, 15);
    });

    ws1.send(JSON.stringify({ type: 'CLAIM_BINGO' }));
    await new Promise((r) => setTimeout(r, 35));

    assert.equal(state1.latest.phase, PHASES.FINISHED);
    assert.equal(state2.latest.winner.playerName, 'PlayerOne');
    assert.equal(state2.latest.winner.prize, 18);
    assert.equal(state2.latest.winner.houseCut, 2);
    // PlayerOne spent 10 from 100 bonus -> 90 bonus, and won 18 real withdrawable ETB!
    assert.equal(state1.latest.me.bonusBalance, 90);
    assert.equal(state1.latest.me.balance, 18);
    assert.equal(state2.latest.me.bonusBalance, 90);
    assert.equal(state2.latest.me.balance, 0);

    // PlayerTwo cannot withdraw their 90 bonus
    const p2Withdraw = await fetch(`${baseUrl}/api/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg2.token}`
      },
      body: JSON.stringify({ amount: 10, accountNumber: '0911000000', accountName: 'Player Two' })
    });
    assert.equal(p2Withdraw.status, 400);

    // PlayerOne CAN withdraw their 18 ETB winnings (creates PENDING withdrawal)
    const p1Withdraw = await fetch(`${baseUrl}/api/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${reg1.token}`
      },
      body: JSON.stringify({ amount: 18, accountNumber: '0911223344', accountName: 'Player One' })
    }).then((r) => r.json());
    assert.equal(p1Withdraw.ok, true);
    assert.equal(p1Withdraw.balance, 0);
    assert.equal(p1Withdraw.bonusBalance, 90);
    assert.equal(p1Withdraw.transaction.status, 'PENDING');
    assert.equal(p1Withdraw.transaction.type, 'WITHDRAW');

    assert.ok(formatBall(state2.latest.drawnNumbers[0]).includes('-'));
  } finally {
    ws1.close();
    ws2.close();
    await srv.stop();
  }
});

test('AmharicBingo translates all balls 1-75 to Amharic and phonetic calls', () => {
  assert.equal(numberToAmharic(1), 'አንድ');
  assert.equal(numberToAmharic(10), 'አስር');
  assert.equal(numberToAmharic(16), 'አስራ ስድስት');
  assert.equal(numberToAmharic(45), 'አርባ አምስት');
  assert.equal(numberToAmharic(75), 'ሰባ አምስት');

  for (let n = 1; n <= 75; n++) {
    const call = formatAmharicCall(n);
    assert.ok(call.amharicText.length > 0);
    assert.ok(call.phoneticText.length > 0);
  }
});

test('createDatabaseFromEnv selects InMemoryDB by default and MySQLDB when configured', () => {
  const memDb = createDatabaseFromEnv({ driver: 'memory' });
  assert.ok(memDb instanceof InMemoryDB);

  const mysqlDb = createDatabaseFromEnv({
    driver: 'mysql',
    host: '127.0.0.1'
  });
  assert.ok(mysqlDb instanceof MySQLDB);
});

test('Insufficient funds cannot select a card and releaseCard never inflates balance', async () => {
  const db = new InMemoryDB({ initialBalance: 0, registerBonus: 5 });
  const u = db.register('LowFunds', 'pass1234').user;
  const gm = new GameManager({ db, entryFee: 10 });

  try {
    const p = gm.registerPlayer({ userId: u.id, name: u.username });
    const sel = await gm.selectCard(p.id, 1);
    assert.equal(sel.ok, false);
    assert.equal(p.cardId, null);
    assert.equal(gm.cardClaims.size, 0);

    const rel = await gm.releaseCard(p.id);
    assert.equal(rel.ok, false);
    assert.equal(db.getUserById(u.id).balance, 0);
    assert.equal(db.getUserById(u.id).bonusBalance, 5);
  } finally {
    gm.destroy();
  }
});

test('Telegram registration, screenshot deposit (nullable txId), pending withdrawal, and admin approval/rejection', async () => {
  const botToken = '123456:TEST_BOT_TOKEN';
  const adminSecret = 'super-secret-admin';
  const srv = createBingoServer({
    port: 0,
    initialBalance: 0,
    registerBonus: 100,
    telegramBotToken: botToken,
    adminSecret,
    startTelegramBot: false
  });

  const { port } = await srv.start();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Telegram contact registration
    const tgReg = await fetch(`${baseUrl}/api/register/telegram`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        telegramId: '987654321',
        phoneNumber: '+251911223344',
        username: 'Abebe'
      })
    }).then((r) => r.json());

    assert.equal(tgReg.ok, true);
    assert.equal(tgReg.user.phoneNumber, '+251911223344');
    assert.equal(tgReg.user.bonusBalance, 100);
    assert.equal(tgReg.user.balance, 0);

    // 2. Verify Telegram WebApp initData HMAC authentication
    const userJson = JSON.stringify({ id: 987654321, first_name: 'Abebe' });
    const params = new URLSearchParams({ auth_date: '1700000000', user: userJson });
    const dataCheckString = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
    const hash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    params.set('hash', hash);

    const verified = verifyTelegramWebAppInitData(params.toString(), botToken);
    assert.equal(verified.ok, true);

    const webAppAuth = await fetch(`${baseUrl}/api/auth/telegram-webapp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ initData: params.toString() })
    }).then((r) => r.json());
    assert.equal(webAppAuth.ok, true);
    assert.equal(webAppAuth.user.id, tgReg.user.id);

    // 3. Deposit with multipart/form-data screenshot and null transactionId
    const form = new FormData();
    form.append('amount', '250');
    form.append('screenshot', new Blob(['fake-png-bytes'], { type: 'image/png' }), 'receipt.png');

    const depRes = await fetch(`${baseUrl}/api/deposit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${webAppAuth.token}` },
      body: form
    }).then((r) => r.json());

    assert.equal(depRes.ok, true);
    assert.equal(depRes.balance, 250);
    assert.equal(depRes.transaction.type, 'DEPOSIT');
    assert.equal(depRes.transaction.transactionId, null);

    // 4. Withdraw 100 ETB -> PENDING, deducts balance immediately
    const w1 = await fetch(`${baseUrl}/api/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${webAppAuth.token}`
      },
      body: JSON.stringify({ amount: 100, accountNumber: '1000123456', accountName: 'Abebe Bikila' })
    }).then((r) => r.json());

    assert.equal(w1.ok, true);
    assert.equal(w1.balance, 150);
    assert.equal(w1.transaction.status, 'PENDING');
    assert.equal(w1.transaction.accountNumber, '1000123456');

    // 5. Admin lists pending withdrawals and approves
    const listRes = await fetch(`${baseUrl}/api/admin/withdrawals?status=PENDING`, {
      headers: { 'x-admin-secret': adminSecret }
    }).then((r) => r.json());
    assert.equal(listRes.ok, true);
    assert.equal(listRes.withdrawals.length, 1);
    assert.equal(listRes.withdrawals[0].id, w1.transaction.id);

    const approveRes = await fetch(`${baseUrl}/api/admin/withdrawals/${w1.transaction.id}/approve`, {
      method: 'POST',
      headers: { 'x-admin-secret': adminSecret }
    }).then((r) => r.json());
    assert.equal(approveRes.ok, true);
    assert.equal(approveRes.transaction.status, 'APPROVED');

    // 6. Second withdrawal rejected -> refunds 50 ETB back to balance
    const w2 = await fetch(`${baseUrl}/api/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${webAppAuth.token}`
      },
      body: JSON.stringify({ amount: 50, accountNumber: '1000123456', accountName: 'Abebe Bikila' })
    }).then((r) => r.json());
    assert.equal(w2.balance, 100);

    const rejectRes = await fetch(`${baseUrl}/api/admin/withdrawals/${w2.transaction.id}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-secret': adminSecret },
      body: JSON.stringify({ reason: 'Invalid account' })
    }).then((r) => r.json());
    assert.equal(rejectRes.ok, true);
    assert.equal(rejectRes.transaction.status, 'REJECTED');

    const meRes = await fetch(`${baseUrl}/api/me`, {
      headers: { Authorization: `Bearer ${webAppAuth.token}` }
    }).then((r) => r.json());
    assert.equal(meRes.user.balance, 150);
  } finally {
    await srv.stop();
  }
});
