const COLUMNS = [
  { letter: 'B', min: 1, max: 15 },
  { letter: 'I', min: 16, max: 30 },
  { letter: 'N', min: 31, max: 45 },
  { letter: 'G', min: 46, max: 60 },
  { letter: 'O', min: 61, max: 75 }
];

/**
 * Fisher-Yates shuffle returning a new shuffled array.
 */
function shuffle(array) {
  const copy = array.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Generates a single standard 5x5 75-ball Bingo card.
 * Grid is indexed as grid[row][col] (5 rows x 5 columns).
 * Center cell [2][2] is 'FREE'.
 */
function generateCard(id) {
  const columnValues = COLUMNS.map((col) => {
    const pool = [];
    for (let n = col.min; n <= col.max; n++) {
      pool.push(n);
    }
    return shuffle(pool).slice(0, 5);
  });

  const grid = Array.from({ length: 5 }, (_, row) =>
    Array.from({ length: 5 }, (_, col) => {
      if (row === 2 && col === 2) {
        return 'FREE';
      }
      return columnValues[col][row];
    })
  );

  return { id, grid };
}

/**
 * Canonical string key for a card grid to guarantee uniqueness among generated cards.
 */
function cardSignature(grid) {
  return grid.flat().join(',');
}

/**
 * Generates `count` unique 5x5 Bingo cards with IDs 1..count.
 */
function generateCards(count = 100) {
  const cards = [];
  const seen = new Set();
  let id = 1;

  while (cards.length < count) {
    const card = generateCard(id);
    const sig = cardSignature(card.grid);
    if (!seen.has(sig)) {
      seen.add(sig);
      cards.push(card);
      id++;
    }
  }

  return cards;
}

/**
 * Formats a drawn ball number (1..75) as "B-1", "I-16", etc.
 */
function formatBall(num) {
  if (num >= 1 && num <= 15) return `B-${num}`;
  if (num >= 16 && num <= 30) return `I-${num}`;
  if (num >= 31 && num <= 45) return `N-${num}`;
  if (num >= 46 && num <= 60) return `G-${num}`;
  if (num >= 61 && num <= 75) return `O-${num}`;
  throw new Error(`Invalid ball number: ${num}`);
}

/**
 * Validates whether a card has at least one complete Bingo line
 * (any of 5 rows, 5 columns, or 2 diagonals) using only numbers in `drawnNumbers`.
 * The center 'FREE' cell [2][2] is always considered matched.
 */
function validateBingo(card, drawnNumbers) {
  if (!card || !Array.isArray(card.grid) || card.grid.length !== 5) {
    return { valid: false, winningLine: null, winningCells: null };
  }

  const drawnSet = drawnNumbers instanceof Set ? drawnNumbers : new Set(drawnNumbers);

  const isCellMatched = (r, c) => {
    const val = card.grid[r][c];
    return val === 'FREE' || drawnSet.has(val);
  };

  // Check 5 rows
  for (let r = 0; r < 5; r++) {
    const cells = [];
    let allMatched = true;
    for (let c = 0; c < 5; c++) {
      if (!isCellMatched(r, c)) {
        allMatched = false;
        break;
      }
      cells.push([r, c]);
    }
    if (allMatched) {
      return { valid: true, winningLine: `Row ${r + 1}`, winningCells: cells };
    }
  }

  // Check 5 columns
  for (let c = 0; c < 5; c++) {
    const cells = [];
    let allMatched = true;
    for (let r = 0; r < 5; r++) {
      if (!isCellMatched(r, c)) {
        allMatched = false;
        break;
      }
      cells.push([r, c]);
    }
    if (allMatched) {
      return { valid: true, winningLine: `Column ${COLUMNS[c].letter}`, winningCells: cells };
    }
  }

  // Check main diagonal (top-left to bottom-right)
  const mainDiag = [];
  let mainOk = true;
  for (let i = 0; i < 5; i++) {
    if (!isCellMatched(i, i)) {
      mainOk = false;
      break;
    }
    mainDiag.push([i, i]);
  }
  if (mainOk) {
    return { valid: true, winningLine: 'Diagonal (TL-BR)', winningCells: mainDiag };
  }

  // Check anti-diagonal (top-right to bottom-left)
  const antiDiag = [];
  let antiOk = true;
  for (let i = 0; i < 5; i++) {
    if (!isCellMatched(i, 4 - i)) {
      antiOk = false;
      break;
    }
    antiDiag.push([i, 4 - i]);
  }
  if (antiOk) {
    return { valid: true, winningLine: 'Diagonal (TR-BL)', winningCells: antiDiag };
  }

  return { valid: false, winningLine: null, winningCells: null };
}

module.exports = {
  COLUMNS,
  shuffle,
  generateCard,
  generateCards,
  formatBall,
  validateBingo
};
