
(() => {
  'use strict';

  const LETTERS = ['B', 'I', 'N', 'G', 'O'];
  const BALL_CLASSES = ['ball-b', 'ball-i', 'ball-n', 'ball-g', 'ball-o'];
  const RING_CIRCUMFERENCE = 283;

  let ws = null;
  let reconnectTimer = null;
  let gameState = null;
  let cachedCards = [];
  let serverTimeOffset = 0;
  let localDaubs = new Set(['2,2']);
  let autoDaub = false;
  let soundEnabled = true;
  let voiceEnabled = true;
  let audioCtx = null;
  let lastAnnouncedMinMissing = null;
  let lastBallCount = 0;
  let previewingCardId = null;

  const $ = (id) => document.getElementById(id);

  const els = {
    confettiCanvas: $('confettiCanvas'),
    roundNumber: $('roundNumber'),
    phaseBadge: $('phaseBadge'),
    timerPill: $('timerPill'),
    timerLabel: $('timerLabel'),
    timerValue: $('timerValue'),
    balanceDisplay: $('balanceDisplay'),
    bonusDisplay: $('bonusDisplay'),
    soundToggleBtn: $('soundToggleBtn'),
    voiceToggleBtn: $('voiceToggleBtn'),
    connDot: $('connDot'),
    // playerNameDisplay: $('playerNameDisplay'),
    toastContainer: $('toastContainer'),

    authModal: $('authModal'),
    tgGateTitle: $('tgGateTitle'),
    tgGateMessage: $('tgGateMessage'),

    cardPreviewModal: $('cardPreviewModal'),
    previewCardTitle: $('previewCardTitle'),
    previewCardStatus: $('previewCardStatus'),
    previewCardSubtext: $('previewCardSubtext'),
    previewBingoGrid: $('previewBingoGrid'),
    previewBackBtn: $('previewBackBtn'),
    previewSelectBtn: $('previewSelectBtn'),

    potEntryFee: $('potEntryFee'),
    potPlayers: $('potPlayers'),
    potPrize: $('potPrize'),

    selectionView: $('selectionView'),
    selectionHeading: $('selectionHeading'),
    selectionSubtext: $('selectionSubtext'),
    mySelectedSummary: $('mySelectedSummary'),
    randomCardBtn: $('randomCardBtn'),
    releaseCardBtn: $('releaseCardBtn'),
    selectionProgressBar: $('selectionProgressBar'),
    cardSearchInput: $('cardSearchInput'),
    availableOnlyCheckbox: $('availableOnlyCheckbox'),
    cardsClaimedCount: $('cardsClaimedCount'),
    cardsGrid: $('cardsGrid'),

    playView: $('playView'),
    winnerBanner: $('winnerBanner'),
    winnerTag: $('winnerTag'),
    winnerTitle: $('winnerTitle'),
    winnerDetails: $('winnerDetails'),
    nextRoundNote: $('nextRoundNote'),
    winnerCardPreview: $('winnerCardPreview'),

    ringProgress: $('ringProgress'),
    currentBall: $('currentBall'),
    drawCountText: $('drawCountText'),
    nextBallCountdown: $('nextBallCountdown'),
    amharicCallText: $('amharicCallText'),
    drawProgressBar: $('drawProgressBar'),
    recentBalls: $('recentBalls'),

    myCardContainer: $('myCardContainer'),
    myCardTitle: $('myCardTitle'),
    proximityBadge: $('proximityBadge'),
    autoDaubCheckbox: $('autoDaubCheckbox'),
    myBingoGrid: $('myBingoGrid'),
    claimBingoBtn: $('claimBingoBtn'),
    spectatorNotice: $('spectatorNotice'),
    masterBoard: $('masterBoard'),

    playerCountBadge: $('playerCountBadge'),
    playersList: $('playersList'),
    activityFeed: $('activityFeed')
  };

  // Safe DOM helpers
  function setText(element, value) {
    if (element) element.textContent = value;
  }

  function setWidth(element, value) {
    if (element) element.style.width = value;
  }

  function toggleClass(element, className, enabled) {
    if (element) element.classList.toggle(className, enabled);
  }

  function speakAmharic(amharicText, phoneticText) {
    if (
      !voiceEnabled ||
      typeof window === 'undefined' ||
      !('speechSynthesis' in window)
    ) return;

    try {
      const synth = window.speechSynthesis;
      synth.cancel();

      const voices = synth.getVoices ? synth.getVoices() : [];
      const amVoice = voices.find(
        (v) => v.lang && v.lang.toLowerCase().startsWith('am')
      );

      const utterance = new SpeechSynthesisUtterance(
        amVoice ? amharicText : phoneticText
      );

      if (amVoice) {
        utterance.voice = amVoice;
        utterance.lang = amVoice.lang;
      } else {
        utterance.lang = 'en-US';
      }

      utterance.rate = 0.95;
      utterance.pitch = 1.05;
      synth.speak(utterance);
    } catch (error) {
      console.warn('Speech synthesis unavailable:', error);
    }
  }

  function speakAmharicBall(num) {
    if (!window.AmharicBingo) return;

    try {
      const call = window.AmharicBingo.formatAmharicCall(num);
      speakAmharic(call.amharicText, call.phoneticText);
    } catch (error) {
      console.warn('Amharic call failed:', error);
    }
  }

  function playSfx(kind) {
    if (!soundEnabled) return;

    try {
      const AudioContextClass =
        window.AudioContext || window.webkitAudioContext;

      if (!AudioContextClass) return;

      if (!audioCtx) audioCtx = new AudioContextClass();

      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }

      const now = audioCtx.currentTime;

      const playNote = (
        freq,
        start,
        dur,
        type = 'sine',
        gainVal = 0.08
      ) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();

        osc.type = type;
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(gainVal, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

        osc.connect(gain);
        gain.connect(audioCtx.destination);

        osc.start(start);
        osc.stop(start + dur);
      };

      if (kind === 'ball') {
        playNote(660, now, 0.1, 'triangle', 0.07);
        playNote(880, now + 0.06, 0.12, 'triangle', 0.06);
      } else if (kind === 'daub') {
        playNote(520, now, 0.08, 'sine', 0.08);
      } else if (kind === 'oneAway') {
        playNote(587, now, 0.1, 'triangle', 0.09);
        playNote(784, now + 0.09, 0.12, 'triangle', 0.09);
        playNote(1046, now + 0.18, 0.2, 'triangle', 0.09);
      } else if (kind === 'bingo') {
        [523, 659, 784, 1046].forEach((f, idx) => {
          playNote(f, now + idx * 0.09, 0.26, 'triangle', 0.11);
        });
      } else if (kind === 'error') {
        playNote(220, now, 0.18, 'sawtooth', 0.06);
      }
    } catch (error) {
      console.warn('Audio unavailable:', error);
    }
  }

  function launchConfetti() {
    const canvas = els.confettiCanvas;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = [
      '#fcf6ba',
      '#bf953f',
      '#00f0ff',
      '#10b981',
      '#ec4899',
      '#f59e0b'
    ];

    const particles = Array.from({ length: 120 }, () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * 140,
      w: 6 + Math.random() * 6,
      h: 8 + Math.random() * 8,
      vx: -3 + Math.random() * 6,
      vy: 3 + Math.random() * 5,
      rot: Math.random() * 360,
      vRot: -6 + Math.random() * 12,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));

    let frame = 0;

    function step() {
      frame++;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      let alive = false;

      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.08;
        p.rot += p.vRot;

        if (p.y < canvas.height + 40) alive = true;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate((p.rot * Math.PI) / 180);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }

      if (alive && frame < 180) {
        requestAnimationFrame(step);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }

    requestAnimationFrame(step);
  }

  function getCardMinMissing(card, drawnNumbers) {
    if (!card || !Array.isArray(card.grid)) return 5;

    const drawnSet = new Set(drawnNumbers || []);

    const matched = (r, c) =>
      card.grid[r][c] === 'FREE' || drawnSet.has(card.grid[r][c]);

    let minMissing = 5;

    for (let r = 0; r < 5; r++) {
      let missing = 0;

      for (let c = 0; c < 5; c++) {
        if (!matched(r, c)) missing++;
      }

      minMissing = Math.min(minMissing, missing);
    }

    for (let c = 0; c < 5; c++) {
      let missing = 0;

      for (let r = 0; r < 5; r++) {
        if (!matched(r, c)) missing++;
      }

      minMissing = Math.min(minMissing, missing);
    }

    let d1 = 0;
    let d2 = 0;

    for (let i = 0; i < 5; i++) {
      if (!matched(i, i)) d1++;
      if (!matched(i, 4 - i)) d2++;
    }

    return Math.min(minMissing, d1, d2);
  }

  function getBallColIndex(num) {
    return Math.floor((num - 1) / 15);
  }

  function showToast(message, type = 'info') {
    if (!els.toastContainer) {
        console.log(`[${type}] ${message}`);
        return;
    }

    // Remove existing toast before adding a new one
    const existingToast = document.getElementById('toast');
    if (existingToast) {
        existingToast.remove();
    }

    const toast = document.createElement('div');
    toast.id = 'toast';
    toast.className = `toast ${type}`;
    toast.textContent = message;

    els.toastContainer.appendChild(toast);

    setTimeout(() => toast.remove(), 3000);
  }

  function formatMmSs(ms) {
    const clamped = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(clamped / 60);
    const s = clamped % 60;

    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function showTelegramGate(title, message) {
    setText(els.tgGateTitle, title);
    setText(els.tgGateMessage, message);
    toggleClass(els.authModal, 'hidden', false);
  }

  function connectWebSocket() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';

    try {
      ws = new WebSocket(`${proto}//${location.host}`);
    } catch (error) {
      console.error('WebSocket creation failed:', error);
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectWebSocket, 3000);
      return;
    }

    ws.addEventListener('open', async () => {
      toggleClass(els.connDot, 'online', true);

      let token = sessionStorage.getItem('bingo_auth_token');
      const initData = window.Telegram?.WebApp?.initData || '';

      if (initData) {
        try {
          window.Telegram.WebApp.ready();
          window.Telegram.WebApp.expand();

          if (!token) {
            const res = await fetch('/api/auth/telegram-webapp', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({ initData })
            });

            const data = await res.json();

            if (res.ok && data.ok && data.token) {
              token = data.token;
              sessionStorage.setItem('bingo_auth_token', token);
            } else {
              showTelegramGate(
                'Registration Required',
                data.reason || 'Please register in our Telegram bot first, then tap Play.'
              );
              return;
            }
          }
        } catch (error) {
          console.error('Telegram authentication failed:', error);

          showTelegramGate(
            'Connection Error',
            'Could not verify Telegram session. Please reopen from Telegram.'
          );
          return;
        }
      } else if (!token) {
        showTelegramGate(
          'Telegram Mini App Only',
          'Open our Telegram Bot, tap Register to share your phone number, and launch the game using the Play button.'
        );
        return;
      }

      if (token) {
        send({ type: 'JOIN', token });
      }
    });

    ws.addEventListener('message', (event) => {
      let msg;

      try {
        msg = JSON.parse(event.data);
      } catch (error) {
        console.error('Invalid WebSocket message:', error);
        return;
      }

      if (msg.type === 'STATE') {
        handleStateUpdate(msg);
      } else if (msg.type === 'ACTION_RESULT') {
        handleActionResult(msg);
      } else if (msg.type === 'DAUB_SYNC') {
        localDaubs = new Set(msg.daubed || []);
        renderMyCard();
      } else if (msg.type === 'AUTH_REQUIRED') {
        sessionStorage.removeItem('bingo_auth_token');

        showTelegramGate(
          'Session Expired',
          'Please close and reopen the game from the Telegram Bot Play button.'
        );
      } else if (msg.type === 'ERROR') {
        showToast(msg.message || 'An unexpected error occurred.', 'error');
      }
    });

    ws.addEventListener('close', () => {
      toggleClass(els.connDot, 'online', false);

      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectWebSocket, 1500);
    });

    ws.addEventListener('error', (error) => {
      console.error('WebSocket error:', error);
    });
  }

  function send(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    } else {
      showToast('Not connected to the game server. Please wait.', 'error');
    }
  }

  function handleActionResult(msg) {
    if (msg.action === 'CLAIM_BINGO') {
      if (!msg.ok) {
        playSfx('error');
        showToast(msg.reason || 'BINGO claim rejected.', 'error');
      } else {
        playSfx('bingo');

        showToast(
          `BINGO VALIDATED! You won ${msg.winner?.prize ?? ''} ETB!`,
          'success'
        );
      }

      return;
    }

    if (!msg.ok && msg.reason) {
      playSfx('error');
      showToast(msg.reason, 'error');
    }
  }

  function handleStateUpdate(msg) {
    if (!msg.state) return;

    const prevRound = gameState ? gameState.roundNumber : null;
    const prevPhase = gameState ? gameState.phase : null;

    gameState = msg.state;

    serverTimeOffset = gameState.serverTime
      ? gameState.serverTime - Date.now()
      : 0;

    if (Array.isArray(gameState.cards) && gameState.cards.length > 0) {
      cachedCards = gameState.cards;
    }

    if (gameState.me) {
      toggleClass(els.authModal, 'hidden', true);

      // setText(els.playerNameDisplay, gameState.me.name || 'Player');

      setText(
        els.balanceDisplay,
        `${Number(gameState.me.balance || 0).toFixed(2)} ETB`
      );

      setText(
        els.bonusDisplay,
        `${Number(gameState.me.bonusBalance || 0).toFixed(2)} ETB`
      );

      if (Array.isArray(gameState.me.daubed)) {
        localDaubs = new Set(gameState.me.daubed);
      }
    }

    if (prevRound !== gameState.roundNumber) {
      localDaubs = new Set(['2,2']);
      lastAnnouncedMinMissing = null;
      lastBallCount = 0;

      if (prevRound !== null) {
        showToast(
          `Round #${gameState.roundNumber} opened with 100 fresh Bingo cards!`,
          'info'
        );
      }
    }

    if (
      prevPhase !== gameState.phase &&
      msg.eventType === 'ROUND_STARTED'
    ) {
      const drawSec =
        (gameState.config?.drawIntervalMs ?? 3000) / 1000;

      showToast(
        `Selection closed! Drawing a ball every ${drawSec} seconds!`,
        'success'
      );
    }

    const drawnCount = (gameState.drawnNumbers || []).length;

    if (msg.eventType === 'BALL_DRAWN' && drawnCount > lastBallCount) {
      lastBallCount = drawnCount;
      playSfx('ball');

      if (gameState.latestBall) {
        speakAmharicBall(gameState.latestBall.number);
      }
    }

    if (
      msg.eventType === 'WINNER_ANNOUNCED' &&
      gameState.winner
    ) {
      playSfx('bingo');

      speakAmharic(
        'ቢንጎ! አሸናፊ ተገኝቷል!',
        'Bingo! Ashenafi tegegntual!'
      );

      launchConfetti();
    }

    if (msg.eventType === 'BINGO_REJECTED' && msg.detail) {
      if (
        !gameState.me ||
        msg.detail.playerId !== gameState.me.id
      ) {
        showToast(
          `${msg.detail.playerName} called BINGO — invalid! Game continues.`,
          'info'
        );
      }
    }

    if (
      autoDaub &&
      gameState.phase === 'PLAYING' &&
      gameState.me?.cardId
    ) {
      applyAutoDaub();
    }

    renderAll();
  }

  function applyAutoDaub() {
    if (!gameState?.me?.cardId) return;

    const card = cachedCards.find(
      (c) => c.id === gameState.me.cardId
    );

    if (!card || !Array.isArray(card.grid)) return;

    const drawnSet = new Set(gameState.drawnNumbers || []);

    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const val = card.grid[r][c];
        const key = `${r},${c}`;

        if (
          (val === 'FREE' || drawnSet.has(val)) &&
          !localDaubs.has(key)
        ) {
          localDaubs.add(key);

          send({
            type: 'TOGGLE_DAUB',
            row: r,
            col: c
          });
        }
      }
    }
  }

  function renderAll() {
    if (!gameState) return;

    setText(els.roundNumber, `#${gameState.roundNumber}`);
    setText(els.phaseBadge, gameState.phase);

    if (els.phaseBadge) {
      els.phaseBadge.className =
        `phase-badge phase-${gameState.phase}`;
    }

    renderPotStrip();

    const isSelection =
      gameState.phase === 'WAITING' ||
      gameState.phase === 'SELECTING';

    toggleClass(els.selectionView, 'hidden', !isSelection);
    toggleClass(els.playView, 'hidden', isSelection);

    if (!isSelection) {
      closeCardPreview();
    } else if (previewingCardId !== null) {
      renderCardPreviewModal();
    }

    if (isSelection) {
      renderSelectionView();
    } else {
      renderPlayView();
    }

    renderSidebar();
    updateCountdowns();
  }

  function renderPotStrip() {
    const cfg = gameState.config || {};

    const pot = gameState.pot || {
      entryFee: 10,
      playerCount: 0,
      totalIncome: 0,
      winnerPrize: 0,
      houseCut: 0
    };

    const minPlayers = cfg.minPlayers ?? 2;
    const housePct = Math.round((cfg.houseFeeRate ?? 0.1) * 100);
    const winPct = 100 ;

    // Subtitle was removed from the new HTML, so this is optional.
    const subtitleEl = document.querySelector('.subtitle');

    if (subtitleEl) {
      subtitleEl.textContent =
        `${cfg.cardCount ?? 100} Cards • ${pot.entryFee} ETB Entry • Winner Takes ${winPct}% • Single-Round Arena`;
    }

    if (els.potEntryFee) {
      els.potEntryFee.textContent = `${pot.entryFee} ETB`;
    }

    if (els.potPlayers) {
      els.potPlayers.textContent =
        `${pot.playerCount} (${minPlayers} minimum)`;
    }

    if (els.potPrize) {
      els.potPrize.textContent =
        `${Number(pot.winnerPrize || 0).toFixed(2)} ETB`;

      const prizeLabel = els.potPrize.previousElementSibling;

      if (prizeLabel) {
        prizeLabel.textContent = `🏆 Winner Takes (${winPct}%)`;
      }
    }

    // potIncome and potHouse were removed from the HTML.
    // They are intentionally not accessed here.
  }

  function renderSelectionView() {
    const cfg = gameState.config || {};
    const myCardId = gameState.me?.cardId || null;
    const claimedCount = Object.keys(gameState.claims || {}).length;
    const minPlayers = cfg.minPlayers ?? 2;
    const entryFee = cfg.entryFee ?? 10;
    const waitSec = Math.round(
      (cfg.selectionDurationMs ?? 60000) / 1000
    );

    setText(
      els.cardsClaimedCount,
      `${claimedCount} / ${cachedCards.length} claimed`
    );

    if (gameState.phase === 'WAITING') {
      setText(
        els.selectionHeading,
        `Waiting for Players (${claimedCount} / ${minPlayers} needed ready)`
      );

      setText(
        els.selectionSubtext,
        `Pick any card for ${entryFee} ETB. ${waitSec}s countdown starts once at least ${minPlayers} players are in.`
      );
    } else {
      setText(
        els.selectionHeading,
        `${waitSec}-Second Card Selection Active`
      );

      setText(
        els.selectionSubtext,
        `Click any available card to claim (${entryFee} ETB) or switch before the countdown hits zero.`
      );
    }

    if (els.mySelectedSummary) {
      if (myCardId) {
        els.mySelectedSummary.textContent =
          `Card #${myCardId} Locked In (${entryFee} ETB)`;

        els.mySelectedSummary.classList.remove('empty');
      } else {
        els.mySelectedSummary.textContent =
          `No card selected (${entryFee} ETB entry)`;

        els.mySelectedSummary.classList.add('empty');
      }
    }

    if (els.releaseCardBtn) {
      els.releaseCardBtn.disabled = !myCardId;
    }

    renderCardsGrid();
  }

  function renderCardsGrid() {
    if (!els.cardsGrid) return;

    const searchNum = Number(els.cardSearchInput?.value || 0);
    const availableOnly = Boolean(els.availableOnlyCheckbox?.checked);
    const myId = gameState.me?.id || null;
    const claims = gameState.claims || {};

    const fragment = document.createDocumentFragment();

    for (const card of cachedCards) {
      const claim = claims[card.id];
      const isMine = claim && myId && claim.playerId === myId;
      const isOther = claim && !isMine;

      if (searchNum && card.id !== searchNum) continue;
      if (availableOnly && claim) continue;

      const cardEl = document.createElement('button');
      cardEl.type = 'button';

      cardEl.className =
        `card-index-btn${isMine ? ' claimed-mine' : ''}${isOther ? ' claimed-other' : ''}`;

      const numSpan = document.createElement('span');
      numSpan.className = 'card-index-num';
      numSpan.textContent = String(card.id);

      const statusSpan = document.createElement('span');
      statusSpan.className = 'card-index-status';
      statusSpan.textContent =
        isMine ? 'Yours' : isOther ? claim.playerName : 'Free';

      cardEl.appendChild(numSpan);
      cardEl.appendChild(statusSpan);

      cardEl.addEventListener('click', () => {
        openCardPreview(card.id);
      });

      fragment.appendChild(cardEl);
    }

    els.cardsGrid.innerHTML = '';
    els.cardsGrid.appendChild(fragment);
  }

  function openCardPreview(cardId) {
    if (!els.cardPreviewModal) return;

    previewingCardId = cardId;
    renderCardPreviewModal();
    els.cardPreviewModal.classList.remove('hidden');
  }

  function closeCardPreview() {
    previewingCardId = null;
    toggleClass(els.cardPreviewModal, 'hidden', true);
  }

  function renderCardPreviewModal() {
    if (!previewingCardId || !gameState) return;
    if (!els.previewBingoGrid) return;

    const card = cachedCards.find(
      (c) => c.id === previewingCardId
    );

    if (!card) return;

    const myId = gameState.me?.id || null;
    const claim = (gameState.claims || {})[card.id];
    const isMine = claim && myId && claim.playerId === myId;
    const isOther = claim && !isMine;
    const entryFee = gameState.config?.entryFee ?? 10;

    const totalBal =
      gameState.me?.totalBalance ??
      ((gameState.me?.balance || 0) +
        (gameState.me?.bonusBalance || 0));

    const hasInsufficientFunds =
      !gameState.me?.cardId && totalBal < entryFee;

    setText(els.previewCardTitle, `Card #${card.id}`);

    setText(
      els.previewCardStatus,
      isMine
        ? 'Your Current Card'
        : isOther
          ? `Claimed by ${claim.playerName}`
          : hasInsufficientFunds
            ? 'Insufficient Balance'
            : 'Available'
    );

    setText(
      els.previewCardSubtext,
      isMine
        ? 'This card is currently locked in for you.'
        : isOther
          ? 'This card is already taken by another player. Go back to pick another card.'
          : hasInsufficientFunds
            ? `You need ${entryFee} ETB to join (current total: ${totalBal.toFixed(2)} ETB). Deposit via the Telegram bot to play.`
            : gameState.me?.cardId
              ? 'Switch to this card at no extra fee and return to the waiting area.'
              : `Select this card (${entryFee} ETB entry) and return to the waiting area.`
    );

    if (els.previewSelectBtn) {
      els.previewSelectBtn.disabled =
        Boolean(isOther || isMine || hasInsufficientFunds);

      els.previewSelectBtn.textContent =
        isMine
          ? 'Already Selected'
          : isOther
            ? 'Unavailable'
            : hasInsufficientFunds
              ? `Need ${entryFee} ETB`
              : 'Select This Card';
    }

    els.previewBingoGrid.innerHTML = '';

    LETTERS.forEach((letter, idx) => {
      const head = document.createElement('div');
      head.className = `large-col-head ${BALL_CLASSES[idx]}`;
      head.textContent = letter;
      els.previewBingoGrid.appendChild(head);
    });

    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const val = card.grid[r][c];
        const cell = document.createElement('div');

        cell.className =
          `large-cell${val === 'FREE' ? ' free' : ''}`;

        cell.textContent = val;
        els.previewBingoGrid.appendChild(cell);
      }
    }
  }

  function renderPlayView() {
    renderCaller();
    renderMyCard();
    renderMasterBoard();
    renderWinnerBanner();
  }

  function renderCaller() {
    const drawn = gameState.drawnNumbers || [];
    const latest = gameState.latestBall;

    setText(els.drawCountText, `${drawn.length} / 75 Drawn`);

    if (latest && els.currentBall) {
      const colIdx = getBallColIndex(latest.number);

      els.currentBall.className =
        `hero-ball ${BALL_CLASSES[colIdx]} pop`;

      els.currentBall.innerHTML = `
        <span class="ball-letter">${LETTERS[colIdx]}</span>
        <span class="ball-num">${latest.number}</span>
      `;

      if (window.AmharicBingo && els.amharicCallText) {
        const call =
          window.AmharicBingo.formatAmharicCall(latest.number);

        els.amharicCallText.textContent =
          `${call.amharicText} (${call.phoneticText})`;
      }
    } else {
      if (els.currentBall) {
        els.currentBall.className = 'hero-ball empty';

        els.currentBall.innerHTML = `
          <span class="ball-letter">–</span>
          <span class="ball-num">--</span>
        `;
      }

      setText(
        els.amharicCallText,
        'ቁጥር በመጠበቅ ላይ...'
      );
    }

    if (!els.recentBalls) return;

    const recent = drawn.slice(-6).reverse();
    els.recentBalls.innerHTML = '';

    for (const num of recent) {
      const colIdx = getBallColIndex(num);
      const chip = document.createElement('span');

      chip.className = `recent-chip ${BALL_CLASSES[colIdx]}`;
      chip.textContent = `${LETTERS[colIdx]}-${num}`;

      els.recentBalls.appendChild(chip);
    }
  }

  function renderMyCard() {
    const myCardId = gameState.me?.cardId || null;

    if (!myCardId) {
      toggleClass(els.myCardContainer, 'hidden', true);
      toggleClass(els.spectatorNotice, 'hidden', false);
      return;
    }

    toggleClass(els.myCardContainer, 'hidden', false);
    toggleClass(els.spectatorNotice, 'hidden', true);

    setText(els.myCardTitle, `Your Card #${myCardId}`);

    const card = cachedCards.find(
      (c) => c.id === myCardId
    );

    if (!card || !els.myBingoGrid) return;

    const drawnSet = new Set(gameState.drawnNumbers || []);

    const minMissing =
      gameState.phase === 'PLAYING'
        ? getCardMinMissing(card, gameState.drawnNumbers)
        : 5;

    if (
      gameState.phase === 'PLAYING' &&
      minMissing === 0
    ) {
      setText(els.proximityBadge, 'BINGO READY! ⚡');

      if (els.proximityBadge) {
        els.proximityBadge.className = 'proximity-badge ready';
      }

      els.myCardContainer?.classList.add('bingo-ready');
      els.myCardContainer?.classList.remove('one-away');
      els.claimBingoBtn?.classList.add('ready-pulse');
    } else if (
      gameState.phase === 'PLAYING' &&
      minMissing === 1
    ) {
      setText(els.proximityBadge, '1 AWAY! 🔥');

      if (els.proximityBadge) {
        els.proximityBadge.className = 'proximity-badge';
      }

      els.myCardContainer?.classList.add('one-away');
      els.myCardContainer?.classList.remove('bingo-ready');
      els.claimBingoBtn?.classList.remove('ready-pulse');

      if (lastAnnouncedMinMissing !== 1) {
        lastAnnouncedMinMissing = 1;
        playSfx('oneAway');
      }
    } else {
      toggleClass(els.proximityBadge, 'hidden', true);

      els.myCardContainer?.classList.remove(
        'one-away',
        'bingo-ready'
      );

      els.claimBingoBtn?.classList.remove('ready-pulse');
      lastAnnouncedMinMissing = null;
    }

    const winningCellSet = new Set();

    if (gameState.winner?.cardId === myCardId) {
      for (const [r, c] of gameState.winner.winningCells || []) {
        winningCellSet.add(`${r},${c}`);
      }
    }

    els.myBingoGrid.innerHTML = '';

    LETTERS.forEach((letter, idx) => {
      const head = document.createElement('div');

      head.className = `large-col-head ${BALL_CLASSES[idx]}`;
      head.textContent = letter;

      els.myBingoGrid.appendChild(head);
    });

    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const val = card.grid[r][c];
        const key = `${r},${c}`;

        const isFree = val === 'FREE';
        const isDaubed = isFree || localDaubs.has(key);

        const isMatchable =
          !isFree &&
          !isDaubed &&
          drawnSet.has(val) &&
          gameState.phase === 'PLAYING';

        const isWinning = winningCellSet.has(key);

        const cell = document.createElement('button');

        cell.type = 'button';

        cell.className =
          `large-cell${isFree ? ' free' : ''}` +
          `${isDaubed ? ' daubed' : ''}` +
          `${isMatchable ? ' matchable' : ''}` +
          `${isWinning ? ' winning-cell' : ''}`;

        cell.textContent = val;
        cell.disabled =
          gameState.phase !== 'PLAYING' || isFree;

        cell.addEventListener('click', () => {
          if (localDaubs.has(key)) {
            localDaubs.delete(key);
          } else {
            localDaubs.add(key);
            playSfx('daub');
          }

          send({
            type: 'TOGGLE_DAUB',
            row: r,
            col: c
          });

          renderMyCard();
        });

        els.myBingoGrid.appendChild(cell);
      }
    }

    if (els.claimBingoBtn) {
      els.claimBingoBtn.disabled =
        gameState.phase !== 'PLAYING';
    }
  }

  function renderMasterBoard() {
    if (!els.masterBoard) return;

    const drawnSet = new Set(gameState.drawnNumbers || []);
    const latestNum = gameState.latestBall?.number ?? null;

    els.masterBoard.innerHTML = '';

    for (let rowIdx = 0; rowIdx < 5; rowIdx++) {
      const rowEl = document.createElement('div');
      rowEl.className = 'master-row';

      const letterEl = document.createElement('div');

      letterEl.className =
        `master-letter ${BALL_CLASSES[rowIdx]}`;

      letterEl.textContent = LETTERS[rowIdx];
      rowEl.appendChild(letterEl);

      const start = rowIdx * 15 + 1;

      for (let n = start; n < start + 15; n++) {
        const numEl = document.createElement('div');

        const isDrawn = drawnSet.has(n);
        const isLatest = n === latestNum;

        numEl.className =
          `master-num${isDrawn ? ' drawn' : ''}${isLatest ? ' latest' : ''}`;

        numEl.textContent = n;
        rowEl.appendChild(numEl);
      }

      els.masterBoard.appendChild(rowEl);
    }
  }

  function renderWinnerBanner() {
    if (!els.winnerBanner) return;

    if (gameState.phase !== 'FINISHED') {
      els.winnerBanner.classList.add('hidden');
      return;
    }

    els.winnerBanner.classList.remove('hidden');

    if (gameState.winner) {
      const w = gameState.winner;

      const housePct = Math.round(
        (gameState.config?.houseFeeRate ?? 0.1) * 100
      );

      setText(els.winnerTag, 'SERVER VALIDATED WINNER');

      setText(
        els.winnerTitle,
        `🏆 ${w.playerName} Wins ${Number(w.prize || 0).toFixed(2)} ETB!`
      );

      setText(
        els.winnerDetails,
        `Card #${w.cardId} verified (${w.winningLine}) after ${w.drawnCount} balls. Round pot: ${Number(w.totalIncome || 0).toFixed(2)} ETB • House ${housePct}%: ${Number(w.houseCut || 0).toFixed(2)} ETB.`
      );

      const winSet = new Set(
        (w.winningCells || []).map(
          ([r, c]) => `${r},${c}`
        )
      );

      const table = document.createElement('div');
      table.className = 'mini-bingo-table';

      for (const letter of LETTERS) {
        const lh = document.createElement('div');

        lh.className = 'mini-head-cell';
        lh.textContent = letter;

        table.appendChild(lh);
      }

      if (w.card?.grid) {
        for (let r = 0; r < 5; r++) {
          for (let c = 0; c < 5; c++) {
            const val = w.card.grid[r][c];
            const cell = document.createElement('div');
            const isWinCell = winSet.has(`${r},${c}`);

            cell.className =
              `mini-cell${val === 'FREE' ? ' free' : ''}`;

            if (isWinCell) {
              cell.style.background = '#fcf6ba';
              cell.style.color = '#161105';
              cell.style.fontWeight = '900';
            }

            cell.textContent = val;
            table.appendChild(cell);
          }
        }
      }

      if (els.winnerCardPreview) {
        els.winnerCardPreview.innerHTML =
          `<div class="mini-card-head"><span>Winning Card #${w.cardId}</span></div>`;

        els.winnerCardPreview.appendChild(table);
        els.winnerCardPreview.classList.remove('hidden');
      }
    } else {
      setText(els.winnerTag, 'ROUND COMPLETE');
      setText(els.winnerTitle, 'No Winner This Round');

      setText(
        els.winnerDetails,
        gameState.finishReason || 'Entry fees refunded.'
      );

      toggleClass(els.winnerCardPreview, 'hidden', true);
    }
  }

  function renderSidebar() {
    const players = gameState.players || [];
    const myId = gameState.me?.id || null;

    setText(els.playerCountBadge, players.length);

    if (els.playersList) {
      els.playersList.innerHTML = '';

      for (const p of players) {
        const li = document.createElement('li');
        li.className = 'player-row';

        const nameSpan = document.createElement('span');

        nameSpan.textContent =
          `${p.name}${p.id === myId ? ' (You)' : ''}${p.connected ? '' : ' • offline'}`;

        const badge = document.createElement('span');

        badge.className =
          `player-card-badge${p.cardId ? '' : ' none'}`;

        badge.textContent =
          p.cardId ? `Card #${p.cardId}` : 'Spectating';

        li.appendChild(nameSpan);
        li.appendChild(badge);

        els.playersList.appendChild(li);
      }
    }

    if (els.activityFeed) {
      els.activityFeed.innerHTML = '';

      for (const item of gameState.activityLog || []) {
        const li = document.createElement('li');

        li.className =
          `activity-item ${item.kind || 'info'}`;

        li.textContent = item.message;
        els.activityFeed.appendChild(li);
      }
    }
  }

  function updateCountdowns() {
    if (!gameState) return;

    const nowServer = Date.now() + serverTimeOffset;
    const cfg = gameState.config || {};
    const timers = gameState.timers || {};

    if (gameState.phase === 'WAITING') {
      setText(els.timerLabel, 'Selection');

      setText(
        els.timerValue,
        formatMmSs(cfg.selectionDurationMs ?? 60000)
      );

      toggleClass(els.timerPill, 'urgent', false);
      setWidth(els.selectionProgressBar, '100%');

      return;
    }

    if (
      gameState.phase === 'SELECTING' &&
      timers.selectionEndsAt
    ) {
      const duration = cfg.selectionDurationMs ?? 60000;

      const remaining = Math.max(
        0,
        timers.selectionEndsAt - nowServer
      );

      const pct = Math.min(
        100,
        (remaining / duration) * 100
      );

      setText(els.timerLabel, 'Starts In');
      setText(els.timerValue, formatMmSs(remaining));

      toggleClass(
        els.timerPill,
        'urgent',
        remaining <= 15000
      );

      setWidth(
        els.selectionProgressBar,
        `${pct}%`
      );

      return;
    }

    if (gameState.phase === 'PLAYING') {
      toggleClass(els.timerPill, 'urgent', false);
      setText(els.timerLabel, 'Next Ball');

      if (timers.nextDrawAt) {
        const drawInterval = cfg.drawIntervalMs ?? 3000;

        const remaining = Math.max(
          0,
          timers.nextDrawAt - nowServer
        );

        const ratio = Math.min(
          1,
          Math.max(
            0,
            (drawInterval - remaining) / drawInterval
          )
        );

        const sec = (remaining / 1000).toFixed(1);

        setText(els.timerValue, `${sec}s`);
        setText(els.nextBallCountdown, `Next ball in ${sec}s`);

        setWidth(
          els.drawProgressBar,
          `${ratio * 100}%`
        );

        if (els.ringProgress) {
          els.ringProgress.style.strokeDashoffset =
            String(RING_CIRCUMFERENCE * (1 - ratio));
        }
      } else {
        setText(els.timerValue, '0.0s');
        setText(els.nextBallCountdown, 'Final ball window');

        setWidth(els.drawProgressBar, '100%');

        if (els.ringProgress) {
          els.ringProgress.style.strokeDashoffset = '0';
        }
      }

      return;
    }

    if (
      gameState.phase === 'FINISHED' &&
      timers.resetAt
    ) {
      toggleClass(els.timerPill, 'urgent', false);

      const remaining = Math.max(
        0,
        timers.resetAt - nowServer
      );

      const sec = Math.max(
        0,
        Math.ceil(remaining / 1000)
      );

      setText(els.timerLabel, 'Next Round');
      setText(els.timerValue, `${sec}s`);

      setText(
        els.nextRoundNote,
        `Next round starts in ${sec}s with 100 new cards...`
      );
    }
  }

  // =====================================
  // EVENT LISTENERS
  // =====================================

  els.soundToggleBtn?.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    voiceEnabled = !voiceEnabled;

    els.soundToggleBtn.textContent =
      soundEnabled ? '🔊' : '🔇';
  });

  els.voiceToggleBtn?.addEventListener('click', () => {
    voiceEnabled = !voiceEnabled;

    els.voiceToggleBtn.textContent =
      voiceEnabled ? '🗣️' : '🔇';

    if (!voiceEnabled && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  });

  els.randomCardBtn?.addEventListener('click', () => {
    if (!gameState) return;

    const claims = gameState.claims || {};

    const available = cachedCards.filter(
      (c) => !claims[c.id]
    );

    if (available.length === 0) {
      showToast(
        'All 100 cards are currently claimed!',
        'error'
      );
      return;
    }

    const pick =
      available[Math.floor(Math.random() * available.length)];

    send({
      type: 'SELECT_CARD',
      cardId: pick.id
    });
  });

  els.releaseCardBtn?.addEventListener('click', () => {
    send({ type: 'RELEASE_CARD' });
  });

  els.cardSearchInput?.addEventListener(
    'input',
    renderCardsGrid
  );

  els.availableOnlyCheckbox?.addEventListener(
    'change',
    renderCardsGrid
  );

  els.autoDaubCheckbox?.addEventListener('change', (e) => {
    autoDaub = e.target.checked;

    if (autoDaub && gameState?.phase === 'PLAYING') {
      applyAutoDaub();
      renderMyCard();
    }
  });

  els.previewBackBtn?.addEventListener('click', () => {
    closeCardPreview();
  });

  els.previewSelectBtn?.addEventListener('click', () => {
    if (!previewingCardId) return;

    send({
      type: 'SELECT_CARD',
      cardId: previewingCardId
    });

    closeCardPreview();
  });

  els.cardPreviewModal?.addEventListener('click', (e) => {
    if (e.target === els.cardPreviewModal) {
      closeCardPreview();
    }
  });

  els.claimBingoBtn?.addEventListener('click', () => {
    send({ type: 'CLAIM_BINGO' });
  });

  // Keep countdown updates running.
  setInterval(updateCountdowns, 150);

  // Start the game connection.
  connectWebSocket();

})();
