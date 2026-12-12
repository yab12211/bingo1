const crypto = require('crypto');
const EventEmitter = require('events');
const { generateCards, formatBall, shuffle, validateBingo } = require('./bingo');
const { InMemoryDB } = require('./db');

const PHASES = {
  WAITING: 'WAITING',
  SELECTING: 'SELECTING',
  PLAYING: 'PLAYING',
  FINISHED: 'FINISHED'
};

class GameManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.db = options.db || new InMemoryDB();
    this.cardCount = options.cardCount || 100;
    this.minPlayers = options.minPlayers ?? 2;
    this.entryFee = options.entryFee ?? 10; // 10 ETB per round
    this.houseFeeRate = options.houseFeeRate ?? 0.10; // 10% house cut
    this.selectionDurationMs = options.selectionDurationMs ?? 60_000; // 1 minute
    this.drawIntervalMs = options.drawIntervalMs ?? 3_000; // 3 seconds
    this.resetDelayMs = options.resetDelayMs ?? 10_000; // 10 seconds post-winner

    this.roundNumber = 0;
    this.phase = PHASES.WAITING;
    this.cards = [];
    this.cardClaims = new Map(); // cardId -> playerId
    this.pendingClaims = new Set(); // cardId currently awaiting DB charge
    this.pendingPlayers = new Set(); // playerId currently awaiting select/release
    this.entrySplits = new Map(); // playerId -> { bonusUsed, realUsed }
    this.players = new Map(); // playerId -> { id, name, cardId, connected, daubed: Set<string> }

    this.ballDeck = [];
    this.drawnNumbers = [];
    this.drawnSet = new Set();

    this.roundPot = null;
    this.selectionEndsAt = null;
    this.nextDrawAt = null;
    this.resetAt = null;
    this.winner = null;
    this.finishReason = null;
    this.activityLog = [];

    this.selectionTimeout = null;
    this.drawInterval = null;
    this.resetTimeout = null;

    this.startNewRound();
  }

  clearTimers() {
    if (this.selectionTimeout) {
      clearTimeout(this.selectionTimeout);
      this.selectionTimeout = null;
    }
    if (this.drawInterval) {
      clearInterval(this.drawInterval);
      this.drawInterval = null;
    }
    if (this.resetTimeout) {
      clearTimeout(this.resetTimeout);
      this.resetTimeout = null;
    }
  }

  destroy() {
    this.clearTimers();
  }

  addLog(message, kind = 'info') {
    const entry = {
      id: crypto.randomUUID(),
      time: Date.now(),
      kind,
      message
    };
    this.activityLog.unshift(entry);
    if (this.activityLog.length > 50) {
      this.activityLog.length = 50;
    }
    return entry;
  }

  computePot(playerCount) {
    const totalIncome = Number((playerCount * this.entryFee).toFixed(2));
    const houseCut = Number((totalIncome * this.houseFeeRate).toFixed(2));
    const winnerPrize = Number((totalIncome - houseCut).toFixed(2));
    return {
      entryFee: this.entryFee,
      houseFeeRate: this.houseFeeRate,
      playerCount,
      totalIncome,
      houseCut,
      winnerPrize
    };
  }

  startNewRound() {
    this.clearTimers();
    this.roundNumber += 1;
    this.phase = PHASES.WAITING;
    this.cards = generateCards(this.cardCount);
    this.cardClaims.clear();
    this.pendingClaims.clear();
    this.pendingPlayers.clear();
    this.entrySplits.clear();
    this.ballDeck = [];
    this.drawnNumbers = [];
    this.drawnSet.clear();
    this.roundPot = null;
    this.selectionEndsAt = null;
    this.nextDrawAt = null;
    this.resetAt = null;
    this.winner = null;
    this.finishReason = null;

    for (const [playerId, player] of this.players.entries()) {
      if (!player.connected) {
        this.players.delete(playerId);
      } else {
        player.cardId = null;
        player.daubed = new Set(['2,2']);
      }
    }

    this.addLog(
      `Round #${this.roundNumber} opened! 100 cards ready. Entry: ${this.entryFee} ETB (min ${this.minPlayers} players).`,
      'system'
    );
    this.emitUpdate('NEW_ROUND');
  }

  registerPlayer({ userId, name }) {
    const dbUser = userId ? this.db.getUserById(userId) : null;
    const id = dbUser ? dbUser.id : userId || crypto.randomUUID();
    const cleanName = dbUser
      ? dbUser.username
      : String(name || '').trim().slice(0, 24) || `Player-${Math.floor(100 + Math.random() * 900)}`;

    if (this.players.has(id)) {
      const existing = this.players.get(id);
      existing.name = cleanName;
      existing.connected = true;
      this.addLog(`${existing.name} connected.`, 'join');
      this.emitUpdate('PLAYER_JOINED');
      return existing;
    }

    const player = {
      id,
      name: cleanName,
      cardId: null,
      connected: true,
      daubed: new Set(['2,2'])
    };
    this.players.set(id, player);
    this.addLog(`${player.name} joined the lobby.`, 'join');
    this.emitUpdate('PLAYER_JOINED');
    return player;
  }

  async disconnectPlayer(playerId) {
    const player = this.players.get(playerId);
    if (!player) return;

    player.connected = false;

    if (this.phase === PHASES.WAITING || this.phase === PHASES.SELECTING) {
      if (player.cardId !== null) {
        const oldCardId = player.cardId;
        this.cardClaims.delete(oldCardId);
        player.cardId = null;
        const split = this.entrySplits.get(playerId) || null;
        this.entrySplits.delete(playerId);
        await this.db.refundEntryFee(playerId, this.entryFee, this.roundNumber, split);
        this.addLog(`${player.name} left, released Card #${oldCardId} (${this.entryFee} ETB refunded).`, 'leave');
      } else {
        this.addLog(`${player.name} left.`, 'leave');
      }
      this.players.delete(playerId);

      if (this.phase === PHASES.SELECTING && this.cardClaims.size < this.minPlayers) {
        this.clearTimers();
        this.phase = PHASES.WAITING;
        this.selectionEndsAt = null;
        this.addLog(
          `Fewer than ${this.minPlayers} players with cards. Waiting for at least ${this.minPlayers} players.`,
          'system'
        );
      }
    } else {
      this.addLog(`${player.name} disconnected (seat preserved for current round).`, 'leave');
    }

    this.emitUpdate('PLAYER_LEFT');
  }

  async selectCard(playerId, cardId) {
    if (this.phase !== PHASES.WAITING && this.phase !== PHASES.SELECTING) {
      return { ok: false, reason: 'Card selection is closed while a round is active.' };
    }

    const player = this.players.get(playerId);
    if (!player) {
      return { ok: false, reason: 'Player not registered. Please sign in first.' };
    }

    const numericId = Number(cardId);
    if (!Number.isInteger(numericId) || numericId < 1 || numericId > this.cards.length) {
      return { ok: false, reason: 'Invalid card ID.' };
    }

    const currentOwner = this.cardClaims.get(numericId);
    if ((currentOwner && currentOwner !== playerId) || this.pendingClaims.has(numericId)) {
      return { ok: false, reason: `Card #${numericId} is already claimed by another player.` };
    }

    if (this.pendingPlayers.has(playerId)) {
      return { ok: false, reason: 'Please wait for your previous card action to finish.' };
    }

    if (player.cardId === numericId) {
      return { ok: true, cardId: numericId };
    }

    // Charge 10 ETB entry fee only when claiming their first card for this round
    if (player.cardId === null) {
      this.pendingClaims.add(numericId);
      this.pendingPlayers.add(playerId);
      let charge;
      try {
        charge = await this.db.chargeEntryFee(playerId, this.entryFee, this.roundNumber);
      } finally {
        this.pendingClaims.delete(numericId);
        this.pendingPlayers.delete(playerId);
      }

      if (!charge.ok) {
        return { ok: false, reason: charge.reason };
      }

      if (this.phase !== PHASES.WAITING && this.phase !== PHASES.SELECTING) {
        await this.db.refundEntryFee(playerId, this.entryFee, this.roundNumber, {
          bonusUsed: charge.bonusUsed,
          realUsed: charge.realUsed
        });
        return { ok: false, reason: 'Card selection closed while processing entry fee.' };
      }

      this.entrySplits.set(playerId, {
        bonusUsed: charge.bonusUsed ?? 0,
        realUsed: charge.realUsed ?? this.entryFee
      });
    } else {
      // Switching cards in the same round: release previous card without double charging
      this.cardClaims.delete(player.cardId);
    }

    player.cardId = numericId;
    player.daubed = new Set(['2,2']);
    this.cardClaims.set(numericId, playerId);
    this.addLog(`${player.name} selected Card #${numericId} (${this.entryFee} ETB entry).`, 'claim');

    // Start the 1-minute selection period only once at least 2 players have joined with cards
    if (this.phase === PHASES.WAITING && this.cardClaims.size >= this.minPlayers) {
      this.beginSelectionPeriod();
    } else {
      this.emitUpdate('CARD_CLAIMED');
    }

    return { ok: true, cardId: numericId };
  }

  async releaseCard(playerId) {
    if (this.phase !== PHASES.WAITING && this.phase !== PHASES.SELECTING) {
      return { ok: false, reason: 'Cannot release card after round has started.' };
    }

    if (this.pendingPlayers.has(playerId)) {
      return { ok: false, reason: 'Please wait for your previous card action to finish.' };
    }

    const player = this.players.get(playerId);
    if (!player || player.cardId === null) {
      return { ok: false, reason: 'No card selected.' };
    }

    const oldCardId = player.cardId;
    this.cardClaims.delete(oldCardId);
    player.cardId = null;
    const split = this.entrySplits.get(playerId) || null;
    this.entrySplits.delete(playerId);
    await this.db.refundEntryFee(playerId, this.entryFee, this.roundNumber, split);
    this.addLog(`${player.name} released Card #${oldCardId} (${this.entryFee} ETB refunded).`, 'claim');

    if (this.phase === PHASES.SELECTING && this.cardClaims.size < this.minPlayers) {
      this.clearTimers();
      this.phase = PHASES.WAITING;
      this.selectionEndsAt = null;
      this.addLog(
        `Fewer than ${this.minPlayers} players with cards. Selection timer paused.`,
        'system'
      );
    }

    this.emitUpdate('CARD_RELEASED');
    return { ok: true };
  }

  beginSelectionPeriod() {
    this.clearTimers();
    this.phase = PHASES.SELECTING;
    this.selectionEndsAt = Date.now() + this.selectionDurationMs;

    const roundSnapshot = this.roundNumber;
    this.addLog(
      `${this.cardClaims.size} players ready! 1-minute selection started — Round #${roundSnapshot} begins in ${Math.round(this.selectionDurationMs / 1000)}s.`,
      'system'
    );

    this.selectionTimeout = setTimeout(() => {
      if (this.roundNumber !== roundSnapshot || this.phase !== PHASES.SELECTING) return;
      this.startRoundPlay();
    }, this.selectionDurationMs);

    this.emitUpdate('SELECTION_STARTED');
  }

  startRoundPlay() {
    if (this.cardClaims.size < this.minPlayers) {
      this.clearTimers();
      this.phase = PHASES.WAITING;
      this.selectionEndsAt = null;
      this.addLog(`Round requires at least ${this.minPlayers} players. Waiting for more players.`, 'system');
      this.emitUpdate('WAITING');
      return;
    }

    this.clearTimers();
    this.phase = PHASES.PLAYING;
    this.selectionEndsAt = null;
    this.roundPot = this.computePot(this.cardClaims.size);

    const allNumbers = Array.from({ length: 75 }, (_, i) => i + 1);
    this.ballDeck = shuffle(allNumbers);
    this.drawnNumbers = [];
    this.drawnSet.clear();
    this.nextDrawAt = Date.now() + this.drawIntervalMs;

    const roundSnapshot = this.roundNumber;
    this.addLog(
      `Round #${roundSnapshot} started! ${this.roundPot.playerCount} players • Pot: ${this.roundPot.totalIncome} ETB (Winner: ${this.roundPot.winnerPrize} ETB, House 10%: ${this.roundPot.houseCut} ETB).`,
      'system'
    );

    this.drawInterval = setInterval(() => {
      if (this.roundNumber !== roundSnapshot || this.phase !== PHASES.PLAYING) {
        this.clearTimers();
        return;
      }
      this.drawNextBall();
    }, this.drawIntervalMs);

    this.emitUpdate('ROUND_STARTED');
  }

  drawNextBall() {
    if (this.phase !== PHASES.PLAYING) return null;

    if (this.ballDeck.length === 0) {
      this.finishWithoutWinner('All 75 numbers have been drawn with no valid Bingo.');
      return null;
    }

    const number = this.ballDeck.shift();
    this.drawnNumbers.push(number);
    this.drawnSet.add(number);
    this.nextDrawAt = this.ballDeck.length > 0 ? Date.now() + this.drawIntervalMs : null;

    const label = formatBall(number);
    this.addLog(`Ball #${this.drawnNumbers.length} drawn: ${label}`, 'ball');
    this.emitUpdate('BALL_DRAWN', { number, label });

    if (this.ballDeck.length === 0) {
      const roundSnapshot = this.roundNumber;
      this.clearTimers();
      this.nextDrawAt = null;
      this.resetTimeout = setTimeout(() => {
        if (this.roundNumber === roundSnapshot && this.phase === PHASES.PLAYING) {
          this.finishWithoutWinner('All 75 numbers drawn without a Bingo claim.');
        }
      }, this.drawIntervalMs);
    }

    return { number, label };
  }

  toggleDaub(playerId, row, col) {
    const player = this.players.get(playerId);
    if (!player || player.cardId === null) return { ok: false };
    const r = Number(row);
    const c = Number(col);
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r > 4 || c < 0 || c > 4) {
      return { ok: false };
    }
    if (r === 2 && c === 2) {
      player.daubed.add('2,2');
      return { ok: true, daubed: Array.from(player.daubed) };
    }
    const key = `${r},${c}`;
    if (player.daubed.has(key)) {
      player.daubed.delete(key);
    } else {
      player.daubed.add(key);
    }
    return { ok: true, daubed: Array.from(player.daubed) };
  }

  async claimBingo(playerId) {
    if (this.phase !== PHASES.PLAYING || this.winner) {
      return { ok: false, reason: 'Bingo can only be claimed during an active round.' };
    }

    const player = this.players.get(playerId);
    if (!player) {
      return { ok: false, reason: 'Player not found.' };
    }

    if (player.cardId === null) {
      return { ok: false, reason: 'Spectators cannot claim Bingo without a card.' };
    }

    const card = this.cards[player.cardId - 1];
    const validation = validateBingo(card, this.drawnSet);

    if (!validation.valid) {
      this.addLog(
        `${player.name} (Card #${card.id}) called BINGO — validation failed! Round continues.`,
        'invalid'
      );
      this.emitUpdate('BINGO_REJECTED', { playerId: player.id, playerName: player.name, cardId: card.id });
      return {
        ok: false,
        reason: 'Validation failed: your card does not yet have a complete row, column, or diagonal of drawn numbers.'
      };
    }

    // Valid Bingo! Stop drawing immediately, settle pot (90% winner, 10% house), announce winner
    this.clearTimers();
    this.phase = PHASES.FINISHED;
    this.nextDrawAt = null;
    this.resetAt = Date.now() + this.resetDelayMs;
    this.finishReason = 'BINGO_VALIDATED';

    const pot = this.roundPot || this.computePot(this.cardClaims.size);
    this.winner = {
      playerId: player.id,
      playerName: player.name,
      cardId: card.id,
      winningLine: validation.winningLine,
      winningCells: validation.winningCells,
      card,
      drawnCount: this.drawnNumbers.length,
      totalIncome: pot.totalIncome,
      houseCut: pot.houseCut,
      prize: pot.winnerPrize
    };

    await this.db.payoutWinner(player.id, pot.winnerPrize, pot.houseCut, this.roundNumber);

    this.addLog(
      `BINGO VALIDATED! ${player.name} wins ${pot.winnerPrize} ETB (Card #${card.id}, ${validation.winningLine})! House took ${pot.houseCut} ETB (10%).`,
      'winner'
    );

    const roundSnapshot = this.roundNumber;
    this.resetTimeout = setTimeout(() => {
      if (this.roundNumber === roundSnapshot && this.phase === PHASES.FINISHED) {
        this.startNewRound();
      }
    }, this.resetDelayMs);

    this.emitUpdate('WINNER_ANNOUNCED');
    return { ok: true, winner: this.winner };
  }

  async finishWithoutWinner(reason) {
    this.clearTimers();
    this.phase = PHASES.FINISHED;
    this.nextDrawAt = null;
    this.resetAt = Date.now() + this.resetDelayMs;
    this.winner = null;
    this.finishReason = reason;

    for (const ownerId of this.cardClaims.values()) {
      const split = this.entrySplits.get(ownerId) || null;
      this.entrySplits.delete(ownerId);
      await this.db.refundEntryFee(ownerId, this.entryFee, this.roundNumber, split);
    }

    this.addLog(`${reason} Entry fees refunded.`, 'system');

    const roundSnapshot = this.roundNumber;
    this.resetTimeout = setTimeout(() => {
      if (this.roundNumber === roundSnapshot && this.phase === PHASES.FINISHED) {
        this.startNewRound();
      }
    }, this.resetDelayMs);

    this.emitUpdate('ROUND_ENDED_NO_WINNER');
  }

  getPublicStateForPlayer(playerId = null, { includeCards = true } = {}) {
    const player = playerId ? this.players.get(playerId) : null;
    const dbUser = playerId ? this.db.getUserById(playerId) : null;

    const claims = {};
    for (const [cardId, ownerId] of this.cardClaims.entries()) {
      const owner = this.players.get(ownerId);
      claims[cardId] = {
        playerId: ownerId,
        playerName: owner ? owner.name : 'Unknown'
      };
    }

    const playersList = Array.from(this.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      cardId: p.cardId,
      connected: p.connected
    }));

    const latestNumber =
      this.drawnNumbers.length > 0 ? this.drawnNumbers[this.drawnNumbers.length - 1] : null;

    const pot = this.roundPot || this.computePot(this.cardClaims.size);

    const state = {
      serverTime: Date.now(),
      roundNumber: this.roundNumber,
      phase: this.phase,
      config: {
        cardCount: this.cardCount,
        minPlayers: this.minPlayers,
        entryFee: this.entryFee,
        houseFeeRate: this.houseFeeRate,
        registerBonus: this.db.registerBonus ?? 0,
        selectionDurationMs: this.selectionDurationMs,
        drawIntervalMs: this.drawIntervalMs,
        resetDelayMs: this.resetDelayMs
      },
      pot,
      houseBalance: this.db.houseBalance,
      timers: {
        selectionEndsAt: this.selectionEndsAt,
        nextDrawAt: this.nextDrawAt,
        resetAt: this.resetAt
      },
      claims,
      players: playersList,
      drawnNumbers: this.drawnNumbers,
      drawnLabels: this.drawnNumbers.map(formatBall),
      latestBall: latestNumber !== null ? { number: latestNumber, label: formatBall(latestNumber) } : null,
      winner: this.winner,
      finishReason: this.finishReason,
      activityLog: this.activityLog,
      me: player
        ? {
            id: player.id,
            name: player.name,
            balance: dbUser ? Number(dbUser.balance.toFixed(2)) : 0,
            bonusBalance: dbUser ? Number((dbUser.bonusBalance || 0).toFixed(2)) : 0,
            totalBalance: dbUser
              ? Number(((dbUser.balance || 0) + (dbUser.bonusBalance || 0)).toFixed(2))
              : 0,
            cardId: player.cardId,
            daubed: Array.from(player.daubed)
          }
        : null
    };

    if (includeCards) {
      state.cards = this.cards;
    }

    return state;
  }

  emitUpdate(eventType, detail = null) {
    this.emit('stateChange', { eventType, detail });
  }
}

module.exports = { GameManager, PHASES };
