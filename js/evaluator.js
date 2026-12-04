/**
 * evaluator.js
 * 高速德州扑克 5~7 张牌力评估器 + 范围蒙特卡洛胜率(Equity)计算引擎
 * 完全本地离线运行，零外部依赖
 */
(function (global) {
  'use strict';

  const RANKS = '23456789TJQKA';
  const SUITS = 'shdc'; // ♠ ♥ ♦ ♣
  const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const HAND_CATEGORY_NAMES = [
    '高牌 (High Card)',
    '一对 (One Pair)',
    '两对 (Two Pair)',
    '三条 (Three of a Kind)',
    '顺子 (Straight)',
    '同花 (Flush)',
    '葫芦 (Full House)',
    '四条 (Four of a Kind)',
    '同花顺 (Straight Flush)'
  ];

  // 牌编码: 0..51 -> rank = card >> 2 (0=2 .. 12=A), suit = card & 3 (0=s,1=h,2=d,3=c)
  function makeCard(rank, suit) {
    return (rank << 2) | suit;
  }

  function parseCard(str) {
    const r = RANKS.indexOf(str[0].toUpperCase());
    const s = SUITS.indexOf(str[1].toLowerCase());
    if (r < 0 || s < 0) throw new Error('Invalid card: ' + str);
    return makeCard(r, s);
  }

  function cardToString(card) {
    return RANKS[card >> 2] + SUITS[card & 3];
  }

  function cardToDisplay(card) {
    const r = RANKS[card >> 2];
    const s = SUITS[card & 3];
    return (r === 'T' ? '10' : r) + SUIT_SYMBOLS[s];
  }

  function cardRank(card) {
    return card >> 2;
  }

  function cardSuit(card) {
    return card & 3;
  }

  // 预计算 13-bit 掩码对应的顺子最高牌 (0..8191)
  // 若存在顺子，返回最高点数的 rank (3=5high轮顺 .. 12=Ahigh皇家顺)，否则返回 -1
  const STRAIGHT_TABLE = new Int8Array(8192);
  STRAIGHT_TABLE.fill(-1);
  (function initStraightTable() {
    const straightMasks = [
      { mask: 0b1000000001111, high: 3 },  // A-2-3-4-5 (5-high wheel)
      { mask: 0b0000000011111, high: 4 },  // 6-high
      { mask: 0b0000000111110, high: 5 },  // 7-high
      { mask: 0b0000001111100, high: 6 },  // 8-high
      { mask: 0b0000011111000, high: 7 },  // 9-high
      { mask: 0b0000111110000, high: 8 },  // T-high
      { mask: 0b0001111100000, high: 9 },  // J-high
      { mask: 0b0011111000000, high: 10 }, // Q-high
      { mask: 0b0111110000000, high: 11 }, // K-high
      { mask: 0b1111100000000, high: 12 }  // A-high
    ];
    for (let m = 0; m < 8192; m++) {
      for (let i = straightMasks.length - 1; i >= 0; i--) {
        if ((m & straightMasks[i].mask) === straightMasks[i].mask) {
          STRAIGHT_TABLE[m] = straightMasks[i].high;
          break;
        }
      }
    }
  })();

  // 预计算 13-bit 掩码中前 5 大单张点数的打包分数
  const TOP5_SCORE = new Int32Array(8192);
  const POPCOUNT = new Uint8Array(8192);
  (function initBitTables() {
    for (let m = 0; m < 8192; m++) {
      let cnt = 0;
      let score = 0;
      let picked = 0;
      for (let r = 12; r >= 0; r--) {
        if ((m >> r) & 1) {
          cnt++;
          if (picked < 5) {
            score = (score << 4) | r;
            picked++;
          }
        }
      }
      POPCOUNT[m] = cnt;
      TOP5_SCORE[m] = score;
    }
  })();

  /**
   * 评估 5~7 张牌的精确牌力整数分值
   * 分值结构: (category << 20) | tiebreaker
   * category: 0=高牌, 1=一对, 2=两对, 3=三条, 4=顺子, 5=同花, 6=葫芦, 7=四条, 8=同花顺
   */
  const rankCountsBuf = new Uint8Array(13);
  const suitMasksBuf = new Uint16Array(4);
  const suitCountsBuf = new Uint8Array(4);

  function evaluateCards(cards) {
    const n = cards.length;
    rankCountsBuf.fill(0);
    suitMasksBuf.fill(0);
    suitCountsBuf.fill(0);

    let allRankMask = 0;
    for (let i = 0; i < n; i++) {
      const c = cards[i];
      const r = c >> 2;
      const s = c & 3;
      rankCountsBuf[r]++;
      const bit = 1 << r;
      allRankMask |= bit;
      suitMasksBuf[s] |= bit;
      suitCountsBuf[s]++;
    }

    // 1. 检查同花 & 同花顺
    let flushSuit = -1;
    for (let s = 0; s < 4; s++) {
      if (suitCountsBuf[s] >= 5) {
        flushSuit = s;
        break;
      }
    }
    if (flushSuit !== -1) {
      const fMask = suitMasksBuf[flushSuit];
      const sfHigh = STRAIGHT_TABLE[fMask];
      if (sfHigh !== -1) {
        return (8 << 20) | sfHigh; // 同花顺
      }
      return (5 << 20) | TOP5_SCORE[fMask]; // 同花
    }

    // 2. 统计四条、三条、对子、单张
    let quad = -1;
    let trip1 = -1, trip2 = -1;
    let pair1 = -1, pair2 = -1;

    for (let r = 12; r >= 0; r--) {
      const cnt = rankCountsBuf[r];
      if (cnt === 4) {
        quad = r;
      } else if (cnt === 3) {
        if (trip1 === -1) trip1 = r;
        else trip2 = r;
      } else if (cnt === 2) {
        if (pair1 === -1) pair1 = r;
        else if (pair2 === -1) pair2 = r;
      }
    }

    // 四条
    if (quad !== -1) {
      let kicker = -1;
      for (let r = 12; r >= 0; r--) {
        if (r !== quad && rankCountsBuf[r] > 0) {
          kicker = r;
          break;
        }
      }
      return (7 << 20) | (quad << 4) | kicker;
    }

    // 葫芦 (两个三条，或一个三条+至少一个对子)
    if (trip1 !== -1 && (trip2 !== -1 || pair1 !== -1)) {
      const fullPair = trip2 !== -1 ? Math.max(trip2, pair1) : pair1;
      return (6 << 20) | (trip1 << 4) | fullPair;
    }

    // 顺子
    const stHigh = STRAIGHT_TABLE[allRankMask];
    if (stHigh !== -1) {
      return (4 << 20) | stHigh;
    }

    // 三条
    if (trip1 !== -1) {
      let kickers = 0, kCnt = 0;
      for (let r = 12; r >= 0; r--) {
        if (r !== trip1 && rankCountsBuf[r] > 0) {
          kickers = (kickers << 4) | r;
          if (++kCnt === 2) break;
        }
      }
      return (3 << 20) | (trip1 << 8) | kickers;
    }

    // 两对
    if (pair1 !== -1 && pair2 !== -1) {
      let kicker = 0;
      for (let r = 12; r >= 0; r--) {
        if (r !== pair1 && r !== pair2 && rankCountsBuf[r] > 0) {
          kicker = r;
          break;
        }
      }
      return (2 << 20) | (pair1 << 8) | (pair2 << 4) | kicker;
    }

    // 一对
    if (pair1 !== -1) {
      let kickers = 0, kCnt = 0;
      for (let r = 12; r >= 0; r--) {
        if (r !== pair1 && rankCountsBuf[r] > 0) {
          kickers = (kickers << 4) | r;
          if (++kCnt === 3) break;
        }
      }
      return (1 << 20) | (pair1 << 12) | kickers;
    }

    // 高牌
    return TOP5_SCORE[allRankMask];
  }

  function getCategory(score) {
    return score >>> 20;
  }

  function getCategoryName(score) {
    return HAND_CATEGORY_NAMES[score >>> 20] || '未知';
  }

  /**
   * 将两张底牌转换为标准 169 起手牌符号 (如 'AKs', 'QJo', '88')
   */
  function holeCardsToComboKey(c1, c2) {
    let r1 = c1 >> 2, s1 = c1 & 3;
    let r2 = c2 >> 2, s2 = c2 & 3;
    if (r1 < r2) {
      const tr = r1; r1 = r2; r2 = tr;
      const ts = s1; s1 = s2; s2 = ts;
    }
    if (r1 === r2) return RANKS[r1] + RANKS[r2];
    return RANKS[r1] + RANKS[r2] + (s1 === s2 ? 's' : 'o');
  }

  /**
   * 展开 169 符号为所有具体的两张牌组合 [c1, c2]
   */
  const COMBO_LOOKUP = {};
  const ALL_169_KEYS = [];
  (function initCombos() {
    for (let i = 12; i >= 0; i--) {
      for (let j = 12; j >= 0; j--) {
        let key;
        if (i === j) key = RANKS[i] + RANKS[j];
        else if (i > j) key = RANKS[i] + RANKS[j] + 's';
        else key = RANKS[j] + RANKS[i] + 'o';
        ALL_169_KEYS.push(key);
        COMBO_LOOKUP[key] = [];
      }
    }
    for (let c1 = 0; c1 < 52; c1++) {
      for (let c2 = c1 + 1; c2 < 52; c2++) {
        const key = holeCardsToComboKey(c1, c2);
        COMBO_LOOKUP[key].push([c1, c2]);
      }
    }
  })();

  /**
   * 蒙特卡洛计算 Hero 手牌面对对手加权范围 (rangeWeights: { 'AKs': 1.0, '88': 0.5, ... }) 的胜率 Equity
   * 若未传入 rangeWeights，则默认面对随机范围或宽泛范围
   */
  function estimateEquityVsRange(heroCards, boardCards, rangeWeights, iterations) {
    iterations = iterations || 900;
    const deadMask = new Uint8Array(52);
    deadMask[heroCards[0]] = 1;
    deadMask[heroCards[1]] = 1;
    for (let i = 0; i < boardCards.length; i++) {
      deadMask[boardCards[i]] = 1;
    }

    // 收集对手可用底牌组合及累积权重
    const villainCombos = [];
    const cumWeights = [];
    let totalWeight = 0;

    if (rangeWeights && Object.keys(rangeWeights).length > 0) {
      for (const key in rangeWeights) {
        const w = rangeWeights[key];
        if (!w || w <= 0) continue;
        const pairs = COMBO_LOOKUP[key];
        if (!pairs) continue;
        for (let i = 0; i < pairs.length; i++) {
          const a = pairs[i][0], b = pairs[i][1];
          if (deadMask[a] || deadMask[b]) continue;
          totalWeight += w;
          villainCombos.push(pairs[i]);
          cumWeights.push(totalWeight);
        }
      }
    }

    // 若对手范围为空或被完全阻断，回退到全部可用两张牌
    if (villainCombos.length === 0) {
      for (let a = 0; a < 52; a++) {
        if (deadMask[a]) continue;
        for (let b = a + 1; b < 52; b++) {
          if (deadMask[b]) continue;
          totalWeight += 1;
          villainCombos.push([a, b]);
          cumWeights.push(totalWeight);
        }
      }
    }

    const deck = [];
    for (let c = 0; c < 52; c++) {
      if (!deadMask[c]) deck.push(c);
    }

    const neededBoard = 5 - boardCards.length;
    const hero7 = new Int32Array(7);
    const vil7 = new Int32Array(7);
    hero7[0] = heroCards[0];
    hero7[1] = heroCards[1];
    for (let i = 0; i < boardCards.length; i++) {
      hero7[2 + i] = boardCards[i];
      vil7[2 + i] = boardCards[i];
    }

    let wins = 0;
    let ties = 0;
    let validRuns = 0;

    for (let iter = 0; iter < iterations; iter++) {
      // 二分采样对手底牌组合
      const target = Math.random() * totalWeight;
      let lo = 0, hi = cumWeights.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cumWeights[mid] < target) lo = mid + 1;
        else hi = mid;
      }
      const vc = villainCombos[lo];
      const v0 = vc[0], v1 = vc[1];
      vil7[0] = v0;
      vil7[1] = v1;

      // 采样剩余公共牌
      let drawn = 0;
      const deckLen = deck.length;
      while (drawn < neededBoard) {
        const cand = deck[(Math.random() * deckLen) | 0];
        if (cand === v0 || cand === v1) continue;
        let dup = false;
        for (let k = 0; k < drawn; k++) {
          if (hero7[2 + boardCards.length + k] === cand) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        hero7[2 + boardCards.length + drawn] = cand;
        vil7[2 + boardCards.length + drawn] = cand;
        drawn++;
      }

      const hScore = evaluateCards(hero7);
      const vScore = evaluateCards(vil7);
      if (hScore > vScore) wins++;
      else if (hScore === vScore) ties++;
      validRuns++;
    }

    if (validRuns === 0) return 0.5;
    return (wins + 0.5 * ties) / validRuns;
  }

  /**
   * 分析手牌在当前牌面上的成牌强度、听牌类型与阻断牌特征
   */
  function analyzeHandFeatures(holeCards, boardCards) {
    const all = holeCards.concat(boardCards);
    const score = evaluateCards(all);
    const cat = getCategory(score);

    // 分析牌面湿润度与结构
    const boardSuitCounts = [0, 0, 0, 0];
    const boardRanks = [];
    for (let i = 0; i < boardCards.length; i++) {
      boardSuitCounts[boardCards[i] & 3]++;
      boardRanks.push(boardCards[i] >> 2);
    }
    boardRanks.sort((a, b) => b - a);

    const maxBoardSuit = Math.max(...boardSuitCounts);
    const isPairedBoard = new Set(boardRanks).size < boardRanks.length;

    // 检查 Hero 是否有同花听牌 / 坚果同花阻断牌
    let flushDraw = false;
    let nutFlushDraw = false;
    let nutFlushBlocker = false;
    for (let s = 0; s < 4; s++) {
      let heroSuitCnt = 0;
      let heroHasAceSuit = false;
      for (let i = 0; i < 2; i++) {
        if ((holeCards[i] & 3) === s) {
          heroSuitCnt++;
          if ((holeCards[i] >> 2) === 12) heroHasAceSuit = true;
        }
      }
      const totalSuit = heroSuitCnt + boardSuitCounts[s];
      if (boardCards.length < 5 && totalSuit === 4 && heroSuitCnt >= 1) {
        flushDraw = true;
        if (heroHasAceSuit) nutFlushDraw = true;
      }
      if (boardSuitCounts[s] >= 3 && heroHasAceSuit && totalSuit < 5) {
        nutFlushBlocker = true; // 牌面有3张同花，Hero持有A同花阻断对手坚果花
      }
    }

    // 检查顺子听牌 (OESD 两头顺 / Gutshot 卡顺)
    let outsToStraight = 0;
    if (boardCards.length >= 3 && boardCards.length < 5 && cat < 4) {
      const dead = new Set(all);
      const distinctStraightRanks = new Set();
      for (let r = 0; r < 13; r++) {
        // 找一张不构成同花干扰的虚拟牌测试能否成顺
        let testCard = -1;
        for (let s = 0; s < 4; s++) {
          const c = makeCard(r, s);
          if (!dead.has(c)) {
            testCard = c;
            break;
          }
        }
        if (testCard !== -1) {
          const nextCards = all.concat([testCard]);
          // 仅检测掩码顺子
          let mask = 0;
          for (let k = 0; k < nextCards.length; k++) mask |= (1 << (nextCards[k] >> 2));
          if (STRAIGHT_TABLE[mask] !== -1) {
            distinctStraightRanks.add(r);
          }
        }
      }
      outsToStraight = distinctStraightRanks.size * 4;
    }
    const oesd = outsToStraight >= 8;
    const gutshot = outsToStraight === 4;

    // 顶对/超对细分判断
    let pairType = 'none';
    if (boardCards.length >= 3 && cat === 1) {
      const r0 = holeCards[0] >> 2, r1 = holeCards[1] >> 2;
      const topBoard = boardRanks[0];
      if (r0 === r1 && r0 > topBoard) pairType = 'overpair';
      else if (r0 === topBoard || r1 === topBoard) {
        const kicker = r0 === topBoard ? r1 : r0;
        pairType = kicker >= 10 ? 'top_pair_good_kicker' : 'top_pair_weak_kicker';
      } else if (boardRanks.length >= 2 && (r0 === boardRanks[1] || r1 === boardRanks[1])) {
        pairType = 'second_pair';
      } else {
        pairType = 'under_or_bottom_pair';
      }
    }

    // 牌面湿润度评分 (0=极干燥 如 K72r, 1=高度动态湿润 如 JT9两色/单色)
    let wetness = 0.15;
    if (maxBoardSuit === 2) wetness += 0.22;
    else if (maxBoardSuit >= 3) wetness += 0.45;
    if (boardRanks.length >= 3) {
      const span3 = boardRanks[0] - boardRanks[boardRanks.length - 1];
      if (span3 <= 4) wetness += 0.30;
      else if (span3 <= 6) wetness += 0.15;
    }
    if (isPairedBoard) wetness -= 0.08;
    wetness = Math.max(0.05, Math.min(0.95, wetness));

    let boardTextureLabel = '干燥静态牌面';
    if (maxBoardSuit >= 3) boardTextureLabel = '单色/同花成牌高危面';
    else if (isPairedBoard && wetness < 0.35) boardTextureLabel = '公对干燥牌面';
    else if (wetness >= 0.6) boardTextureLabel = '高度湿润动态连张面';
    else if (wetness >= 0.35) boardTextureLabel = '中等协调牌面';

    return {
      score,
      category: cat,
      categoryName: getCategoryName(score),
      pairType,
      flushDraw,
      nutFlushDraw,
      nutFlushBlocker,
      oesd,
      gutshot,
      wetness,
      isPairedBoard,
      maxBoardSuit,
      highBoardRank: boardRanks[0] !== undefined ? boardRanks[0] : -1,
      boardTextureLabel
    };
  }

  global.PokerEvaluator = {
    RANKS,
    SUITS,
    SUIT_SYMBOLS,
    HAND_CATEGORY_NAMES,
    ALL_169_KEYS,
    COMBO_LOOKUP,
    makeCard,
    parseCard,
    cardToString,
    cardToDisplay,
    cardRank,
    cardSuit,
    holeCardsToComboKey,
    evaluateCards,
    getCategory,
    getCategoryName,
    estimateEquityVsRange,
    analyzeHandFeatures
  };
})(typeof window !== 'undefined' ? window : globalThis);
