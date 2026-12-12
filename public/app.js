(() => {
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
  let authMode = 'register';
  let soundEnabled = true;
  let voiceEnabled = true;
  let audioCtx = null;
  let lastAnnouncedMinMissing = null;
  let lastBallCount = 0;
  let previewingCardId = null;

  const els = {
    confettiCanvas: document.getElementById('confettiCanvas'),
    roundNumber: document.getElementById('roundNumber'),
    phaseBadge: document.getElementById('phaseBadge'),
    timerPill: document.getElementById('timerPill'),
    timerLabel: document.getElementById('timerLabel'),
    timerValue: document.getElementById('timerValue'),
    balanceDisplay: document.getElementById('balanceDisplay'),
    bonusDisplay: document.getElementById('bonusDisplay'),
    soundToggleBtn: document.getElementById('soundToggleBtn'),
    voiceToggleBtn: document.getElementById('voiceToggleBtn'),
    connDot: document.getElementById('connDot'),
    playerNameDisplay: document.getElementById('playerNameDisplay'),
    logoutBtn: document.getElementById('logoutBtn'),
    toastContainer: document.getElementById('toastContainer'),

    authModal: document.getElementById('authModal'),
    tabRegister: document.getElementById('tabRegister'),
    tabLogin: document.getElementById('tabLogin'),
    authForm: document.getElementById('authForm'),
    authUsername: document.getElementById('authUsername'),
    authPassword: document.getElementById('authPassword'),
    authError: document.getElementById('authError'),
    authSubmitBtn: document.getElementById('authSubmitBtn'),

    cardPreviewModal: document.getElementById('cardPreviewModal'),
    previewCardTitle: document.getElementById('previewCardTitle'),
    previewCardStatus: document.getElementById('previewCardStatus'),
    previewCardSubtext: document.getElementById('previewCardSubtext'),
    previewBingoGrid: document.getElementById('previewBingoGrid'),
    previewBackBtn: document.getElementById('previewBackBtn'),
    previewSelectBtn: document.getElementById('previewSelectBtn'),

    potEntryFee: document.getElementById('potEntryFee'),
    potPlayers: document.getElementById('potPlayers'),
    potIncome: document.getElementById('potIncome'),
    potPrize: document.getElementById('potPrize'),
    potHouse: document.getElementById('potHouse'),

    selectionView: document.getElementById('selectionView'),
    selectionHeading: document.getElementById('selectionHeading'),
    selectionSubtext: document.getElementById('selectionSubtext'),
    mySelectedSummary: document.getElementById('mySelectedSummary'),
    randomCardBtn: document.getElementById('randomCardBtn'),
    releaseCardBtn: document.getElementById('releaseCardBtn'),
    selectionProgressBar: document.getElementById('selectionProgressBar'),
    cardSearchInput: document.getElementById('cardSearchInput'),
    availableOnlyCheckbox: document.getElementById('availableOnlyCheckbox'),
    cardsClaimedCount: document.getElementById('cardsClaimedCount'),
    cardsGrid: document.getElementById('cardsGrid'),

    playView: document.getElementById('playView'),
    winnerBanner: document.getElementById('winnerBanner'),
    winnerTag: document.getElementById('winnerTag'),
    winnerTitle: document.getElementById('winnerTitle'),
    winnerDetails: document.getElementById('winnerDetails'),
    nextRoundNote: document.getElementById('nextRoundNote'),
    winnerCardPreview: document.getElementById('winnerCardPreview'),

    ringProgress: document.getElementById('ringProgress'),
    currentBall: document.getElementById('currentBall'),
    drawCountText: document.getElementById('drawCountText'),
    nextBallCountdown: document.getElementById('nextBallCountdown'),
    amharicCallText: document.getElementById('amharicCallText'),
    drawProgressBar: document.getElementById('drawProgressBar'),
    recentBalls: document.getElementById('recentBalls'),

    myCardContainer: document.getElementById('myCardContainer'),
    myCardTitle: document.getElementById('myCardTitle'),
    proximityBadge: document.getElementById('proximityBadge'),
    autoDaubCheckbox: document.getElementById('autoDaubCheckbox'),
    myBingoGrid: document.getElementById('myBingoGrid'),
    claimBingoBtn: document.getElementById('claimBingoBtn'),
    spectatorNotice: document.getElementById('spectatorNotice'),
    masterBoard: document.getElementById('masterBoard'),

    playerCountBadge: document.getElementById('playerCountBadge'),
    playersList: document.getElementById('playersList'),
    activityFeed: document.getElementById('activityFeed')
  };

  function speakAmharic(amharicText, phoneticText) {
    if (!voiceEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const voices = synth.getVoices ? synth.getVoices() : [];
      const amVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('am'));

      const utterance = new SpeechSynthesisUtterance(amVoice ? amharicText : phoneticText);
      if (amVoice) {
        utterance.voice = amVoice;
        utterance.lang = amVoice.lang;
      } else {
        utterance.lang = 'en-US';
      }
      utterance.rate = 0.95;
      utterance.pitch = 1.05;
      synth.speak(utterance);
    } catch {
      // Ignore speech synthesis errors if blocked
    }
  }

  function speakAmharicBall(num) {
    if (!window.AmharicBingo) return;
    const call = window.AmharicBingo.formatAmharicCall(num);
    speakAmharic(call.amharicText, call.phoneticText);
  }

  function playSfx(kind) {
    if (!soundEnabled) return;
    try {
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) return;
      if (!audioCtx) audioCtx = new AudioContext();
      if (audioCtx.state === 'suspended') audioCtx.resume();

      const now = audioCtx.currentTime;
      const playNote = (freq, start, dur, type = 'sine', gainVal = 0.08) => {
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
        [523, 659, 784, 1046].forEach((f, idx) => playNote(f, now + idx * 0.09, 0.26, 'triangle', 0.11));
      } else if (kind === 'error') {
        playNote(220, now, 0.18, 'sawtooth', 0.06);
      }
    } catch {
      // Ignore Web Audio errors if blocked by browser autoplay policy
    }
  }

  function launchConfetti() {
    const canvas = els.confettiCanvas;
    const ctx = canvas.getContext('2d');
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#fcf6ba', '#bf953f', '#00f0ff', '#10b981', '#ec4899', '#f59e0b'];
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
    if (!card) return 5;
    const drawnSet = new Set(drawnNumbers || []);
    const matched = (r, c) => card.grid[r][c] === 'FREE' || drawnSet.has(card.grid[r][c]);

    let minMissing = 5;
    for (let r = 0; r < 5; r++) {
      let missing = 0;
      for (let c = 0; c < 5; c++) if (!matched(r, c)) missing++;
      minMissing = Math.min(minMissing, missing);
    }
    for (let c = 0; c < 5; c++) {
      let missing = 0;
      for (let r = 0; r < 5; r++) if (!matched(r, c)) missing++;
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
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.textContent = message;
    els.toastContainer.appendChild(toast);
    setTimeout(() => toast.remove(), 4200);
  }

  function formatMmSs(ms) {
    const clamped = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(clamped / 60);
    const s = clamped % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function setAuthMode(mode) {
    authMode = mode;
    els.tabRegister.classList.toggle('active', mode === 'register');
    els.tabLogin.classList.toggle('active', mode === 'login');
    els.authSubmitBtn.textContent = mode === 'register' ? 'Register & Play' : 'Login & Play';
    els.authError.classList.add('hidden');
  }

  function showAuthModal(message = '') {
    els.authModal.classList.remove('hidden');
    if (message) {
      els.authError.textContent = message;
      els.authError.classList.remove('hidden');
    } else {
      els.authError.classList.add('hidden');
    }
  }

  function connectWebSocket() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    ws = new WebSocket(`${proto}//${location.host}`);

    ws.addEventListener('open', async () => {
      els.connDot.classList.add('online');
      let token = sessionStorage.getItem('bingo_auth_token');

      if (!token && window.Telegram?.WebApp?.initData) {
        try {
          window.Telegram.WebApp.ready();
          window.Telegram.WebApp.expand();
          const res = await fetch('/api/auth/telegram-webapp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ initData: window.Telegram.WebApp.initData })
          });
          const data = await res.json();
          if (res.ok && data.ok && data.token) {
            token = data.token;
            sessionStorage.setItem('bingo_auth_token', token);
          } else if (data.reason) {
            showAuthModal(data.reason);
          }
        } catch {
          // Fallback to manual login modal if offline
        }
      }

      if (token) {
        send({ type: 'JOIN', token });
      }
    });

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);

      if (msg.type === 'STATE') {
        handleStateUpdate(msg);
      } else if (msg.type === 'ACTION_RESULT') {
        handleActionResult(msg);
      } else if (msg.type === 'DAUB_SYNC') {
        localDaubs = new Set(msg.daubed);
        renderMyCard();
      } else if (msg.type === 'AUTH_REQUIRED') {
        sessionStorage.removeItem('bingo_auth_token');
        showAuthModal('Session expired. Please register or log in.');
      } else if (msg.type === 'ERROR') {
        showToast(msg.message, 'error');
      }
    });

    ws.addEventListener('close', () => {
      els.connDot.classList.remove('online');
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectWebSocket, 1500);
    });
  }

  function send(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function handleActionResult(msg) {
    if (msg.action === 'CLAIM_BINGO') {
      if (!msg.ok) {
        playSfx('error');
        showToast(msg.reason, 'error');
      } else {
        playSfx('bingo');
        showToast(`BINGO VALIDATED! You won ${msg.winner?.prize ?? ''} ETB!`, 'success');
      }
      return;
    }

    if (!msg.ok && msg.reason) {
      playSfx('error');
      showToast(msg.reason, 'error');
    }
  }

  function handleStateUpdate(msg) {
    const prevRound = gameState ? gameState.roundNumber : null;
    const prevPhase = gameState ? gameState.phase : null;

    gameState = msg.state;
    serverTimeOffset = gameState.serverTime - Date.now();

    if (Array.isArray(gameState.cards) && gameState.cards.length > 0) {
      cachedCards = gameState.cards;
    }

    if (gameState.me) {
      els.authModal.classList.add('hidden');
      els.playerNameDisplay.textContent = gameState.me.name;
      els.balanceDisplay.textContent = `${Number(gameState.me.balance).toFixed(2)} ETB`;
      els.bonusDisplay.textContent = `${Number(gameState.me.bonusBalance || 0).toFixed(2)} ETB`;
      if (Array.isArray(gameState.me.daubed)) {
        localDaubs = new Set(gameState.me.daubed);
      }
    }

    if (prevRound !== gameState.roundNumber) {
      localDaubs = new Set(['2,2']);
      lastAnnouncedMinMissing = null;
      lastBallCount = 0;
      if (prevRound !== null) {
        showToast(`Round #${gameState.roundNumber} opened with 100 fresh Bingo cards!`, 'info');
      }
    }

    if (prevPhase !== gameState.phase && msg.eventType === 'ROUND_STARTED') {
      const drawSec = (gameState.config?.drawIntervalMs ?? 3000) / 1000;
      showToast(`Selection closed! Drawing a ball every ${drawSec} seconds!`, 'success');
    }

    const drawnCount = (gameState.drawnNumbers || []).length;
    if (msg.eventType === 'BALL_DRAWN' && drawnCount > lastBallCount) {
      lastBallCount = drawnCount;
      playSfx('ball');
      if (gameState.latestBall) {
        speakAmharicBall(gameState.latestBall.number);
      }
    }

    if (msg.eventType === 'WINNER_ANNOUNCED' && gameState.winner) {
      playSfx('bingo');
      speakAmharic('ቢንጎ! አሸናፊ ተገኝቷል!', 'Bingo! Ashenafi tegegntual!');
      launchConfetti();
    }

    if (msg.eventType === 'BINGO_REJECTED' && msg.detail) {
      if (!gameState.me || msg.detail.playerId !== gameState.me.id) {
        showToast(`${msg.detail.playerName} called BINGO — invalid! Game continues.`, 'info');
      }
    }

    if (autoDaub && gameState.phase === 'PLAYING' && gameState.me?.cardId) {
      applyAutoDaub();
    }

    renderAll();
  }

  function applyAutoDaub() {
    if (!gameState?.me?.cardId) return;
    const card = cachedCards[gameState.me.cardId - 1];
    if (!card) return;
    const drawnSet = new Set(gameState.drawnNumbers || []);

    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        const val = card.grid[r][c];
        const key = `${r},${c}`;
        if ((val === 'FREE' || drawnSet.has(val)) && !localDaubs.has(key)) {
          localDaubs.add(key);
          send({ type: 'TOGGLE_DAUB', row: r, col: c });
        }
      }
    }
  }

  function renderAll() {
    if (!gameState) return;

    els.roundNumber.textContent = `#${gameState.roundNumber}`;
    els.phaseBadge.textContent = gameState.phase;
    els.phaseBadge.className = `phase-badge phase-${gameState.phase}`;

    renderPotStrip();

    const isSelection = gameState.phase === 'WAITING' || gameState.phase === 'SELECTING';
    els.selectionView.classList.toggle('hidden', !isSelection);
    els.playView.classList.toggle('hidden', isSelection);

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
    const pot = gameState.pot || { entryFee: 10, playerCount: 0, totalIncome: 0, winnerPrize: 0, houseCut: 0 };
    const minPlayers = cfg.minPlayers ?? 2;
    const housePct = Math.round((cfg.houseFeeRate ?? 0.1) * 100);
    const winPct = 100 - housePct;

    const subtitleEl = document.querySelector('.subtitle');
    if (subtitleEl) {
      subtitleEl.textContent = `${cfg.cardCount ?? 100} Cards • ${pot.entryFee} ETB Entry • Winner Takes ${winPct}% • Single-Round Arena`;
    }

    const prizeLabel = els.potPrize.previousElementSibling;
    const houseLabel = els.potHouse.previousElementSibling;
    if (prizeLabel) prizeLabel.textContent = `🏆 Winner Takes (${winPct}%)`;
    if (houseLabel) houseLabel.textContent = `House Cut (${housePct}%)`;

    els.potEntryFee.textContent = `${pot.entryFee} ETB`;
    els.potPlayers.textContent = `${pot.playerCount} (${minPlayers} min)`;
    els.potIncome.textContent = `${pot.totalIncome.toFixed(2)} ETB`;
    els.potPrize.textContent = `${pot.winnerPrize.toFixed(2)} ETB`;
    els.potHouse.textContent = `${pot.houseCut.toFixed(2)} ETB`;
  }

  function renderSelectionView() {
    const cfg = gameState.config || {};
    const myCardId = gameState.me?.cardId || null;
    const claimedCount = Object.keys(gameState.claims || {}).length;
    const minPlayers = cfg.minPlayers ?? 2;
    const entryFee = cfg.entryFee ?? 10;
    const waitSec = Math.round((cfg.selectionDurationMs ?? 60_000) / 1000);
    els.cardsClaimedCount.textContent = `${claimedCount} / ${cachedCards.length} claimed`;

    if (gameState.phase === 'WAITING') {
      els.selectionHeading.textContent = `Waiting for Players (${claimedCount} / ${minPlayers} min ready)`;
      els.selectionSubtext.textContent =
        `Pick any card for ${entryFee} ETB. ${waitSec}s countdown starts once at least ${minPlayers} players are in.`;
    } else {
      els.selectionHeading.textContent = `${waitSec}-Second Card Selection Active`;
      els.selectionSubtext.textContent =
        `Click any available card to claim (${entryFee} ETB) or switch before the countdown hits zero.`;
    }

    if (myCardId) {
      els.mySelectedSummary.textContent = `Card #${myCardId} Locked In (${entryFee} ETB)`;
      els.mySelectedSummary.classList.remove('empty');
      els.releaseCardBtn.disabled = false;
    } else {
      els.mySelectedSummary.textContent = `No card selected (${entryFee} ETB entry)`;
      els.mySelectedSummary.classList.add('empty');
      els.releaseCardBtn.disabled = true;
    }

    renderCardsGrid();
  }

  function renderCardsGrid() {
    const searchNum = Number(els.cardSearchInput.value);
    const availableOnly = els.availableOnlyCheckbox.checked;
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
      cardEl.className = `card-index-btn${isMine ? ' claimed-mine' : ''}${isOther ? ' claimed-other' : ''}`;

      const numSpan = document.createElement('span');
      numSpan.className = 'card-index-num';
      numSpan.textContent = String(card.id);

      const statusSpan = document.createElement('span');
      statusSpan.className = 'card-index-status';
      statusSpan.textContent = isMine ? 'Yours' : isOther ? claim.playerName : 'Free';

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
    previewingCardId = cardId;
    renderCardPreviewModal();
    els.cardPreviewModal.classList.remove('hidden');
  }

  function closeCardPreview() {
    previewingCardId = null;
    els.cardPreviewModal.classList.add('hidden');
  }

  function renderCardPreviewModal() {
    if (!previewingCardId || !gameState) return;
    const card = cachedCards[previewingCardId - 1];
    if (!card) return;

    const myId = gameState.me?.id || null;
    const claim = (gameState.claims || {})[card.id];
    const isMine = claim && myId && claim.playerId === myId;
    const isOther = claim && !isMine;
    const entryFee = gameState.config?.entryFee ?? 10;
    const totalBal = gameState.me?.totalBalance ?? ((gameState.me?.balance || 0) + (gameState.me?.bonusBalance || 0));
    const hasInsufficientFunds = !gameState.me?.cardId && totalBal < entryFee;

    els.previewCardTitle.textContent = `Card #${card.id}`;
    els.previewCardStatus.textContent = isMine
      ? 'Your Current Card'
      : isOther
      ? `Claimed by ${claim.playerName}`
      : hasInsufficientFunds
      ? 'Insufficient Balance'
      : 'Available';

    els.previewCardSubtext.textContent = isMine
      ? 'This card is currently locked in for you.'
      : isOther
      ? 'This card is already taken by another player. Go back to pick another card.'
      : hasInsufficientFunds
      ? `You need ${entryFee} ETB to join (current total: ${totalBal.toFixed(2)} ETB). Deposit via the Telegram bot to play.`
      : gameState.me?.cardId
      ? 'Switch to this card at no extra fee and return to the waiting area.'
      : `Select this card (${entryFee} ETB entry) and return to the waiting area.`;

    els.previewSelectBtn.disabled = Boolean(isOther || isMine || hasInsufficientFunds);
    els.previewSelectBtn.textContent = isMine
      ? 'Already Selected'
      : isOther
      ? 'Unavailable'
      : hasInsufficientFunds
      ? `Need ${entryFee} ETB`
      : 'Select This Card';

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
        cell.className = `large-cell${val === 'FREE' ? ' free' : ''}`;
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

    els.drawCountText.textContent = `${drawn.length} / 75 Drawn`;

    if (latest) {
      const colIdx = getBallColIndex(latest.number);
      els.currentBall.className = `hero-ball ${BALL_CLASSES[colIdx]} pop`;
      els.currentBall.innerHTML = `
        <span class="ball-letter">${LETTERS[colIdx]}</span>
        <span class="ball-num">${latest.number}</span>
      `;
      if (window.AmharicBingo) {
        const call = window.AmharicBingo.formatAmharicCall(latest.number);
        els.amharicCallText.textContent = `${call.amharicText} (${call.phoneticText})`;
      }
    } else {
      els.currentBall.className = 'hero-ball empty';
      els.currentBall.innerHTML = `<span class="ball-letter">–</span><span class="ball-num">--</span>`;
      els.amharicCallText.textContent = 'ቁጥር በመጠበቅ ላይ...';
    }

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
      els.myCardContainer.classList.add('hidden');
      els.spectatorNotice.classList.remove('hidden');
      return;
    }

    els.myCardContainer.classList.remove('hidden');
    els.spectatorNotice.classList.add('hidden');
    els.myCardTitle.textContent = `Your Card #${myCardId}`;

    const card = cachedCards[myCardId - 1];
    if (!card) return;

    const drawnSet = new Set(gameState.drawnNumbers || []);
    const minMissing = gameState.phase === 'PLAYING' ? getCardMinMissing(card, gameState.drawnNumbers) : 5;

    if (gameState.phase === 'PLAYING' && minMissing === 0) {
      els.proximityBadge.textContent = 'BINGO READY! ⚡';
      els.proximityBadge.className = 'proximity-badge ready';
      els.myCardContainer.classList.add('bingo-ready');
      els.myCardContainer.classList.remove('one-away');
      els.claimBingoBtn.classList.add('ready-pulse');
    } else if (gameState.phase === 'PLAYING' && minMissing === 1) {
      els.proximityBadge.textContent = '1 AWAY! 🔥';
      els.proximityBadge.className = 'proximity-badge';
      els.myCardContainer.classList.add('one-away');
      els.myCardContainer.classList.remove('bingo-ready');
      els.claimBingoBtn.classList.remove('ready-pulse');
      if (lastAnnouncedMinMissing !== 1) {
        lastAnnouncedMinMissing = 1;
        playSfx('oneAway');
      }
    } else {
      els.proximityBadge.classList.add('hidden');
      els.myCardContainer.classList.remove('one-away', 'bingo-ready');
      els.claimBingoBtn.classList.remove('ready-pulse');
    }

    const winningCellSet = new Set();
    if (gameState.winner && gameState.winner.cardId === myCardId) {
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
        const isMatchable = !isFree && !isDaubed && drawnSet.has(val) && gameState.phase === 'PLAYING';
        const isWinning = winningCellSet.has(key);

        const cell = document.createElement('button');
        cell.type = 'button';
        cell.className = `large-cell${isFree ? ' free' : ''}${isDaubed ? ' daubed' : ''}${isMatchable ? ' matchable' : ''}${isWinning ? ' winning-cell' : ''}`;
        cell.textContent = val;
        cell.disabled = gameState.phase !== 'PLAYING' || isFree;

        cell.addEventListener('click', () => {
          if (localDaubs.has(key)) {
            localDaubs.delete(key);
          } else {
            localDaubs.add(key);
            playSfx('daub');
          }
          send({ type: 'TOGGLE_DAUB', row: r, col: c });
          renderMyCard();
        });

        els.myBingoGrid.appendChild(cell);
      }
    }

    els.claimBingoBtn.disabled = gameState.phase !== 'PLAYING';
  }

  function renderMasterBoard() {
    const drawnSet = new Set(gameState.drawnNumbers || []);
    const latestNum = gameState.latestBall?.number ?? null;

    els.masterBoard.innerHTML = '';

    for (let rowIdx = 0; rowIdx < 5; rowIdx++) {
      const rowEl = document.createElement('div');
      rowEl.className = 'master-row';

      const letterEl = document.createElement('div');
      letterEl.className = `master-letter ${BALL_CLASSES[rowIdx]}`;
      letterEl.textContent = LETTERS[rowIdx];
      rowEl.appendChild(letterEl);

      const start = rowIdx * 15 + 1;
      for (let n = start; n < start + 15; n++) {
        const numEl = document.createElement('div');
        const isDrawn = drawnSet.has(n);
        const isLatest = n === latestNum;
        numEl.className = `master-num${isDrawn ? ' drawn' : ''}${isLatest ? ' latest' : ''}`;
        numEl.textContent = n;
        rowEl.appendChild(numEl);
      }

      els.masterBoard.appendChild(rowEl);
    }
  }

  function renderWinnerBanner() {
    if (gameState.phase !== 'FINISHED') {
      els.winnerBanner.classList.add('hidden');
      return;
    }

    els.winnerBanner.classList.remove('hidden');

    if (gameState.winner) {
      const w = gameState.winner;
      const housePct = Math.round((gameState.config?.houseFeeRate ?? 0.1) * 100);
      els.winnerTag.textContent = 'SERVER VALIDATED WINNER';
      els.winnerTitle.textContent = `🏆 ${w.playerName} Wins ${w.prize.toFixed(2)} ETB!`;
      els.winnerDetails.textContent =
        `Card #${w.cardId} verified (${w.winningLine}) after ${w.drawnCount} balls. Round pot: ${w.totalIncome.toFixed(2)} ETB • House ${housePct}%: ${w.houseCut.toFixed(2)} ETB.`;

      const winSet = new Set((w.winningCells || []).map(([r, c]) => `${r},${c}`));
      const table = document.createElement('div');
      table.className = 'mini-bingo-table';

      for (const letter of LETTERS) {
        const lh = document.createElement('div');
        lh.className = 'mini-head-cell';
        lh.textContent = letter;
        table.appendChild(lh);
      }

      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 5; c++) {
          const val = w.card.grid[r][c];
          const cell = document.createElement('div');
          const isWinCell = winSet.has(`${r},${c}`);
          cell.className = `mini-cell${val === 'FREE' ? ' free' : ''}`;
          if (isWinCell) {
            cell.style.background = '#fcf6ba';
            cell.style.color = '#161105';
            cell.style.fontWeight = '900';
          }
          cell.textContent = val;
          table.appendChild(cell);
        }
      }

      els.winnerCardPreview.innerHTML = `<div class="mini-card-head"><span>Winning Card #${w.cardId}</span></div>`;
      els.winnerCardPreview.appendChild(table);
      els.winnerCardPreview.classList.remove('hidden');
    } else {
      els.winnerTag.textContent = 'ROUND COMPLETE';
      els.winnerTitle.textContent = 'No Winner This Round';
      els.winnerDetails.textContent = gameState.finishReason || 'Entry fees refunded.';
      els.winnerCardPreview.classList.add('hidden');
    }
  }

  function renderSidebar() {
    const players = gameState.players || [];
    const myId = gameState.me?.id || null;

    els.playerCountBadge.textContent = players.length;
    els.playersList.innerHTML = '';

    for (const p of players) {
      const li = document.createElement('li');
      li.className = 'player-row';

      const nameSpan = document.createElement('span');
      nameSpan.textContent = `${p.name}${p.id === myId ? ' (You)' : ''}${p.connected ? '' : ' • offline'}`;

      const badge = document.createElement('span');
      badge.className = `player-card-badge${p.cardId ? '' : ' none'}`;
      badge.textContent = p.cardId ? `Card #${p.cardId}` : 'Spectating';

      li.appendChild(nameSpan);
      li.appendChild(badge);
      els.playersList.appendChild(li);
    }

    els.activityFeed.innerHTML = '';
    for (const item of gameState.activityLog || []) {
      const li = document.createElement('li');
      li.className = `activity-item ${item.kind || 'info'}`;
      li.textContent = item.message;
      els.activityFeed.appendChild(li);
    }
  }

  function updateCountdowns() {
    if (!gameState) return;
    const nowServer = Date.now() + serverTimeOffset;

    if (gameState.phase === 'WAITING') {
      els.timerLabel.textContent = 'Selection';
      els.timerValue.textContent = formatMmSs(gameState.config.selectionDurationMs);
      els.timerPill.classList.remove('urgent');
      els.selectionProgressBar.style.width = '100%';
      return;
    }

    if (gameState.phase === 'SELECTING' && gameState.timers.selectionEndsAt) {
      const remaining = Math.max(0, gameState.timers.selectionEndsAt - nowServer);
      const pct = Math.min(100, (remaining / gameState.config.selectionDurationMs) * 100);
      els.timerLabel.textContent = 'Starts In';
      els.timerValue.textContent = formatMmSs(remaining);
      els.timerPill.classList.toggle('urgent', remaining <= 15_000);
      els.selectionProgressBar.style.width = `${pct}%`;
      return;
    }

    if (gameState.phase === 'PLAYING') {
      els.timerPill.classList.remove('urgent');
      els.timerLabel.textContent = 'Next Ball';
      if (gameState.timers.nextDrawAt) {
        const remaining = Math.max(0, gameState.timers.nextDrawAt - nowServer);
        const ratio = Math.min(1, Math.max(0, (gameState.config.drawIntervalMs - remaining) / gameState.config.drawIntervalMs));
        const sec = (remaining / 1000).toFixed(1);
        els.timerValue.textContent = `${sec}s`;
        els.nextBallCountdown.textContent = `Next ball in ${sec}s`;
        els.drawProgressBar.style.width = `${ratio * 100}%`;
        els.ringProgress.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - ratio));
      } else {
        els.timerValue.textContent = '0.0s';
        els.nextBallCountdown.textContent = 'Final ball window';
        els.drawProgressBar.style.width = '100%';
        els.ringProgress.style.strokeDashoffset = '0';
      }
      return;
    }

    if (gameState.phase === 'FINISHED' && gameState.timers.resetAt) {
      els.timerPill.classList.remove('urgent');
      const remaining = Math.max(0, gameState.timers.resetAt - nowServer);
      const sec = Math.max(0, Math.ceil(remaining / 1000));
      els.timerLabel.textContent = 'Next Round';
      els.timerValue.textContent = `${sec}s`;
      els.nextRoundNote.textContent = `Next round starts in ${sec}s with 100 new cards...`;
    }
  }

  // Events
  els.soundToggleBtn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    els.soundToggleBtn.textContent = soundEnabled ? '🔊 Sound' : '🔇 Muted';
  });

  els.voiceToggleBtn.addEventListener('click', () => {
    voiceEnabled = !voiceEnabled;
    els.voiceToggleBtn.textContent = voiceEnabled ? '🗣️ አማርኛ' : '🔇 Voice Off';
    if (!voiceEnabled && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  });

  els.tabRegister.addEventListener('click', () => setAuthMode('register'));
  els.tabLogin.addEventListener('click', () => setAuthMode('login'));

  els.authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.authError.classList.add('hidden');
    const username = els.authUsername.value.trim();
    const password = els.authPassword.value;

    const endpoint = authMode === 'register' ? '/api/register' : '/api/login';
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        els.authError.textContent = data.reason || 'Authentication failed.';
        els.authError.classList.remove('hidden');
        return;
      }

      sessionStorage.setItem('bingo_auth_token', data.token);
      els.authModal.classList.add('hidden');
      send({ type: 'JOIN', token: data.token });
      showToast(
        authMode === 'register'
          ? `Welcome ${data.user.username}! Unwithdrawable bonus: ${data.user.bonusBalance.toFixed(2)} ETB.`
          : `Welcome back ${data.user.username}!`,
        'success'
      );
    } catch {
      els.authError.textContent = 'Network error. Please try again.';
      els.authError.classList.remove('hidden');
    }
  });

  els.logoutBtn.addEventListener('click', () => {
    sessionStorage.removeItem('bingo_auth_token');
    location.reload();
  });

  els.randomCardBtn.addEventListener('click', () => {
    if (!gameState) return;
    const claims = gameState.claims || {};
    const available = cachedCards.filter((c) => !claims[c.id]);
    if (available.length === 0) {
      showToast('All 100 cards are currently claimed!', 'error');
      return;
    }
    const pick = available[Math.floor(Math.random() * available.length)];
    send({ type: 'SELECT_CARD', cardId: pick.id });
  });

  els.releaseCardBtn.addEventListener('click', () => {
    send({ type: 'RELEASE_CARD' });
  });

  els.cardSearchInput.addEventListener('input', renderCardsGrid);
  els.availableOnlyCheckbox.addEventListener('change', renderCardsGrid);

  els.autoDaubCheckbox.addEventListener('change', (e) => {
    autoDaub = e.target.checked;
    if (autoDaub && gameState?.phase === 'PLAYING') {
      applyAutoDaub();
      renderMyCard();
    }
  });

  els.previewBackBtn.addEventListener('click', () => {
    closeCardPreview();
  });

  els.previewSelectBtn.addEventListener('click', () => {
    if (!previewingCardId) return;
    send({ type: 'SELECT_CARD', cardId: previewingCardId });
    closeCardPreview();
  });

  els.cardPreviewModal.addEventListener('click', (e) => {
    if (e.target === els.cardPreviewModal) {
      closeCardPreview();
    }
  });

  els.claimBingoBtn.addEventListener('click', () => {
    send({ type: 'CLAIM_BINGO' });
  });

  setInterval(updateCountdowns, 150);
  connectWebSocket();
})();
