/**
 * table_game.js
 * 完整无限注德州扑克状态机 (支持 6-Max 六人桌 & HU 单挑桌)
 * 严格实现：
 * - 初始带入 200BB，每手开始前若筹码 < 100BB 自动补满至 200BB
 * - 完整边池(Side Pot)结算、位置轮转、HUD 实时统计采集
 * - 实时教练分析与赛后逐街复盘记录
 */
(function (global) {
  'use strict';

  const Eval = global.PokerEvaluator;
  const Brain = global.PokerBrain;

  function createEmptyHud() {
    return {
      hands: 0,
      vpipCount: 0,
      pfrCount: 0,
      threeBetOpportunities: 0,
      threeBetCount: 0,
      cbetFaced: 0,
      cbetFolded: 0,
      riverBetFaced: 0,
      riverBetFolded: 0,
      postBetsRaises: 0,
      postCalls: 0,
      postFolds: 0
    };
  }

  class PokerTableEngine {
    constructor(options) {
      options = options || {};
      this.mode = options.mode || '6MAX'; // '6MAX' | 'HU'
      this.rakeEnabled = !!options.rakeEnabled; // 是否开启 5% (3BB封顶) 模拟抽水
      this.coachMode = options.coachMode || 'LIVE'; // 'LIVE' (实时指导) | 'EXAM' (盲测赛后复盘)
      this.onStateChange = options.onStateChange || function () {};

      this.handNumber = 0;
      this.dealerIdx = 0;
      this.players = [];
      this.board = [];
      this.deck = [];
      this.street = 0; // 0=Preflop, 1=Flop, 2=Turn, 3=River, 4=Showdown/Finished
      this.potBB = 0;
      this.potBeforeLastBetBB = 0;
      this.currentBetBB = 0;
      this.minRaiseIncrementBB = 1.0;
      this.raiseCountStreet = 0;
      this.preflopRaiseCount = 0;
      this.openerPos = null;
      this.preflopAggressorIdx = -1;
      this.cbetFiredOnFlop = false;
      this.actingIdx = -1;
      this.handOver = true;
      this.logs = [];
      this.heroDecisionReviews = []; // 当前手牌 Hero 每个决策点的复盘评分
      this.sessionHistory = [];      // 历史手牌记录摘要
      this.heroStats = {
        handsPlayed: 0,
        decisionsCount: 0,
        gradeCounts: { S: 0, A: 0, B: 0, C: 0, D: 0 },
        totalEvLossBB: 0,
        profitCurve: [0],
        autoTopUpCount: 0
      };
      this.botTimer = null;
      this._cachedHeroAdvice = null;
      this._cachedHeroAdviceKey = '';

      this.initSeats(options.botArchetypes);
    }

    initSeats(customArchetypes) {
      if (this.botTimer) {
        clearTimeout(this.botTimer);
        this.botTimer = null;
      }
      const default6Max = ['STATION', 'TAG_LEAK', 'GTO', 'NIT', 'MANIAC'];
      const defaultHU = ['STATION'];
      const botList = this.mode === 'HU'
        ? (customArchetypes && customArchetypes.length >= 1 ? [customArchetypes[0]] : defaultHU)
        : (customArchetypes && customArchetypes.length >= 5 ? customArchetypes.slice(0, 5) : default6Max);

      const botNames = {
        GTO: 'AlphaGTO (均衡)',
        STATION: '老王 (跟注站)',
        NIT: '铁石心 (紧弱)',
        MANIAC: '狂飙哥 (疯鱼)',
        TAG_LEAK: '阿杰 (池子常客)'
      };

      this.players = [
        {
          idx: 0,
          isHero: true,
          name: '你 (Hero)',
          archetype: 'HERO',
          stackBB: 200.0,
          totalBuyInBB: 200.0,
          holeCards: [],
          pos: 'BTN',
          streetBetBB: 0,
          totalInvestedBB: 0,
          folded: false,
          allIn: false,
          actedThisStreet: false,
          vpipThisHand: false,
          pfrThisHand: false,
          lastActionText: '',
          hud: createEmptyHud()
        }
      ];

      for (let i = 0; i < botList.length; i++) {
        const arch = botList[i];
        this.players.push({
          idx: i + 1,
          isHero: false,
          name: `${botNames[arch] || arch} #${i + 1}`,
          archetype: arch,
          stackBB: 200.0,
          totalBuyInBB: 200.0,
          holeCards: [],
          pos: '',
          streetBetBB: 0,
          totalInvestedBB: 0,
          folded: false,
          allIn: false,
          actedThisStreet: false,
          vpipThisHand: false,
          pfrThisHand: false,
          lastActionText: '',
          hud: createEmptyHud()
        });
      }

      this.handNumber = 0;
      this.dealerIdx = 0;
      this.handOver = true;
    }

    setSeatArchetype(seatIdx, archetypeId) {
      if (seatIdx <= 0 || seatIdx >= this.players.length) return;
      const botNames = {
        GTO: 'AlphaGTO (均衡)',
        STATION: '老王 (跟注站)',
        NIT: '铁石心 (紧弱)',
        MANIAC: '狂飙哥 (疯鱼)',
        TAG_LEAK: '阿杰 (池子常客)'
      };
      const p = this.players[seatIdx];
      p.archetype = archetypeId;
      p.name = `${botNames[archetypeId] || archetypeId} #${seatIdx}`;
      p.hud = createEmptyHud(); // 更换对手后重置该座位的 HUD 观测样本
      this.onStateChange('seat_updated');
    }

    shuffleDeck() {
      const d = [];
      for (let c = 0; c < 52; c++) d.push(c);
      for (let i = d.length - 1; i > 0; i--) {
        const j = (Math.random() * (i + 1)) | 0;
        const tmp = d[i]; d[i] = d[j]; d[j] = tmp;
      }
      return d;
    }

    assignPositions() {
      const n = this.players.length;
      if (n === 2) {
        this.players[this.dealerIdx].pos = 'BTN'; // HU 中 BTN 兼任 SB
        this.players[(this.dealerIdx + 1) % 2].pos = 'BB';
      } else {
        const posOrder = ['BTN', 'SB', 'BB', 'UTG', 'HJ', 'CO'];
        for (let offset = 0; offset < n; offset++) {
          const pIdx = (this.dealerIdx + offset) % n;
          this.players[pIdx].pos = posOrder[offset];
        }
      }
    }

    startNewHand() {
      if (this.botTimer) {
        clearTimeout(this.botTimer);
        this.botTimer = null;
      }

      this.handNumber++;
      if (this.handNumber > 1) {
        this.dealerIdx = (this.dealerIdx + 1) % this.players.length;
      }

      this.logs = [];
      this.heroDecisionReviews = [];
      this.board = [];
      this.street = 0;
      this.potBB = 0;
      this.potBeforeLastBetBB = 1.5;
      this.currentBetBB = 1.0;
      this.minRaiseIncrementBB = 1.0;
      this.raiseCountStreet = 0;
      this.preflopRaiseCount = 0;
      this.openerPos = null;
      this.preflopAggressorIdx = -1;
      this.cbetFiredOnFlop = false;
      this.handOver = false;
      this._cachedHeroAdvice = null;
      this._cachedHeroAdviceKey = '';

      // 1. 执行 200BB 自动补码规则: 若筹码 < 100BB (含 0BB 清台)，自动补满至 200BB
      for (const p of this.players) {
        if (p.stackBB < 100.0) {
          const added = +(200.0 - p.stackBB).toFixed(2);
          const wasBusted = p.stackBB <= 0.01;
          p.stackBB = 200.0;
          p.totalBuyInBB = +(p.totalBuyInBB + added).toFixed(2);
          if (p.isHero) this.heroStats.autoTopUpCount++;
          this.logs.push({
            type: 'topup',
            text: `🔄 [自动补码] ${p.name} ${wasBusted ? '被清台' : '筹码低于 100BB'}，系统自动补充 +${added.toFixed(1)} BB 恢复至 200.0 BB`
          });
        }
        p.holeCards = [];
        p.streetBetBB = 0;
        p.totalInvestedBB = 0;
        p.folded = false;
        p.allIn = false;
        p.actedThisStreet = false;
        p.vpipThisHand = false;
        p.pfrThisHand = false;
        p.lastActionText = '';
        p.hud.hands++;
      }

      this.assignPositions();
      this.deck = this.shuffleDeck();

      // 2. 发两张底牌
      for (const p of this.players) {
        p.holeCards = [this.deck.pop(), this.deck.pop()];
      }

      // 3. 盲注投入
      const n = this.players.length;
      const sbIdx = n === 2 ? this.dealerIdx : (this.dealerIdx + 1) % n;
      const bbIdx = n === 2 ? (this.dealerIdx + 1) % 2 : (this.dealerIdx + 2) % n;

      this.postChips(sbIdx, 0.5);
      this.players[sbIdx].lastActionText = '小盲 0.5';
      this.postChips(bbIdx, 1.0);
      this.players[bbIdx].lastActionText = '大盲 1.0';
      this.potBeforeLastBetBB = 1.5;

      const heroCombo = Eval.holeCardsToComboKey(this.players[0].holeCards[0], this.players[0].holeCards[1]);
      this.logs.push({
        type: 'header',
        text: `━━ 第 #${this.handNumber} 手牌 | 你的位置: ${this.players[0].pos} | 底牌: ${Eval.cardToDisplay(this.players[0].holeCards[0])} ${Eval.cardToDisplay(this.players[0].holeCards[1])} (${heroCombo}) ━━`
      });

      // 4. 翻前首位行动者: HU 为 BTN/SB(dealerIdx)，6-Max 为 UTG((dealerIdx+3)%n)
      this.actingIdx = n === 2 ? this.dealerIdx : (this.dealerIdx + 3) % n;
      this.heroStats.handsPlayed++;

      this.onStateChange('hand_started');
      this.advanceTurnIfNeeded();
    }

    postChips(pIdx, amountBB) {
      const p = this.players[pIdx];
      const actual = Math.min(p.stackBB, +amountBB.toFixed(2));
      p.stackBB = +(p.stackBB - actual).toFixed(2);
      p.streetBetBB = +(p.streetBetBB + actual).toFixed(2);
      p.totalInvestedBB = +(p.totalInvestedBB + actual).toFixed(2);
      this.potBB = +(this.potBB + actual).toFixed(2);
      if (p.stackBB <= 0.005) {
        p.stackBB = 0;
        p.allIn = true;
      }
      return actual;
    }

    getActivePlayers() {
      return this.players.filter(p => !p.folded);
    }

    getCanActPlayers() {
      return this.players.filter(p => !p.folded && !p.allIn);
    }

    /**
     * 判断玩家 A 在翻后是否相对于主要对手处于有利位置 (IP)
     */
    isPlayerIP(pIdx) {
      const n = this.players.length;
      const postflopOrder = [];
      const start = n === 2 ? (this.dealerIdx + 1) % 2 : (this.dealerIdx + 1) % n;
      for (let i = 0; i < n; i++) {
        const idx = (start + i) % n;
        if (!this.players[idx].folded) postflopOrder.push(idx);
      }
      if (postflopOrder.length <= 1) return true;
      return postflopOrder[postflopOrder.length - 1] === pIdx;
    }

    /**
     * 获取当前行动玩家面对的主要焦点对手（用于 HUD 剥削匹配）
     */
    getPrimaryVillainFor(pIdx) {
      // 优先选择最后加注者，否则选择底池里未弃牌的第一个其他对手
      if (this.preflopAggressorIdx >= 0 && this.preflopAggressorIdx !== pIdx && !this.players[this.preflopAggressorIdx].folded) {
        return this.players[this.preflopAggressorIdx];
      }
      const others = this.players.filter(p => p.idx !== pIdx && !p.folded);
      if (others.length > 0) return others[others.length - 1];
      return this.players.find(p => p.idx !== pIdx);
    }

    /**
     * 构建当前行动者的决策上下文 (供实时教练 & AI 大脑调用)
     */
    buildDecisionContext(pIdx) {
      const p = this.players[pIdx];
      const toCallBB = Math.max(0, +(this.currentBetBB - p.streetBetBB).toFixed(2));
      const villain = this.getPrimaryVillainFor(pIdx);
      const othersActive = this.players.filter(x => x.idx !== pIdx && !x.folded);
      const maxOtherTotal = othersActive.length > 0
        ? Math.max(...othersActive.map(x => x.stackBB + x.streetBetBB))
        : p.stackBB;
      const effectiveStackBB = +Math.min(p.stackBB, Math.max(0, maxOtherTotal - p.streetBetBB)).toFixed(2);

      const maxTotalOnStreetBB = +(p.streetBetBB + p.stackBB).toFixed(1);
      const minRaiseToTotal = Math.min(
        maxTotalOnStreetBB,
        Math.max(1.0, +(this.currentBetBB + this.minRaiseIncrementBB).toFixed(1))
      );
      const minRaiseNeedAdd = Math.max(1.0, +(minRaiseToTotal - p.streetBetBB).toFixed(2));

      return {
        street: this.street,
        heroCards: p.holeCards.slice(),
        boardCards: this.board.slice(),
        heroPos: p.pos,
        isHeadsUp: this.players.length === 2,
        isHeroIP: this.isPlayerIP(pIdx),
        potBeforeBetBB: Math.max(0.5, this.potBeforeLastBetBB),
        currentPotBB: this.potBB,
        heroStreetBetBB: +p.streetBetBB.toFixed(2),
        currentBetBB: +this.currentBetBB.toFixed(2),
        toCallBB: Math.min(p.stackBB, toCallBB),
        minRaiseToBB: Math.min(p.stackBB, minRaiseNeedAdd),
        minRaiseTotalBB: minRaiseToTotal,
        maxTotalOnStreetBB,
        effectiveStackBB: Math.max(0, effectiveStackBB),
        raiseCount: this.street === 0 ? this.preflopRaiseCount : this.raiseCountStreet,
        preflopRaiseCount: this.preflopRaiseCount,
        openerPos: this.openerPos,
        wasHeroPreAggressor: this.preflopAggressorIdx === pIdx,
        villainArchetype: villain ? villain.archetype : 'GTO',
        villainName: villain ? villain.name : '未知对手',
        villainHud: villain ? villain.hud : null
      };
    }

    /**
     * 获取当前 Hero 实时教练建议（同一决策节点缓存，确保面板提示与动作评分 100% 一致）
     */
    getHeroLiveCoachAdvice() {
      if (this.handOver || this.actingIdx !== 0) return null;
      const p0 = this.players[0];
      const cacheKey = `${this.handNumber}|${this.street}|${this.potBB}|${this.currentBetBB}|${this.raiseCountStreet}|${p0.streetBetBB}`;
      if (this._cachedHeroAdvice && this._cachedHeroAdviceKey === cacheKey) {
        return this._cachedHeroAdvice;
      }
      const ctx = this.buildDecisionContext(0);
      const strategy = Brain.computeDualStrategy(ctx);
      this._cachedHeroAdvice = { ctx, strategy };
      this._cachedHeroAdviceKey = cacheKey;
      return this._cachedHeroAdvice;
    }

    /**
     * 执行玩家动作
     * actionType: 'fold' | 'check' | 'call' | 'bet' | 'raise'
     * amountBB: 对于 bet/raise，指【本次额外再投入的筹码量】或可由 UI 传入加注到的街道总额
     */
    applyAction(pIdx, actionType, targetRaiseTotalOnStreetBB) {
      if (this.handOver || pIdx !== this.actingIdx) return;
      const p = this.players[pIdx];
      const toCall = Math.min(p.stackBB, Math.max(0, +(this.currentBetBB - p.streetBetBB).toFixed(2)));

      // 若是 Hero 行动，先复用同一节点缓存的教练策略进行评分，避免二次蒙特卡洛导致数字漂移！
      if (p.isHero) {
        const advice = this.getHeroLiveCoachAdvice();
        const strategy = advice ? advice.strategy : Brain.computeDualStrategy(this.buildDecisionContext(0));
        this._cachedHeroAdvice = null;
        this._cachedHeroAdviceKey = '';
        let mappedType = 'call';
        let chosenTotalOnStreetBB = +(p.streetBetBB + toCall).toFixed(2);
        if (actionType === 'fold') {
          mappedType = 'fold';
          chosenTotalOnStreetBB = 0;
        } else if (actionType === 'bet' || actionType === 'raise') {
          mappedType = 'raise';
          chosenTotalOnStreetBB = Math.min(
            +(p.streetBetBB + p.stackBB).toFixed(1),
            Math.max(+(this.currentBetBB + this.minRaiseIncrementBB).toFixed(1), +(+targetRaiseTotalOnStreetBB).toFixed(1))
          );
        }
        const gradeInfo = Brain.gradeHeroAction(strategy, mappedType, chosenTotalOnStreetBB, toCall);
        this.heroStats.decisionsCount++;
        this.heroStats.gradeCounts[gradeInfo.grade] = (this.heroStats.gradeCounts[gradeInfo.grade] || 0) + 1;
        this.heroStats.totalEvLossBB = +(this.heroStats.totalEvLossBB + gradeInfo.evLoss).toFixed(2);

        this.heroDecisionReviews.push({
          street: this.street,
          streetName: ['翻前 Preflop', '翻牌圈 Flop', '转牌圈 Turn', '河牌圈 River'][this.street],
          boardSnapshot: this.board.slice(),
          potBB: this.potBB,
          toCallBB: toCall,
          heroActionDesc: this.describeAction(actionType, targetRaiseTotalOnStreetBB, p, toCall),
          gradeInfo
        });
      }

      // 更新 HUD 统计
      this.recordHudStatsBeforeApply(p, actionType, toCall);

      // 落地筹码与状态变更
      if (actionType === 'fold') {
        p.folded = true;
        p.actedThisStreet = true;
        p.lastActionText = '弃牌 Fold';
        this.logs.push({ type: 'action', text: `${p.name} (${p.pos}) 选择 弃牌` });
      } else if (actionType === 'check' || (actionType === 'call' && toCall <= 0.005)) {
        p.actedThisStreet = true;
        p.lastActionText = '过牌 Check';
        this.logs.push({ type: 'action', text: `${p.name} (${p.pos}) 过牌` });
      } else if (actionType === 'call') {
        const paid = this.postChips(pIdx, toCall);
        p.actedThisStreet = true;
        p.lastActionText = p.allIn ? `全下跟注 ${p.streetBetBB.toFixed(1)}` : `跟注 ${paid.toFixed(1)}`;
        this.logs.push({ type: 'action', text: `${p.name} (${p.pos}) 跟注 ${paid.toFixed(1)} BB${p.allIn ? ' (All-in!)' : ''}` });
      } else if (actionType === 'bet' || actionType === 'raise') {
        const potBefore = this.potBB;
        const desiredStreetTotal = Math.min(
          +(p.streetBetBB + p.stackBB).toFixed(2),
          Math.max(+(this.currentBetBB + this.minRaiseIncrementBB).toFixed(2), +targetRaiseTotalOnStreetBB.toFixed(2))
        );
        const needToAdd = Math.max(0, +(desiredStreetTotal - p.streetBetBB).toFixed(2));
        this.postChips(pIdx, needToAdd);

        const raiseDiff = +(p.streetBetBB - this.currentBetBB).toFixed(2);
        if (p.streetBetBB > this.currentBetBB + 0.005) {
          this.potBeforeLastBetBB = potBefore;
          if (raiseDiff >= this.minRaiseIncrementBB - 0.01) {
            this.minRaiseIncrementBB = raiseDiff;
          }
          this.currentBetBB = p.streetBetBB;
          this.raiseCountStreet++;
          if (this.street === 0) {
            this.preflopRaiseCount++;
            if (this.preflopRaiseCount === 1) this.openerPos = p.pos;
            this.preflopAggressorIdx = pIdx;
          } else if (this.street === 1 && this.raiseCountStreet === 1 && this.preflopAggressorIdx === pIdx) {
            this.cbetFiredOnFlop = true;
          }
          // 其他未弃牌未全下玩家需重新表态
          for (const other of this.players) {
            if (other.idx !== pIdx && !other.folded && !other.allIn) {
              other.actedThisStreet = false;
            }
          }
        }
        p.actedThisStreet = true;
        const verb = this.raiseCountStreet === 1 && this.street > 0 ? '下注' : '加注至';
        p.lastActionText = `${p.allIn ? '全下 ' : verb + ' '}${p.streetBetBB.toFixed(1)}`;
        this.logs.push({
          type: 'aggro',
          text: `${p.name} (${p.pos}) ${verb} ${p.streetBetBB.toFixed(1)} BB${p.allIn ? ' [ALL-IN!]' : ''} (底池: ${this.potBB.toFixed(1)} BB)`
        });
      }

      this.checkStreetOrHandProgress();
    }

    describeAction(actionType, targetTotalBB, p, toCall) {
      if (actionType === 'fold') return '弃牌 (Fold)';
      if (actionType === 'check' || (actionType === 'call' && toCall <= 0.005)) return '过牌 (Check)';
      if (actionType === 'call') return `跟注 ${toCall.toFixed(1)} BB (Call)`;
      const capped = Math.min(p.streetBetBB + p.stackBB, targetTotalBB);
      return `${this.currentBetBB <= 0.01 ? '下注' : '加注至'} ${capped.toFixed(1)} BB`;
    }

    recordHudStatsBeforeApply(p, actionType, toCall) {
      const h = p.hud;
      if (this.street === 0) {
        // 翻前面对单次加注时统计 3-Bet 机会
        if (this.preflopRaiseCount === 1 && toCall > 0) {
          h.threeBetOpportunities++;
          if (actionType === 'raise' || actionType === 'bet') {
            h.threeBetCount++;
          }
        }
        if ((actionType === 'call' && toCall > 0) || actionType === 'raise' || actionType === 'bet') {
          if (!p.vpipThisHand) {
            p.vpipThisHand = true;
            h.vpipCount++;
          }
        }
        if ((actionType === 'raise' || actionType === 'bet') && !p.pfrThisHand) {
          p.pfrThisHand = true;
          h.pfrCount++;
        }
      } else {
        // 翻后统计
        if (this.street === 1 && this.cbetFiredOnFlop && this.raiseCountStreet === 1 && toCall > 0) {
          h.cbetFaced++;
          if (actionType === 'fold') h.cbetFolded++;
        }
        if (this.street === 3 && toCall > 0) {
          h.riverBetFaced++;
          if (actionType === 'fold') h.riverBetFolded++;
        }
        if (actionType === 'bet' || actionType === 'raise') h.postBetsRaises++;
        else if (actionType === 'call' && toCall > 0) h.postCalls++;
        else if (actionType === 'fold') h.postFolds++;
      }
    }

    checkStreetOrHandProgress() {
      const alive = this.getActivePlayers();
      // 1. 只剩 1 名未弃牌玩家 -> 直接赢下底池
      if (alive.length === 1) {
        this.finishUncontested(alive[0]);
        return;
      }

      // 2. 检查当前街道是否所有可行动玩家均已表态且注额拉平
      const canAct = this.getCanActPlayers();
      const allMatched = canAct.every(p => p.actedThisStreet && Math.abs(p.streetBetBB - this.currentBetBB) < 0.01);

      if (allMatched) {
        // 若可继续行动人数 <= 1 (有人全下且无人可再加注)，直接发完剩余公共牌摊牌！
        if (canAct.length <= 1) {
          while (this.board.length < 5) {
            this.board.push(this.deck.pop());
          }
          this.street = 4;
          this.resolveShowdown();
          return;
        }
        // 否则进入下一条街
        this.advanceToNextStreet();
        return;
      }

      // 3. 寻找下一个可行动座位
      const n = this.players.length;
      for (let step = 1; step <= n; step++) {
        const cand = (this.actingIdx + step) % n;
        const cp = this.players[cand];
        if (!cp.folded && !cp.allIn) {
          this.actingIdx = cand;
          break;
        }
      }

      this.onStateChange('turn_changed');
      this.advanceTurnIfNeeded();
    }

    advanceToNextStreet() {
      this.street++;
      if (this.street === 1) {
        this.board.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
        this.logs.push({
          type: 'street',
          text: `── 翻牌圈 Flop: [ ${this.board.map(Eval.cardToDisplay).join('  ')} ] | 底池: ${this.potBB.toFixed(1)} BB ──`
        });
      } else if (this.street === 2) {
        this.board.push(this.deck.pop());
        this.logs.push({
          type: 'street',
          text: `── 转牌圈 Turn: [ ${this.board.map(Eval.cardToDisplay).join('  ')} ] | 底池: ${this.potBB.toFixed(1)} BB ──`
        });
      } else if (this.street === 3) {
        this.board.push(this.deck.pop());
        this.logs.push({
          type: 'street',
          text: `── 河牌圈 River: [ ${this.board.map(Eval.cardToDisplay).join('  ')} ] | 底池: ${this.potBB.toFixed(1)} BB ──`
        });
      } else if (this.street >= 4) {
        this.resolveShowdown();
        return;
      }

      // 重置每街下注状态
      this.currentBetBB = 0;
      this.minRaiseIncrementBB = 1.0;
      this.raiseCountStreet = 0;
      this.potBeforeLastBetBB = this.potBB;

      for (const p of this.players) {
        p.streetBetBB = 0;
        p.actedThisStreet = false;
        if (!p.folded && !p.allIn) p.lastActionText = '';
      }

      // 翻后首位行动者: HU 为 BB ((dealerIdx+1)%2)，6-Max 从 SB ((dealerIdx+1)%n) 顺时针找第一个未弃牌未全下者
      const n = this.players.length;
      const startIdx = (this.dealerIdx + 1) % n;
      for (let i = 0; i < n; i++) {
        const cand = (startIdx + i) % n;
        if (!this.players[cand].folded && !this.players[cand].allIn) {
          this.actingIdx = cand;
          break;
        }
      }

      this.onStateChange('street_changed');
      this.advanceTurnIfNeeded();
    }

    advanceTurnIfNeeded() {
      if (this.handOver) return;
      const current = this.players[this.actingIdx];
      if (!current || current.isHero) {
        this.onStateChange('awaiting_hero');
        return;
      }

      // AI 思考延迟，营造真实牌桌节奏
      this.botTimer = setTimeout(() => {
        if (this.handOver || this.actingIdx !== current.idx) return;
        const ctx = this.buildDecisionContext(current.idx);
        const decision = Brain.chooseBotAction(current.archetype, ctx);
        let targetTotal = 0;
        if (decision.type === 'bet' || decision.type === 'raise') {
          targetTotal = decision.targetTotalBB !== undefined
            ? +decision.targetTotalBB.toFixed(2)
            : +(current.streetBetBB + decision.amountBB).toFixed(2);
        }
        this.applyAction(current.idx, decision.type, targetTotal);
      }, 360);
    }

    finishUncontested(winner) {
      let payout = this.potBB;
      // 翻前未看翻牌无抽水 (No Flop No Drop)
      if (this.rakeEnabled && this.board.length >= 3) {
        const rake = Math.min(3.0, +(payout * 0.05).toFixed(2));
        payout = +(payout - rake).toFixed(2);
      }
      winner.stackBB = +(winner.stackBB + payout).toFixed(2);
      this.handOver = true;
      this.actingIdx = -1;
      this.logs.push({
        type: 'result',
        text: `🏆 ${winner.name} 在众人弃牌后直接收下底池 +${payout.toFixed(1)} BB！`
      });
      this.finalizeHandRecord([winner.name]);
      this.onStateChange('hand_finished');
    }

    resolveShowdown() {
      const alive = this.getActivePlayers();
      // 计算每位存活玩家的 7 张牌分值
      const scores = {};
      for (const p of alive) {
        const seven = p.holeCards.concat(this.board);
        scores[p.idx] = Eval.evaluateCards(seven);
      }

      // 提取所有非零投入层级计算主池与边池 (Side Pots)
      const levels = Array.from(new Set(
        this.players.map(p => +p.totalInvestedBB.toFixed(2)).filter(x => x > 0)
      )).sort((a, b) => a - b);

      let prevLevel = 0;
      let totalRakeBB = 0;
      const winnings = {};
      const winnerNamesSet = new Set();

      for (const lvl of levels) {
        let slicePot = 0;
        for (const p of this.players) {
          const contrib = Math.max(0, Math.min(p.totalInvestedBB, lvl) - prevLevel);
          slicePot += contrib;
        }
        prevLevel = lvl;
        if (slicePot <= 0.001) continue;

        const eligible = alive.filter(p => p.totalInvestedBB >= lvl - 0.005);
        if (eligible.length === 0) continue;

        // 仅对存在竞争的底池 (>=2人有资格争夺) 抽水，绝不对无人跟注的 Uncalled Bet 抽水，且全手总抽水封顶 3.0 BB
        if (this.rakeEnabled && this.board.length >= 3 && eligible.length >= 2) {
          const remainingCap = Math.max(0, +(3.0 - totalRakeBB).toFixed(2));
          const rake = Math.min(remainingCap, +(slicePot * 0.05).toFixed(2));
          totalRakeBB = +(totalRakeBB + rake).toFixed(2);
          slicePot = Math.max(0, +(slicePot - rake).toFixed(2));
        }

        let bestScore = -1;
        for (const ep of eligible) {
          if (scores[ep.idx] > bestScore) bestScore = scores[ep.idx];
        }
        const potWinners = eligible.filter(ep => scores[ep.idx] === bestScore);
        const share = +(slicePot / potWinners.length).toFixed(2);
        for (const w of potWinners) {
          w.stackBB = +(w.stackBB + share).toFixed(2);
          winnings[w.idx] = +( (winnings[w.idx] || 0) + share ).toFixed(2);
          winnerNamesSet.add(w.name);
        }
      }

      // 摊牌日志
      for (const p of alive) {
        const cStr = `${Eval.cardToDisplay(p.holeCards[0])} ${Eval.cardToDisplay(p.holeCards[1])}`;
        const catName = Eval.getCategoryName(scores[p.idx]);
        const won = winnings[p.idx] ? ` ➔ 赢得 +${winnings[p.idx].toFixed(1)} BB 🏆` : '';
        this.logs.push({
          type: winnings[p.idx] ? 'result' : 'showdown',
          text: `🃏 [摊牌] ${p.name} (${p.pos}): ${cStr} — ${catName}${won}`
        });
      }

      this.handOver = true;
      this.actingIdx = -1;
      this.finalizeHandRecord(Array.from(winnerNamesSet));
      this.onStateChange('hand_finished');
    }

    finalizeHandRecord(winnerNames) {
      const hero = this.players[0];
      const heroNetProfit = +(hero.stackBB - hero.totalBuyInBB).toFixed(2);
      this.heroStats.profitCurve.push(heroNetProfit);

      const combo = Eval.holeCardsToComboKey(hero.holeCards[0], hero.holeCards[1]);
      this.sessionHistory.unshift({
        handNumber: this.handNumber,
        heroPos: hero.pos,
        heroCombo: combo,
        heroCardsDisplay: `${Eval.cardToDisplay(hero.holeCards[0])} ${Eval.cardToDisplay(hero.holeCards[1])}`,
        boardDisplay: this.board.map(Eval.cardToDisplay).join(' '),
        potBB: this.potBB,
        winners: winnerNames.join(', '),
        heroNetSessionBB: heroNetProfit,
        reviews: this.heroDecisionReviews.slice()
      });
      if (this.sessionHistory.length > 60) {
        this.sessionHistory.pop();
      }
    }
  }

  global.PokerTableEngine = PokerTableEngine;
})(typeof window !== 'undefined' ? window : globalThis);
