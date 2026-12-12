(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AmharicBingo = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const ONES = [
    '',
    'አንድ',
    'ሁለት',
    'ሦስት',
    'አራት',
    'አምስት',
    'ስድስት',
    'ሰባት',
    'ስምንት',
    'ዘጠኝ'
  ];

  const ONES_PHONETIC = [
    '',
    'and',
    'hulett',
    'sost',
    'arat',
    'ammist',
    'siddist',
    'sebat',
    'simmint',
    'zetegn'
  ];

  const TEENS = [
    'አስር',
    'አስራ አንድ',
    'አስራ ሁለት',
    'አስራ ሦስት',
    'አስራ አራት',
    'አስራ አምስት',
    'አስራ ስድስት',
    'አስራ ሰባት',
    'አስራ ስምንት',
    'አስራ ዘጠኝ'
  ];

  const TEENS_PHONETIC = [
    'asir',
    'asra and',
    'asra hulett',
    'asra sost',
    'asra arat',
    'asra ammist',
    'asra siddist',
    'asra sebat',
    'asra simmint',
    'asra zetegn'
  ];

  const TENS = {
    2: 'ሀያ',
    3: 'ሰላሳ',
    4: 'አርባ',
    5: 'ሀምሳ',
    6: 'ስልሳ',
    7: 'ሰባ'
  };

  const TENS_PHONETIC = {
    2: 'haya',
    3: 'selasa',
    4: 'arba',
    5: 'hamsa',
    6: 'silsa',
    7: 'seba'
  };

  const LETTERS_AM = {
    B: 'ቢ',
    I: 'አይ',
    N: 'ኤን',
    G: 'ጂ',
    O: 'ኦ'
  };

  const LETTERS_PHONETIC = {
    B: 'Bee',
    I: 'Eye',
    N: 'En',
    G: 'Gee',
    O: 'Oh'
  };

  function getLetter(num) {
    if (num >= 1 && num <= 15) return 'B';
    if (num >= 16 && num <= 30) return 'I';
    if (num >= 31 && num <= 45) return 'N';
    if (num >= 46 && num <= 60) return 'G';
    if (num >= 61 && num <= 75) return 'O';
    throw new Error(`Invalid Bingo number: ${num}`);
  }

  function numberToAmharic(num) {
    if (!Number.isInteger(num) || num < 1 || num > 75) {
      throw new Error(`Number out of range (1-75): ${num}`);
    }
    if (num < 10) return ONES[num];
    if (num < 20) return TEENS[num - 10];
    const ten = Math.floor(num / 10);
    const one = num % 10;
    return one === 0 ? TENS[ten] : `${TENS[ten]} ${ONES[one]}`;
  }

  function numberToAmharicPhonetic(num) {
    if (!Number.isInteger(num) || num < 1 || num > 75) {
      throw new Error(`Number out of range (1-75): ${num}`);
    }
    if (num < 10) return ONES_PHONETIC[num];
    if (num < 20) return TEENS_PHONETIC[num - 10];
    const ten = Math.floor(num / 10);
    const one = num % 10;
    return one === 0 ? TENS_PHONETIC[ten] : `${TENS_PHONETIC[ten]} ${ONES_PHONETIC[one]}`;
  }

  function formatAmharicCall(num) {
    const letter = getLetter(num);
    return {
      letter,
      amharicText: `${LETTERS_AM[letter]} ${numberToAmharic(num)}`,
      amharicNumber: numberToAmharic(num),
      phoneticText: `${LETTERS_PHONETIC[letter]}, ${numberToAmharicPhonetic(num)}`
    };
  }

  return {
    numberToAmharic,
    numberToAmharicPhonetic,
    formatAmharicCall
  };
});
