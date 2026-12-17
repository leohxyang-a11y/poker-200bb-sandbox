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
    const boardRankCounts = new Uint8Array(13);
    const boardRanks = [];
    let boardRankMask = 0;
    for (let i = 0; i < boardCards.length; i++) {
      const br = boardCards[i] >> 2;
      boardSuitCounts[boardCards[i] & 3]++;
      boardRankCounts[br]++;
      boardRanks.push(br);
      boardRankMask |= (1 << br);
    }
    boardRanks.sort((a, b) => b - a);

    let boardMaxRankCount = 0;
    let boardPairsCount = 0;
    for (let r = 0; r < 13; r++) {
      if (boardRankCounts[r] > boardMaxRankCount) boardMaxRankCount = boardRankCounts[r];
      if (boardRankCounts[r] === 2) boardPairsCount++;
    }
    const isPairedBoard = boardMaxRankCount >= 2;
    const isDoublePairedBoard = boardPairsCount >= 2;
    const isTripsBoard = boardMaxRankCount === 3;
    const isQuadsBoard = boardMaxRankCount === 4;

    let flushSuit = 0;
    for (let s = 1; s < 4; s++) {
      if (boardSuitCounts[s] > boardSuitCounts[flushSuit]) flushSuit = s;
    }
    const maxBoardSuit = boardSuitCounts[flushSuit];
    const is4FlushBoard = maxBoardSuit === 4;
    const is5FlushBoard = maxBoardSuit === 5;
    const is5StraightBoard = boardCards.length === 5 && STRAIGHT_TABLE[boardRankMask] !== -1;

    // 检测是否完全“玩牌面”(Playing the Board: 5张公共牌本身的分值等于 Hero 7张牌分值)
    let isPlayingTheBoard = false;
    if (boardCards.length === 5) {
      const boardOnlyScore = evaluateCards(boardCards);
      if (score === boardOnlyScore) {
        isPlayingTheBoard = true;
      }
    }

    // 检测单张成顺高危牌面 (4-Straight Board: 任意5连窗口内已有>=4张公共牌)
    let is4StraightBoard = false;
    if (boardCards.length >= 4) {
      const popcnt5 = (m) => {
        let c = 0, x = m;
        while (x) { x &= (x - 1); c++; }
        return c;
      };
      // A-2-3-4-5 窗口 (bit12 + bit0..3)
      const wheelMask = (1 << 12) | 0x0F;
      if (popcnt5(boardRankMask & wheelMask) >= 4) is4StraightBoard = true;
      for (let low = 0; low <= 8 && !is4StraightBoard; low++) {
        const winMask = 0x1F << low;
        if (popcnt5(boardRankMask & winMask) >= 4) is4StraightBoard = true;
      }
    }

    // 计算 Hero 在 4-Straight / 5-Straight 牌面上的顺子相对坚果排名 (1=坚果顺, 2+=次坚果/底端顺)
    let heroStraightNutRank = 99;
    if (cat === 4 && (is4StraightBoard || is5StraightBoard)) {
      const heroStHigh = score & 0xF;
      const higherStraightHighs = new Set();
      for (let r = 0; r < 13; r++) {
        const stH = STRAIGHT_TABLE[boardRankMask | (1 << r)];
        if (stH > heroStHigh) higherStraightHighs.add(stH);
      }
      heroStraightNutRank = higherStraightHighs.size + 1;
    }

    // 计算 Hero 在主花色上的同花相对大小 (1=坚果花, 2=次坚果花, ..., 99=仅玩牌面公花或无花)
    let heroFlushRank = -1;
    let heroFlushNutRank = 99;
    if (maxBoardSuit >= 3) {
      const boardFlushRankSet = new Set();
      let minBoardFlushRank = 99;
      for (let i = 0; i < boardCards.length; i++) {
        if ((boardCards[i] & 3) === flushSuit) {
          const br = boardCards[i] >> 2;
          boardFlushRankSet.add(br);
          if (br < minBoardFlushRank) minBoardFlushRank = br;
        }
      }
      for (let i = 0; i < 2; i++) {
        if ((holeCards[i] & 3) === flushSuit) {
          heroFlushRank = Math.max(heroFlushRank, holeCards[i] >> 2);
        }
      }
      const heroFlushPlays = heroFlushRank >= 0 && (!is5FlushBoard || heroFlushRank > minBoardFlushRank);
      if ((cat === 5 || cat === 8) && heroFlushPlays) {
        let higherMissing = 0;
        for (let r = 12; r > heroFlushRank; r--) {
          if (!boardFlushRankSet.has(r)) higherMissing++;
        }
        heroFlushNutRank = higherMissing + 1;
      }
    }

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

    // 顶对/超对细分判断（公对牌面若仅凭公对构成一对，标记为 board_pair_only 防止误判为真成对）
    let pairType = 'none';
    if (boardCards.length >= 3 && cat === 1) {
      if (isPairedBoard) {
        pairType = 'board_pair_only';
      } else {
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
    if (is5FlushBoard) boardTextureLabel = '五张公共同花牌面';
    else if (is4FlushBoard) boardTextureLabel = '单张成花极危面 (4-Flush)';
    else if (isQuadsBoard) boardTextureLabel = '公共四条特殊牌面';
    else if (isTripsBoard) boardTextureLabel = '公共三条高危牌面';
    else if (isDoublePairedBoard) boardTextureLabel = '公共双对葫芦威胁面';
    else if (is5StraightBoard) boardTextureLabel = '五张公共顺子牌面';
    else if (maxBoardSuit >= 3) boardTextureLabel = '单色/同花成牌高危面';
    else if (is4StraightBoard) boardTextureLabel = '单张成顺高危面 (4-Straight)';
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
      flushSuit,
      is4FlushBoard,
      is5FlushBoard,
      is4StraightBoard,
      is5StraightBoard,
      isDoublePairedBoard,
      isTripsBoard,
      isQuadsBoard,
      isPlayingTheBoard,
      heroFlushRank,
      heroFlushNutRank,
      heroStraightNutRank,
      oesd,
      gutshot,
      wetness,
      isPairedBoard,
      maxBoardSuit,
      highBoardRank: boardRanks[0] !== undefined ? boardRanks[0] : -1,
      boardTextureLabel
    };
  }

  /**
   * 完整阻挡牌与反向阻挡牌 (Blocker / Unblocker) 战术分析
   * 覆盖：翻前 Ax/Kx 阻断、翻后坚果/次坚果花阻断、漏听牌反向阻断、顺子关键张阻断、公对/顶对暗三阻断
   */
  function analyzeBlockers(holeCards, boardCards, opts) {
    opts = opts || {};
    const toCallBB = opts.toCallBB || 0;
    const street = opts.street !== undefined ? opts.street : (boardCards.length === 0 ? 0 : boardCards.length === 3 ? 1 : boardCards.length === 4 ? 2 : 3);
    const rankNames = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

    const c0 = holeCards[0], c1 = holeCards[1];
    const r0 = c0 >> 2, s0 = c0 & 3;
    const r1 = c1 >> 2, s1 = c1 & 3;
    const hiR = Math.max(r0, r1);
    const loR = Math.min(r0, r1);
    const isPair = r0 === r1;
    const isSuited = s0 === s1;

    const tags = [];
    const notes = [];
    let bluffScore = 0;
    let callScore = 0;
    let hasNutFlushBlocker = false;
    let hasStraightBlocker = false;
    let hasTopValueBlocker = false;
    let hasReverseBlockerWarn = false;

    // ==================== 1. 翻前阻挡牌分析 ====================
    if (!boardCards || boardCards.length === 0 || street === 0) {
      if (hiR === 12) {
        if (isPair) {
          tags.push('AA 顶级阻断');
          bluffScore += 0.2;
          notes.push('手持 AA 阻断对手几乎全部顶级组合，兼具绝对价值与范围封锁优势。');
        } else if (loR >= 10) {
          tags.push('A 高张阻断 (AA/AK 减半)');
          bluffScore += 0.35;
          notes.push('持有 A 阻断对手 50% 的 AA 与 25% 的 AK 组合，3-Bet / 4-Bet 价值与施压效率极高。');
        } else if (isSuited && loR <= 4) {
          tags.push('Ax 同花极化阻断 (A2s-A5s)');
          bluffScore += 0.55;
          notes.push('持有 A 将对手强范围中的 AA 组合砍半、AK 减少 25%，同时自带同花与轮顺(A2345)翻后韧性，是 200BB 翻前 3-Bet / 4-Bet 诈唬的教科书阻断牌。');
        } else {
          tags.push('A 高张阻断');
          bluffScore += 0.3;
          notes.push('持有 A 有效减少对手 AA/AK 强继续组合，具备一定偷盲与轻 3-Bet 阻断价值。');
        }
      } else if (hiR === 11) {
        tags.push('K 次级高张阻断');
        bluffScore += 0.22;
        notes.push('持有 K 阻断对手 50% 的 KK 与 25% 的 AK 组合，可作为次优 3-Bet 阻断候选。');
      } else if (isPair || (isSuited && hiR - loR <= 2)) {
        tags.push('不阻断对手高牌 · 隐含赔率型');
        callScore += 0.2;
        notes.push('不阻断对手 AA/KK/AK 顶级范围，翻前不宜纯靠阻断牌硬做 4-Bet 诈唬；但在 200BB 深筹码下拥有优异隐含赔率，更适合平跟造暗三/顺花。');
      } else {
        tags.push('无关键高牌阻断');
        notes.push('手牌缺少 A/K 强牌阻断效应，面对紧手加注/3-Bet 时缺乏足够折弃率支撑。');
      }

      let direction = 'NEUTRAL';
      let badgeText = '中性阻挡';
      let badgeClass = 'blk-neutral';
      if (bluffScore >= 0.3) {
        direction = 'BLUFF_PLUS';
        badgeText = '强阻断·利于施压';
        badgeClass = 'blk-bluff';
      } else if (callScore >= 0.2) {
        direction = 'CALL_PLUS';
        badgeText = '隐含赔率·利于跟注';
        badgeClass = 'blk-call';
      }

      return {
        direction,
        badgeText,
        badgeClass,
        bluffScore: +bluffScore.toFixed(2),
        callScore: +callScore.toFixed(2),
        hasNutFlushBlocker,
        hasStraightBlocker,
        hasTopValueBlocker,
        hasReverseBlockerWarn,
        tags,
        summary: notes.join(' ')
      };
    }

    // ==================== 2. 翻后阻挡牌与反向阻挡分析 ====================
    const feat = analyzeHandFeatures(holeCards, boardCards);
    const boardSuitCounts = [0, 0, 0, 0];
    const boardRankCounts = new Uint8Array(13);
    const boardRankMaskObj = { mask: 0 };
    const boardRanksDesc = [];
    for (let i = 0; i < boardCards.length; i++) {
      const br = boardCards[i] >> 2;
      const bs = boardCards[i] & 3;
      boardSuitCounts[bs]++;
      boardRankCounts[br]++;
      boardRankMaskObj.mask |= (1 << br);
      boardRanksDesc.push(br);
    }
    boardRanksDesc.sort((a, b) => b - a);
    const topBoardRank = boardRanksDesc[0];

    // (A) 同花阻挡 & 河牌漏花反向阻挡 (Unblocker)
    let domSuit = 0;
    for (let s = 1; s < 4; s++) {
      if (boardSuitCounts[s] > boardSuitCounts[domSuit]) domSuit = s;
    }
    const domCount = boardSuitCounts[domSuit];
    const heroDomCards = [];
    for (let i = 0; i < 2; i++) {
      if ((holeCards[i] & 3) === domSuit) heroDomCards.push(holeCards[i]);
    }
    const heroHasFlush = feat.category >= 5 && heroDomCards.length >= 1 && (heroDomCards.length + domCount >= 5) && !feat.isPlayingTheBoard;
    const boardHasAceOfDom = boardCards.some(c => (c & 3) === domSuit && (c >> 2) === 12);

    if (domCount >= 3) {
      if (!heroHasFlush) {
        const aceCard = heroDomCards.find(c => (c >> 2) === 12);
        const kingCard = heroDomCards.find(c => (c >> 2) === 11);
        if (aceCard !== undefined) {
          hasNutFlushBlocker = true;
          bluffScore += 0.65;
          callScore += 0.15;
          tags.push(`坚果花阻断 ${cardToDisplay(aceCard)}`);
          notes.push(`牌面已现 ${domCount} 张同花，你手持 ${cardToDisplay(aceCard)} 直接锁死对手全部坚果同花组合，是极化超池诈唬或加注施压的顶级阻断牌。`);
        } else if (kingCard !== undefined && !boardHasAceOfDom) {
          bluffScore += 0.35;
          tags.push(`次坚果花阻断 ${cardToDisplay(kingCard)}`);
          notes.push(`手持 ${cardToDisplay(kingCard)} 阻断对手次坚果同花价值组合，显著提升诈唬施压成功率。`);
        } else if (heroDomCards.length > 0) {
          bluffScore += 0.12;
          tags.push(`同花花色阻断 ${cardToDisplay(heroDomCards[0])}`);
          notes.push(`持有单张同花花色 ${cardToDisplay(heroDomCards[0])}，小幅压缩对手同花成牌密度。`);
        } else {
          bluffScore -= 0.18;
          tags.push('无同花阻断');
          notes.push(`牌面存在 ${domCount} 张同花威胁，但手牌不含该花色，纯空气诈唬时对手仍保有全部同花坚果，切忌无阻断硬诈。`);
        }
      } else {
        tags.push('已成同花价值');
        notes.push('已击中真实同花成牌，同时自然阻断对手的同花反超组合。');
      }
    } else if (domCount === 2 && street === 3) {
      // 河牌同花听牌全漏掉 (Missed Flush Draw Board) -> 经典 Unblocker 理论
      if (heroDomCards.length > 0 && feat.category <= 2) {
        hasReverseBlockerWarn = true;
        callScore -= 0.35;
        tags.push(`反向阻挡 (${cardToDisplay(heroDomCards[0])} 阻断漏花诈唬)`);
        notes.push(`河牌听花未成，但你手持听牌花色 ${cardToDisplay(heroDomCards[0])}，反而阻断了对手最主要的漏听牌诈唬范围，抓诈价值明显下降！`);
      } else if (heroDomCards.length === 0 && toCallBB > 0 && feat.category >= 1 && feat.category <= 2) {
        callScore += 0.32;
        tags.push('优良 Unblocker (不阻断漏花诈唬)');
        notes.push(`手牌不含牌面未成的听花花色，完整保留了对手范围中的漏花空气诈唬，是理想的抓诈 (Bluff-Catcher) 组合。`);
      }
    } else if (domCount === 2 && street < 3 && !feat.flushDraw) {
      const aceDom = heroDomCards.find(c => (c >> 2) === 12);
      if (aceDom !== undefined) {
        bluffScore += 0.18;
        tags.push(`坚果听花阻断 ${cardToDisplay(aceDom)}`);
        notes.push(`手持 ${cardToDisplay(aceDom)} 阻断对手的坚果同花听牌继续范围。`);
      }
    }

    // (B) 顺子关键张阻挡 (扫描 10 个 5 张顺子窗口)
    const straightWindows = [
      { high: 12, ranks: [8, 9, 10, 11, 12], label: 'A-高坚果顺' },
      { high: 11, ranks: [7, 8, 9, 10, 11], label: 'K-高顺' },
      { high: 10, ranks: [6, 7, 8, 9, 10], label: 'Q-高顺' },
      { high: 9,  ranks: [5, 6, 7, 8, 9],  label: 'J-高顺' },
      { high: 8,  ranks: [4, 5, 6, 7, 8],  label: 'T-高顺' },
      { high: 7,  ranks: [3, 4, 5, 6, 7],  label: '9-高顺' },
      { high: 6,  ranks: [2, 3, 4, 5, 6],  label: '8-高顺' },
      { high: 5,  ranks: [1, 2, 3, 4, 5],  label: '7-高顺' },
      { high: 4,  ranks: [0, 1, 2, 3, 4],  label: '6-高顺' },
      { high: 3,  ranks: [12, 0, 1, 2, 3], label: '5-高轮顺' }
    ];
    if (feat.category < 4) {
      for (let w = 0; w < straightWindows.length; w++) {
        const win = straightWindows[w];
        let onBoardCnt = 0;
        const missing = [];
        for (let k = 0; k < 5; k++) {
          const rk = win.ranks[k];
          if (boardRankCounts[rk] > 0) onBoardCnt++;
          else missing.push(rk);
        }
        if (onBoardCnt >= 3 && missing.length > 0) {
          const blockedRanks = missing.filter(rk => rk === r0 || rk === r1);
          if (blockedRanks.length > 0) {
            hasStraightBlocker = true;
            const rkStr = Array.from(new Set(blockedRanks)).map(x => rankNames[x]).join('/');
            const weight = onBoardCnt >= 4 ? 0.45 : 0.25;
            bluffScore += weight;
            callScore += onBoardCnt >= 4 ? 0.20 : 0.08;
            tags.push(`顺子阻断 (${rkStr} 阻断${win.label})`);
            notes.push(`牌面呈${onBoardCnt >= 4 ? '四张成顺高危' : '三连顺协调'}结构，你手持关键点数 ${rkStr}，直接压缩对手的${win.label}强价值组合。`);
            break; // 取最高阶顺子阻断即可，避免冗余
          }
        }
      }
    }

    // (C) 公对葫芦/明三条阻挡 & 顶对/顶暗三阻挡
    if (feat.isPairedBoard) {
      let pairedRank = -1;
      for (let r = 12; r >= 0; r--) {
        if (boardRankCounts[r] >= 2) {
          pairedRank = r;
          break;
        }
      }
      if (pairedRank !== -1 && (r0 === pairedRank || r1 === pairedRank)) {
        hasTopValueBlocker = true;
        bluffScore += 0.25;
        callScore += 0.20;
        tags.push(`公对核心阻断 (${rankNames[pairedRank]})`);
        notes.push(`公对牌面持有 ${rankNames[pairedRank]}，极大压缩对手三条与葫芦组合。`);
      }
    } else if (topBoardRank >= 0) {
      if (r0 === topBoardRank || r1 === topBoardRank) {
        hasTopValueBlocker = true;
        bluffScore += 0.15;
        callScore += 0.15;
        tags.push(`顶牌阻断 (${rankNames[topBoardRank]} 顶对/顶暗三)`);
        notes.push(`持有牌面最高张 ${rankNames[topBoardRank]}，削减对手顶对与顶暗三(Top Set)组合数。`);
      } else if (isPair && r0 > topBoardRank) {
        hasTopValueBlocker = true;
        tags.push(`超对阻断 (${rankNames[r0]}${rankNames[r0]})`);
        notes.push(`手持超对 ${rankNames[r0]}${rankNames[r0]} 封锁该档超对组合，同时不阻断对手在低牌面上的弱顶对支付范围。`);
      } else if (feat.category === 0 && hiR > topBoardRank && hiR >= 11) {
        tags.push(`高张超牌阻断 (${rankNames[hiR]})`);
        bluffScore += 0.10;
        notes.push(`手持高于牌面的 ${rankNames[hiR]}，小幅阻断对手超对与强顶对踢脚。`);
      }
    }

    if (tags.length === 0) {
      tags.push('中性牌面 · 无显著阻挡');
      notes.push('当前两张底牌未显著阻断牌面坚果（花/顺/顶暗三）或对手空气诈唬范围，决策应主要依据底池赔率与范围胜率。');
    }

    // 综合方向标签
    let direction = 'NEUTRAL';
    let badgeText = '中性阻挡';
    let badgeClass = 'blk-neutral';
    if (hasReverseBlockerWarn && callScore <= -0.25 && toCallBB > 0) {
      direction = 'CAUTION';
      badgeText = '不利阻挡·谨慎抓诈';
      badgeClass = 'blk-warn';
    } else if (bluffScore >= 0.30) {
      direction = 'BLUFF_PLUS';
      badgeText = '强阻断·利于诈唬/施压';
      badgeClass = 'blk-bluff';
    } else if (callScore >= 0.25) {
      direction = 'CALL_PLUS';
      badgeText = '优良 Unblocker·利于抓诈';
      badgeClass = 'blk-call';
    } else if (bluffScore <= -0.15) {
      direction = 'CAUTION';
      badgeText = '无坚果阻断·慎诈唬';
      badgeClass = 'blk-warn';
    }

    return {
      direction,
      badgeText,
      badgeClass,
      bluffScore: +Math.max(-1, Math.min(1, bluffScore)).toFixed(2),
      callScore: +Math.max(-1, Math.min(1, callScore)).toFixed(2),
      hasNutFlushBlocker,
      hasStraightBlocker,
      hasTopValueBlocker,
      hasReverseBlockerWarn,
      tags,
      summary: notes.join(' ')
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
    analyzeHandFeatures,
    analyzeBlockers
  };
})(typeof window !== 'undefined' ? window : globalThis);
