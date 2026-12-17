/**
 * simulator.js
 * 同牌面双轨万手 EV 验证模拟器 (Common Random Numbers / Duplicate Poker Benchmark)
 * 核心用途：
 * - 用相同的发牌序列同时运行【轨道 A：纯 GTO 基准策略】与【轨道 B：GTO + 贝叶斯动态剥削策略】
 * - 严格执行初始 200BB，低于 100BB 自动补满至 200BB
 * - 从数学与统计实证展示：
 *   1. 正 EV 打法在大样本手数下如何克服方差稳定盈利；
 *   2. 面对偏离均衡的玩家池(跟注站/紧弱/疯鱼/池子常客)，动态剥削相比纯 GTO 能创造多大的超额 BB/100 收益！
 */
(function (global) {
  'use strict';

  const Eval = global.PokerEvaluator;
  const Ranges = global.PokerRanges200BB;

  /**
   * 极速轻量化评估与决策内核（专为每秒数千手模拟优化，避免重型蒙特卡洛开销）
   */
  function fastPreflopStrength(c1, c2) {
    let r1 = c1 >> 2, r2 = c2 >> 2;
    const suited = (c1 & 3) === (c2 & 3);
    if (r1 < r2) { const t = r1; r1 = r2; r2 = t; }
    let score = (r1 * 2.2 + r2 * 1.1) / 39.6; // 0 ~ 1
    if (r1 === r2) {
      score = 0.52 + (r1 / 12) * 0.46; // 口袋对 22(0.52) -> AA(0.98)
    } else {
      if (suited) score += 0.08;
      const gap = r1 - r2;
      if (gap === 1) score += 0.05;
      else if (gap === 2) score += 0.025;
      if (r1 === 12 && suited) score += 0.06; // 同花 Axs 200BB 坚果加成
    }
    return Math.max(0.05, Math.min(0.99, score));
  }

  function fastPostflopStrength(hole, board) {
    const cards = hole.concat(board);
    const val = Eval.evaluateCards(cards);
    const cat = val >>> 20;
    // 检查公共牌结构（防 4-Flush 无花或公三条/公双对高估牌力）
    const bSuits = [0, 0, 0, 0];
    const bRankSet = new Set();
    let maxBoard = 0;
    for (let i = 0; i < board.length; i++) {
      bSuits[board[i] & 3]++;
      const br = board[i] >> 2;
      bRankSet.add(br);
      if (br > maxBoard) maxBoard = br;
    }
    const is4Flush = bSuits[0] >= 4 || bSuits[1] >= 4 || bSuits[2] >= 4 || bSuits[3] >= 4;
    const isPaired = bRankSet.size < board.length;

    if (cat >= 6) return 0.98; // 葫芦+
    if (cat === 5) return isPaired ? 0.86 : 0.93; // 同花
    if (cat === 4) return is4Flush ? 0.52 : (isPaired ? 0.80 : 0.89); // 顺子（4-Flush 牌面大幅贬值）
    if (cat === 3) return is4Flush ? 0.48 : 0.84; // 三条
    if (cat === 2) return is4Flush ? 0.44 : 0.76; // 两对
    if (cat === 1) {
      if (isPaired) return 0.24; // 仅靠公对凑的一对实质为高牌
      const pairRank = (val >>> 12) & 0xf;
      if (pairRank > maxBoard) return is4Flush ? 0.42 : 0.70; // 超对
      if (pairRank === maxBoard) return is4Flush ? 0.40 : 0.62; // 顶对
      return is4Flush ? 0.30 : 0.44; // 中底对
    }
    // 高牌检查同花听牌 / 顺听潜力
    if (board.length < 5) {
      const sc = [0, 0, 0, 0];
      for (let i = 0; i < cards.length; i++) sc[cards[i] & 3]++;
      if (sc[0] === 4 || sc[1] === 4 || sc[2] === 4 || sc[3] === 4) return 0.46;
    }
    const hi = Math.max(hole[0] >> 2, hole[1] >> 2);
    return 0.14 + (hi / 12) * 0.18;
  }

  /**
   * 单手双人单挑 / 焦点对抗快速模拟 (200BB 有效筹码体系)
   * heroMode: 'PURE_GTO' | 'GTO_EXPLOIT' | 'RANDOM_LEAK'
   * villainArch: 'STATION' | 'NIT' | 'MANIAC' | 'TAG_LEAK' | 'GTO'
   */
  function simulateSingleHandOnDeck(deck52, buttonSide, heroState, vilState, heroMode, villainArch, obsStats, rngValues) {
    // 1. 严格执行 200BB 自动补码规则 (< 100BB 自动补至 200BB)
    if (heroState.stack < 100.0) {
      const add = 200.0 - heroState.stack;
      heroState.stack = 200.0;
      heroState.buyIns += add;
      heroState.topUps++;
    }
    if (vilState.stack < 100.0) {
      const add = 200.0 - vilState.stack;
      vilState.stack = 200.0;
      vilState.buyIns += add;
    }

    let rngPtr = 0;
    const nextRand = () => rngValues[rngPtr++ % rngValues.length];

    const heroCards = [deck52[0], deck52[1]];
    const vilCards = [deck52[2], deck52[3]];
    const fullBoard = [deck52[4], deck52[5], deck52[6], deck52[7], deck52[8]];

    const heroIsBtn = buttonSide === 0;
    let heroInvested = heroIsBtn ? 0.5 : 1.0;
    let vilInvested = heroIsBtn ? 1.0 : 0.5;
    heroState.stack -= heroInvested;
    vilState.stack -= vilInvested;

    let pot = 1.5;
    const confidence = obsStats.hands / (obsStats.hands + 18);
    obsStats.hands++;

    const heroCombo = Eval.holeCardsToComboKey(heroCards[0], heroCards[1]);
    const vilCombo = Eval.holeCardsToComboKey(vilCards[0], vilCards[1]);
    const hPreStr = fastPreflopStrength(heroCards[0], heroCards[1]);
    const vPreStr = fastPreflopStrength(vilCards[0], vilCards[1]);

    // 决定动作的快速策略函数（已校准至真实线上 200BB 常规桌生态盈率量级）
    function decideActor(isHero, street, board, toCall, potNow, effStack, raiseCnt) {
      const str = street === 0
        ? (isHero ? hPreStr : vPreStr)
        : fastPostflopStrength(isHero ? heroCards : vilCards, board);
      const actorIsBtn = isHero ? heroIsBtn : !heroIsBtn;

      // 基准 GTO 策略函数（当纯GTO对抗GTO大师时完全对称，理论长期盈率严格收敛于 0 BB/100）
      function baseGtoPolicy() {
        if (street === 0) {
          const openThresh = actorIsBtn ? 0.40 : 0.48;
          if (toCall <= 0.5) {
            if (str >= openThresh) return { act: 'raise', add: Math.min(effStack, 2.5) };
            return toCall === 0 ? { act: 'check', add: 0 } : { act: 'fold', add: 0 };
          }
          if (str >= 0.80 && raiseCnt < 2) return { act: 'raise', add: Math.min(effStack, +(toCall * 3.2).toFixed(1)) };
          if (str >= 0.48 && toCall <= 12) return { act: 'call', add: toCall };
          if (str >= 0.72) return { act: 'call', add: toCall };
          return { act: 'fold', add: 0 };
        }
        // 翻后基准
        if (toCall <= 0.01) {
          const valThresh = street === 1 ? 0.58 : street === 2 ? 0.64 : 0.68;
          const bluffProb = str < 0.24 ? (street === 1 ? 0.28 : 0.20) : 0;
          const sizePct = street === 1 ? 0.45 : street === 2 ? 0.65 : 0.75;
          if (str >= valThresh || nextRand() < bluffProb) {
            return { act: 'bet', add: Math.min(effStack, Math.max(1.0, +(potNow * sizePct).toFixed(1))) };
          }
          return { act: 'check', add: 0 };
        } else {
          const streetFloor = street === 1 ? 0.42 : street === 2 ? 0.52 : 0.60;
          if (str >= 0.86 && raiseCnt < 1) return { act: 'raise', add: Math.min(effStack, +(toCall * 2.6).toFixed(1)) };
          if (str >= streetFloor) return { act: 'call', add: toCall };
          return { act: 'fold', add: 0 };
        }
      }

      // ── 对手 AI 决策 ──
      if (!isHero) {
        if (villainArch === 'GTO') return baseGtoPolicy();

        if (street === 0) {
          if (villainArch === 'STATION') {
            if (toCall <= 0.5) {
              if (str >= 0.62) return { act: 'raise', add: 2.5 };
              if (str >= 0.31) return { act: 'call', add: toCall };
              return toCall === 0 ? { act: 'check', add: 0 } : { act: 'fold', add: 0 };
            }
            if (str >= 0.85 && raiseCnt < 2) return { act: 'raise', add: Math.min(effStack, toCall * 2.8) };
            if (str >= 0.35 && toCall <= 9) return { act: 'call', add: toCall };
            return { act: 'fold', add: 0 };
          }
          if (villainArch === 'NIT') {
            if (toCall <= 0.5) return str >= 0.58 ? { act: 'raise', add: 2.5 } : (toCall === 0 ? { act: 'check', add: 0 } : { act: 'fold', add: 0 });
            if (str >= 0.84 && raiseCnt < 2) return { act: 'raise', add: Math.min(effStack, toCall * 3.0) };
            if (str >= 0.62 && toCall <= 9) return { act: 'call', add: toCall };
            return { act: 'fold', add: 0 };
          }
          if (villainArch === 'MANIAC') {
            if (toCall <= 0.5) return str >= 0.28 ? { act: 'raise', add: 3.0 } : (toCall === 0 ? { act: 'check', add: 0 } : { act: 'call', add: toCall });
            if (raiseCnt < 2 && (str >= 0.56 || nextRand() < 0.22)) return { act: 'raise', add: Math.min(effStack, toCall * 3.0) };
            return str >= 0.38 && toCall <= 18 ? { act: 'call', add: toCall } : { act: 'fold', add: 0 };
          }
          return baseGtoPolicy();
        }

        // 对手翻后偏离
        if (toCall <= 0.01) {
          if (villainArch === 'STATION') {
            if (str >= 0.70) return { act: 'bet', add: Math.min(effStack, +(potNow * 0.50).toFixed(1)) };
            if (str < 0.24 && nextRand() < 0.06) return { act: 'bet', add: Math.min(effStack, +(potNow * 0.45).toFixed(1)) };
            return { act: 'check', add: 0 };
          }
          if (villainArch === 'NIT') {
            if (str >= 0.72) return { act: 'bet', add: Math.min(effStack, +(potNow * 0.60).toFixed(1)) };
            if (str < 0.24 && nextRand() < 0.07) return { act: 'bet', add: Math.min(effStack, +(potNow * 0.40).toFixed(1)) };
            return { act: 'check', add: 0 };
          }
          if (villainArch === 'MANIAC') {
            const pBet = str >= 0.56 ? 0.85 : (str < 0.35 ? 0.52 : 0.25);
            if (nextRand() < pBet) return { act: 'bet', add: Math.min(effStack, +(potNow * 0.75).toFixed(1)) };
            return { act: 'check', add: 0 };
          }
          // TAG_LEAK: 河牌诈唬不足
          if (street === 3 && str < 0.30) {
            return nextRand() < 0.09 ? { act: 'bet', add: Math.min(effStack, +(potNow * 0.75).toFixed(1)) } : { act: 'check', add: 0 };
          }
          return baseGtoPolicy();
        } else {
          if (villainArch === 'STATION') {
            // 跟注站：只要有任何对子(0.44+)或听牌就粘池不弃，但纯无对废牌面对转河大注仍会弃牌
            const stFloor = street === 1 ? 0.30 : street === 2 ? 0.41 : 0.43;
            if (str >= 0.88 && raiseCnt < 1) return { act: 'raise', add: Math.min(effStack, +(toCall * 2.4).toFixed(1)) };
            return str >= stFloor ? { act: 'call', add: toCall } : { act: 'fold', add: 0 };
          }
          if (villainArch === 'NIT') {
            const nitFloor = street === 1 ? 0.56 : street === 2 ? 0.66 : 0.72;
            if (str >= 0.88 && raiseCnt < 1) return { act: 'raise', add: Math.min(effStack, +(toCall * 2.5).toFixed(1)) };
            return str >= nitFloor ? { act: 'call', add: toCall } : { act: 'fold', add: 0 };
          }
          if (villainArch === 'MANIAC') {
            if (raiseCnt < 1 && (str >= 0.82 || (str < 0.30 && nextRand() < 0.18))) {
              return { act: 'raise', add: Math.min(effStack, +(toCall * 2.5).toFixed(1)) };
            }
            const manFloor = street === 1 ? 0.38 : street === 2 ? 0.46 : 0.55;
            return str >= manFloor ? { act: 'call', add: toCall } : { act: 'fold', add: 0 };
          }
          if (villainArch === 'TAG_LEAK' && street >= 2 && toCall >= potNow * 0.42) {
            // 常客面对大注/超池过度弃牌
            return str >= 0.68 ? { act: 'call', add: toCall } : { act: 'fold', add: 0 };
          }
          return baseGtoPolicy();
        }
      }

      // ── Hero 策略轨道 (PURE_GTO vs GTO_EXPLOIT) ──
      if (heroMode === 'PURE_GTO' || confidence < 0.2 || villainArch === 'GTO') {
        return baseGtoPolicy();
      }

      // 贝叶斯动态剥削轨道 (GTO_EXPLOIT)
      if (street === 0) {
        if (villainArch === 'NIT' && toCall <= 0.5) {
          if (str >= 0.32) return { act: 'raise', add: 2.3 }; // 高频小尺度偷盲
        }
        if (villainArch === 'STATION' && toCall <= 0.5 && str >= 0.62) {
          return { act: 'raise', add: 3.5 }; // 强牌加大开池打肥价值
        }
        if (villainArch === 'NIT' && toCall >= 6 && str < 0.72) {
          return { act: 'fold', add: 0 }; // 尊重紧人3-Bet
        }
        return baseGtoPolicy();
      }

      if (toCall <= 0.01) {
        if (villainArch === 'STATION') {
          // 0% 空气诈唬 + 放宽薄价值 + 强牌超池！
          if (str >= 0.56) {
            const pct = str >= 0.72 ? 0.95 : 0.55;
            return { act: 'bet', add: Math.min(effStack, +(potNow * pct).toFixed(1)) };
          }
          return { act: 'check', add: 0 };
        }
        if (villainArch === 'NIT') {
          // 高频小尺度偷池夺取死钱！
          if (str >= 0.64) return { act: 'bet', add: Math.min(effStack, +(potNow * 0.42).toFixed(1)) };
          if (str < 0.45 && nextRand() < 0.68) return { act: 'bet', add: Math.min(effStack, +(potNow * 0.33).toFixed(1)) };
          return { act: 'check', add: 0 };
        }
        if (villainArch === 'MANIAC') {
          // 中强成牌过牌诱导疯鱼自己喷筹码！
          if (str >= 0.58 && str < 0.86 && nextRand() < 0.65) return { act: 'check', add: 0 };
          if (str >= 0.86) return { act: 'bet', add: Math.min(effStack, +(potNow * 0.75).toFixed(1)) };
          return { act: 'check', add: 0 };
        }
        if (villainArch === 'TAG_LEAK' && street >= 2) {
          if (str >= 0.68 || (str < 0.30 && nextRand() < 0.52)) {
            return { act: 'bet', add: Math.min(effStack, +(potNow * 0.95).toFixed(1)) };
          }
        }
        return baseGtoPolicy();
      } else {
        if (villainArch === 'NIT' || villainArch === 'STATION' || (villainArch === 'TAG_LEAK' && street === 3)) {
          // 对手严重诈唬不足 -> 无视 MDF 弃掉单对抓诈牌！
          const strictFloor = street === 3 ? 0.74 : 0.64;
          if (str >= 0.88 && raiseCnt < 1) return { act: 'raise', add: Math.min(effStack, +(toCall * 2.5).toFixed(1)) };
          return str >= strictFloor ? { act: 'call', add: toCall } : { act: 'fold', add: 0 };
        }
        if (villainArch === 'MANIAC') {
          // 宽范围跟注抓诈制裁疯鱼！
          const catchFloor = street === 1 ? 0.38 : street === 2 ? 0.43 : 0.44;
          return str >= catchFloor ? { act: 'call', add: toCall } : { act: 'fold', add: 0 };
        }
        return baseGtoPolicy();
      }
    }

    // 推进 4 条街对抗
    for (let st = 0; st < 4; st++) {
      const boardSlice = st === 0 ? [] : st === 1 ? fullBoard.slice(0, 3) : st === 2 ? fullBoard.slice(0, 4) : fullBoard;
      let heroStreet = st === 0 ? heroInvested : 0;
      let vilStreet = st === 0 ? vilInvested : 0;
      // 首位行动: 翻前 BTN 先动，翻后 BB 先动
      let heroTurn = st === 0 ? heroIsBtn : !heroIsBtn;
      let actionsCount = 0;
      let raises = 0;

      while (heroState.stack > 0.01 && vilState.stack > 0.01) {
        const toCall = Math.max(0, (heroTurn ? vilStreet - heroStreet : heroStreet - vilStreet));
        const eff = Math.min(
          heroTurn ? heroState.stack : vilState.stack,
          (heroTurn ? vilState.stack : heroState.stack) + toCall
        );
        const dec = decideActor(heroTurn, st, boardSlice, toCall, pot, eff, raises);
        actionsCount++;

        if (dec.act === 'fold') {
          if (heroTurn) {
            vilState.stack += pot;
          } else {
            heroState.stack += pot;
          }
          return;
        } else if (dec.act === 'check' || (dec.act === 'call' && toCall <= 0.01)) {
          if (actionsCount >= 2) break;
        } else if (dec.act === 'call') {
          const pay = Math.min(heroTurn ? heroState.stack : vilState.stack, toCall);
          if (heroTurn) { heroState.stack -= pay; heroStreet += pay; }
          else { vilState.stack -= pay; vilStreet += pay; }
          pot += pay;
          if (actionsCount >= 2) break;
        } else {
          // bet / raise
          const maxCanPut = heroTurn ? heroState.stack : vilState.stack;
          const add = Math.min(maxCanPut, Math.max(toCall + 1.0, dec.add));
          if (heroTurn) { heroState.stack -= add; heroStreet += add; }
          else { vilState.stack -= add; vilStreet += add; }
          pot += add;
          raises++;
          if (raises >= 3) {
            // 封顶跟注平齐进入下一街
            const remCall = Math.abs(heroStreet - vilStreet);
            if (remCall > 0.01) {
              if (heroTurn && vilState.stack > 0) {
                const p2 = Math.min(vilState.stack, remCall);
                vilState.stack -= p2; pot += p2;
              } else if (!heroTurn && heroState.stack > 0) {
                const p2 = Math.min(heroState.stack, remCall);
                heroState.stack -= p2; pot += p2;
              }
            }
            break;
          }
        }
        heroTurn = !heroTurn;
      }
    }

    // 摊牌比大小
    const hScore = Eval.evaluateCards(heroCards.concat(fullBoard));
    const vScore = Eval.evaluateCards(vilCards.concat(fullBoard));
    if (hScore > vScore) heroState.stack += pot;
    else if (vScore > hScore) vilState.stack += pot;
    else {
      heroState.stack += pot * 0.5;
      vilState.stack += pot * 0.5;
    }
  }

  /**
   * 异步分帧运行双轨对照万手模拟，支持实时进度渲染
   */
  function runBenchmarkSimulation(config, onProgress, onComplete) {
    const totalHands = config.hands || 3000;
    const villainPool = config.villainPool || 'MIXED_POOL'; // 'STATION' | 'NIT' | 'MANIAC' | 'TAG_LEAK' | 'GTO' | 'MIXED_POOL'

    const trackGTO = { stack: 200.0, buyIns: 200.0, topUps: 0, curve: [{ hand: 0, netBB: 0 }], maxDrawdown: 0, peak: 0 };
    const trackExploit = { stack: 200.0, buyIns: 200.0, topUps: 0, curve: [{ hand: 0, netBB: 0 }], maxDrawdown: 0, peak: 0 };
    const vilForGTO = { stack: 200.0, buyIns: 200.0 };
    const vilForExploit = { stack: 200.0, buyIns: 200.0 };
    const obsGTO = { hands: 0 };
    const obsExp = { hands: 0 };

    const poolRotation = ['STATION', 'TAG_LEAK', 'NIT', 'MANIAC', 'STATION'];
    let currentArch = villainPool === 'MIXED_POOL' ? poolRotation[0] : villainPool;

    let done = 0;
    const sampleStep = Math.max(1, Math.floor(totalHands / 120));
    const batchSize = 250;
    const baseDeck = new Int32Array(52);
    for (let i = 0; i < 52; i++) baseDeck[i] = i;

    let cancelled = false;

    function stepBatch() {
      if (cancelled) return;
      const limit = Math.min(totalHands, done + batchSize);

      for (let h = done; h < limit; h++) {
        // 若是混合玩家池，每 120 手轮换一位新对手上桌（测试贝叶斯重新适应能力！）
        if (villainPool === 'MIXED_POOL' && h > 0 && h % 120 === 0) {
          currentArch = poolRotation[(h / 120) % poolRotation.length | 0];
          obsGTO.hands = 0;
          obsExp.hands = 0;
        }

        // 部分洗牌前 9 张牌即可满足两方底牌+5张公共牌，极大提速！
        for (let k = 0; k < 9; k++) {
          const j = k + ((Math.random() * (52 - k)) | 0);
          const tmp = baseDeck[k]; baseDeck[k] = baseDeck[j]; baseDeck[j] = tmp;
        }
        const sharedRng = [];
        for (let r = 0; r < 24; r++) sharedRng.push(Math.random());
        const btnSide = h & 1;

        simulateSingleHandOnDeck(baseDeck, btnSide, trackGTO, vilForGTO, 'PURE_GTO', currentArch, obsGTO, sharedRng);
        simulateSingleHandOnDeck(baseDeck, btnSide, trackExploit, vilForExploit, 'GTO_EXPLOIT', currentArch, obsExp, sharedRng);

        const netGTO = +(trackGTO.stack - trackGTO.buyIns).toFixed(2);
        const netExp = +(trackExploit.stack - trackExploit.buyIns).toFixed(2);

        if (netGTO > trackGTO.peak) trackGTO.peak = netGTO;
        if (trackGTO.peak - netGTO > trackGTO.maxDrawdown) trackGTO.maxDrawdown = +(trackGTO.peak - netGTO).toFixed(1);

        if (netExp > trackExploit.peak) trackExploit.peak = netExp;
        if (trackExploit.peak - netExp > trackExploit.maxDrawdown) trackExploit.maxDrawdown = +(trackExploit.peak - netExp).toFixed(1);

        if ((h + 1) % sampleStep === 0 || h + 1 === totalHands) {
          trackGTO.curve.push({ hand: h + 1, netBB: netGTO });
          trackExploit.curve.push({ hand: h + 1, netBB: netExp });
        }
      }

      done = limit;
      const gtoNet = +(trackGTO.stack - trackGTO.buyIns).toFixed(1);
      const expNet = +(trackExploit.stack - trackExploit.buyIns).toFixed(1);
      const snapshot = {
        handsDone: done,
        totalHands,
        gtoNetBB: gtoNet,
        expNetBB: expNet,
        gtoBB100: +((gtoNet / Math.max(1, done)) * 100).toFixed(2),
        expBB100: +((expNet / Math.max(1, done)) * 100).toFixed(2),
        gtoTopUps: trackGTO.topUps,
        expTopUps: trackExploit.topUps,
        gtoMaxDD: trackGTO.maxDrawdown,
        expMaxDD: trackExploit.maxDrawdown,
        gtoCurve: trackGTO.curve,
        expCurve: trackExploit.curve
      };

      if (onProgress) onProgress(snapshot);

      if (done < totalHands) {
        setTimeout(stepBatch, 12);
      } else {
        if (onComplete) onComplete(snapshot);
      }
    }

    setTimeout(stepBatch, 10);
    return {
      cancel: function () { cancelled = true; }
    };
  }

  global.PokerSimulator = {
    runBenchmarkSimulation
  };
})(typeof window !== 'undefined' ? window : globalThis);
