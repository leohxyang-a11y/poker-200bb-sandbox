/**
 * ranges_200bb.js
 * 200BB 深筹码 6-Max 与 HU 翻前 GTO 基准范围库
 * 核心特征（对比100BB）：
 * 1. 同花Axs、同花连张(Suited Connectors)、中小口袋对在有利位置因高隐含赔率(Set-mining & 坚果同花潜力)频率上升；
 * 2. 非同花大牌边缘组合(如KJo, ATo, QJo面对前位加注)因反向隐含赔率(Reverse Implied Odds)收紧；
 * 3. 200BB下3-Bet尺度更大(IP 3.2x-3.5x, OOP 4.2x-4.5x)，4-Bet底池翻后仍有较大SPR。
 */
(function (global) {
  'use strict';

  const RANKS = '23456789TJQKA';

  // 工具函数：用简写表达式快速构建 169 手牌权重字典 { combo: weight }
  function parseRangeSpec(specObj) {
    const map = {};
    for (const expr in specObj) {
      const weight = specObj[expr];
      expandToken(expr.trim(), weight, map);
    }
    return map;
  }

  function expandToken(token, weight, out) {
    if (token.includes(',')) {
      token.split(',').forEach(t => expandToken(t.trim(), weight, out));
      return;
    }
    // 口袋对区间: 77+ 或 22-66
    if (/^[2-9TJQKA]{2}\+$/.test(token) && token[0] === token[1]) {
      const start = RANKS.indexOf(token[0]);
      for (let r = start; r <= 12; r++) out[RANKS[r] + RANKS[r]] = weight;
      return;
    }
    if (/^[2-9TJQKA]{2}-[2-9TJQKA]{2}$/.test(token) && token[0] === token[1]) {
      const a = RANKS.indexOf(token[0]);
      const b = RANKS.indexOf(token[3]);
      const lo = Math.min(a, b), hi = Math.max(a, b);
      for (let r = lo; r <= hi; r++) out[RANKS[r] + RANKS[r]] = weight;
      return;
    }
    // 同花/杂色 + 号: ATs+, KQo+
    if (/^[2-9TJQKA]{2}[so]\+$/.test(token)) {
      const hi = RANKS.indexOf(token[0]);
      const startLo = RANKS.indexOf(token[1]);
      const suited = token[2];
      for (let r = startLo; r < hi; r++) {
        out[RANKS[hi] + RANKS[r] + suited] = weight;
      }
      return;
    }
    // 同花/杂色 区间: A2s-A5s, T8s-75s (若第一张相同则固定高牌，否则斜向连张)
    if (/^[2-9TJQKA]{2}[so]-[2-9TJQKA]{2}[so]$/.test(token)) {
      const [left, right] = token.split('-');
      const suited = left[2];
      const h1 = RANKS.indexOf(left[0]), l1 = RANKS.indexOf(left[1]);
      const h2 = RANKS.indexOf(right[0]), l2 = RANKS.indexOf(right[1]);
      if (h1 === h2) {
        const lo = Math.min(l1, l2), hi = Math.max(l1, l2);
        for (let r = lo; r <= hi; r++) out[RANKS[h1] + RANKS[r] + suited] = weight;
      } else if ((h1 - l1) === (h2 - l2)) {
        const gap = h1 - l1;
        const loH = Math.min(h1, h2), hiH = Math.max(h1, h2);
        for (let hr = loH; hr <= hiH; hr++) {
          out[RANKS[hr] + RANKS[hr - gap] + suited] = weight;
        }
      }
      return;
    }
    // 单体手牌: AKs, AKo, 99
    out[token] = weight;
  }

  // ==================== 1. 200BB RFI (Open Raise 率先加注范围) ====================
  const RFI_200BB = {
    UTG: parseRangeSpec({
      '66+': 1.0, '22-55': 0.55,
      'ATs+': 1.0, 'A2s-A5s': 0.9, 'A6s-A9s': 0.55,
      'KTs+': 1.0, 'K9s': 0.45,
      'QTs+': 1.0, 'Q9s': 0.35,
      'JTs': 1.0, 'J9s': 0.45,
      'T9s': 0.9, '98s': 0.75, '87s': 0.65, '76s': 0.5, '65s': 0.35,
      'AQo+': 1.0, 'AJo': 0.75, 'KQo': 0.85
    }),
    HJ: parseRangeSpec({
      '55+': 1.0, '22-44': 0.75,
      'A8s+': 1.0, 'A2s-A7s': 0.9,
      'K9s+': 1.0, 'K8s': 0.45,
      'Q9s+': 1.0, 'J9s+': 1.0,
      'T9s': 1.0, 'T8s': 0.5, '98s': 0.95, '87s': 0.85, '76s': 0.75, '65s': 0.6, '54s': 0.4,
      'AJo+': 1.0, 'ATo': 0.65, 'KQo': 1.0, 'KJo': 0.65, 'QJo': 0.45
    }),
    CO: parseRangeSpec({
      '22+': 1.0,
      'A2s+': 1.0,
      'K6s+': 1.0, 'K4s-K5s': 0.55,
      'Q8s+': 1.0, 'Q6s-Q7s': 0.5,
      'J8s+': 1.0, 'J7s': 0.45,
      'T8s+': 1.0, '97s+': 0.9, '86s+': 0.8, '76s': 1.0, '65s': 0.9, '54s': 0.8, '75s': 0.4,
      'ATo+': 1.0, 'A9o': 0.55,
      'KTo+': 1.0, 'QTo+': 0.9, 'JTo': 0.85
    }),
    BTN: parseRangeSpec({
      '22+': 1.0,
      'A2s+': 1.0,
      'K2s+': 1.0,
      'Q4s+': 1.0, 'Q2s-Q3s': 0.6,
      'J6s+': 1.0, 'J4s-J5s': 0.55,
      'T6s+': 1.0, '96s+': 1.0, '85s+': 0.9, '75s+': 0.9, '64s+': 0.85, '54s': 1.0, '53s': 0.65, '43s': 0.5,
      'A7o+': 1.0, 'A4o-A6o': 0.7, 'A2o-A3o': 0.45,
      'K9o+': 1.0, 'K8o': 0.6,
      'Q9o+': 1.0, 'J9o+': 0.9, 'T9o': 0.85, '98o': 0.55
    }),
    SB: parseRangeSpec({
      '22+': 1.0,
      'A2s+': 1.0,
      'K4s+': 1.0, 'K2s-K3s': 0.55,
      'Q6s+': 1.0, 'J7s+': 1.0, 'T7s+': 1.0,
      '96s+': 0.9, '86s+': 0.85, '75s+': 0.8, '65s': 0.95, '54s': 0.9,
      'A8o+': 1.0, 'A5o': 0.65, 'A6o-A7o': 0.55,
      'KTo+': 1.0, 'K9o': 0.65, 'QTo+': 0.95, 'JTo': 0.9, 'T9o': 0.55
    }),
    HU_BTN: parseRangeSpec({
      '22+': 1.0,
      'A2s+': 1.0, 'K2s+': 1.0, 'Q2s+': 1.0, 'J3s+': 1.0, 'T4s+': 1.0,
      '95s+': 1.0, '84s+': 0.95, '74s+': 0.95, '63s+': 0.9, '53s+': 0.9, '43s': 0.85,
      'A2o+': 1.0, 'K5o+': 1.0, 'Q7o+': 1.0, 'J7o+': 0.9, 'T7o+': 0.85,
      '97o+': 0.8, '87o': 0.75, '76o': 0.6
    })
  };

  // ==================== 2. 面对 Open Raise 时的 200BB 防守/3-Bet 策略 ====================
  // 返回针对具体位置场景下每手牌的 { raise: freq, call: freq, fold: freq }
  const VS_OPEN_PROFILES = {
    // 有利位置(IP: CO/BTN) 面对前位/中位 Open: 200BB下保留适度同花牌与口袋对冷跟注(Set-mining + 坚果潜力)，线性+极化3-Bet
    IP_VS_EP: {
      raise: parseRangeSpec({
        'QQ+': 1.0, 'JJ': 0.75, 'TT': 0.45,
        'AKs': 1.0, 'AQs': 0.8, 'AJs': 0.45, 'A4s-A5s': 0.75,
        'KQs': 0.55, 'QJs': 0.3, 'JTs': 0.3, '98s': 0.25, '87s': 0.25, '76s': 0.25,
        'AKo': 1.0, 'AQo': 0.55
      }),
      call: parseRangeSpec({
        'JJ': 0.25, 'TT': 0.55, '22-99': 0.85, // 200BB IP Set-mining 高隐含赔率！
        'AQs': 0.2, 'AJs': 0.55, 'ATs': 0.85, 'A2s-A5s': 0.25, 'A6s-A9s': 0.45,
        'KQs': 0.45, 'KJs': 0.85, 'KTs': 0.75,
        'QJs': 0.7, 'QTs': 0.7, 'JTs': 0.7,
        'T9s': 0.85, '98s': 0.7, '87s': 0.7, '76s': 0.65, '65s': 0.55,
        'AQo': 0.45
      })
    },
    // BTN 面对 CO Open: 更宽的 3-Bet 与 IP 跟注
    BTN_VS_LP: {
      raise: parseRangeSpec({
        'JJ+': 1.0, 'TT': 0.75, '99': 0.45,
        'AJs+': 1.0, 'ATs': 0.6, 'A2s-A5s': 0.85, 'A8s-A9s': 0.4,
        'KQs': 0.9, 'KJs': 0.6, 'K9s': 0.4,
        'QJs': 0.55, 'JTs': 0.45, 'T9s': 0.35, '98s': 0.35, '87s': 0.35, '76s': 0.3, '65s': 0.3,
        'AQo+': 1.0, 'AJo': 0.65, 'KQo': 0.7
      }),
      call: parseRangeSpec({
        'TT': 0.25, '99': 0.55, '22-88': 0.9,
        'ATs': 0.4, 'A6s-A9s': 0.55, 'A2s-A5s': 0.15,
        'KQs': 0.1, 'KJs': 0.4, 'KTs': 0.85, 'K9s': 0.45,
        'QJs': 0.45, 'QTs': 0.85, 'Q9s': 0.55,
        'JTs': 0.55, 'J9s': 0.7, 'T9s': 0.65, 'T8s': 0.55,
        '98s': 0.65, '87s': 0.65, '76s': 0.65, '65s': 0.6, '54s': 0.55,
        'AJo': 0.25, 'KQo': 0.3
      })
    },
    // SB 面对 Open: 200BB OOP 避免冷跟注被BB挤压，采用 3-Bet or Fold 为主策略！
    SB_VS_OPEN: {
      raise: parseRangeSpec({
        'TT+': 1.0, '99': 0.8, '88': 0.6, '77': 0.4,
        'ATs+': 1.0, 'A4s-A5s': 0.85, 'A2s-A3s': 0.45, 'A8s-A9s': 0.45,
        'KTs+': 0.9, 'QTs+': 0.75, 'JTs': 0.75,
        'T9s': 0.5, '98s': 0.4, '87s': 0.35,
        'AQo+': 1.0, 'AJo': 0.55, 'KQo': 0.75
      }),
      call: parseRangeSpec({}) // SB 严格执行 3-Bet or Fold
    },
    // BB 面对 BTN/CO 偷盲 Open: 极佳底池赔率 + 关门行动权 -> 宽防守 + 极化 3-Bet
    BB_VS_STEAL: {
      raise: parseRangeSpec({
        'TT+': 1.0, '99': 0.75, '88': 0.4,
        'AJs+': 1.0, 'ATs': 0.65, 'A2s-A5s': 0.8,
        'KQs': 0.9, 'KJs': 0.65, 'QJs': 0.65, 'JTs': 0.55,
        'T9s': 0.4, '98s': 0.4, '87s': 0.35, '76s': 0.35, '65s': 0.35, '54s': 0.35,
        'K5s-K7s': 0.3, 'Q6s-Q7s': 0.25,
        'AQo+': 1.0, 'AJo': 0.55, 'KQo': 0.65, 'A5o': 0.3
      }),
      call: parseRangeSpec({
        '99': 0.25, '88': 0.6, '22-77': 1.0,
        'ATs': 0.35, 'A6s-A9s': 1.0, 'A2s-A5s': 0.2,
        'KQs': 0.1, 'KJs': 0.35, 'K8s-KTs': 1.0, 'K2s-K7s': 0.7,
        'QJs': 0.35, 'Q8s-QTs': 1.0, 'Q4s-Q7s': 0.65,
        'JTs': 0.45, 'J7s-J9s': 1.0, 'J5s-J6s': 0.5,
        'T9s': 0.6, 'T7s-T8s': 1.0, 'T6s': 0.55,
        '98s': 0.6, '96s-97s': 0.9, '87s': 0.65, '85s-86s': 0.8,
        '76s': 0.65, '75s': 0.75, '65s': 0.65, '64s': 0.65, '54s': 0.65, '53s': 0.5, '43s': 0.45,
        'AJo': 0.45, 'A7o-ATo': 0.95, 'A2o-A6o': 0.65,
        'KQo': 0.35, 'K9o-KJo': 0.95, 'K8o': 0.5,
        'Q9o-QJo': 0.9, 'J9o-JTo': 0.9, 'T8o-T9o': 0.8, '98o': 0.7, '87o': 0.5
      })
    },
    // BB 面对 EP/MP Open: 收紧杂色劣势牌，保留同花与对子高隐含赔率组合
    BB_VS_EP: {
      raise: parseRangeSpec({
        'QQ+': 1.0, 'JJ': 0.65,
        'AKs': 1.0, 'AQs': 0.75, 'A4s-A5s': 0.6,
        'KQs': 0.35, 'T9s': 0.25, '98s': 0.25, '87s': 0.2,
        'AKo': 1.0, 'AQo': 0.35
      }),
      call: parseRangeSpec({
        'JJ': 0.35, '22-TT': 0.95,
        'AQs': 0.25, 'A9s-AJs': 0.95, 'A2s-A8s': 0.75,
        'KQs': 0.65, 'K9s-KJs': 0.9, 'K7s-K8s': 0.45,
        'Q9s-QJs': 0.9, 'J9s-JTs': 0.9,
        'T8s-T9s': 0.8, '98s': 0.75, '87s': 0.75, '76s': 0.75, '65s': 0.7, '54s': 0.6,
        'AQo': 0.65, 'AJo': 0.65, 'KQo': 0.75
      })
    }
  };

  // ==================== 3. 面对 3-Bet 时的 200BB 防守与 4-Bet 策略 ====================
  // 200BB 下绝不能拿 QQ/AK 无脑翻前 5-Bet 全下 200BB（除非对手是疯鱼）！4-Bet 范围更极化，同花好牌与对子可跟注 3-Bet
  const VS_3BET_200BB = {
    IP: {
      raise: parseRangeSpec({
        'KK+': 1.0, 'QQ': 0.55,
        'AKs': 0.9, 'AQs': 0.25, 'A4s-A5s': 0.65, 'KTs': 0.2, '76s': 0.2,
        'AKo': 0.75
      }),
      call: parseRangeSpec({
        'QQ': 0.45, '66-JJ': 0.95, '22-55': 0.55, // 200BB IP Set-mining 赔率充足(跟注约6BB赢200BB，满足20倍规则)
        'AKs': 0.1, 'AQs': 0.75, 'ATs-AJs': 0.95, 'A2s-A5s': 0.35, 'A8s-A9s': 0.45,
        'KJs-KQs': 0.95, 'KTs': 0.65,
        'QTs-QJs': 0.9, 'JTs': 0.95,
        'T9s': 0.85, '98s': 0.85, '87s': 0.8, '76s': 0.7, '65s': 0.55,
        'AKo': 0.25, 'AQo': 0.7
      })
    },
    OOP: {
      raise: parseRangeSpec({
        'KK+': 1.0, 'QQ': 0.7, 'JJ': 0.25,
        'AKs': 1.0, 'AQs': 0.35, 'A4s-A5s': 0.7, 'A3s': 0.3,
        'AKo': 0.85
      }),
      call: parseRangeSpec({
        'QQ': 0.3, 'JJ': 0.75, '77-TT': 0.85,
        'AQs': 0.65, 'AJs': 0.85, 'ATs': 0.65,
        'KQs': 0.85, 'KJs': 0.65, 'QJs': 0.7, 'JTs': 0.75,
        'T9s': 0.65, '98s': 0.6, '87s': 0.5,
        'AQo': 0.45
      })
    }
  };

  /**
   * 查询翻前 GTO 基准动作频率 { fold, call, raise, raiseSizeBB, scenarioTitle, note }
   */
  function getPreflopGTOFrequencies(params) {
    const { comboKey, heroPos, isHeadsUp, raiseCount, openerPos, isHeroIP, toCallBB, potBB, currentBetBB } = params;

    // 1. 无人加注 (Unopened / Limped -> RFI 或 BB 面对平跟隔离)
    if (raiseCount === 0) {
      if (heroPos === 'BB' && toCallBB <= 0.01) {
        const bbIsoMap = parseRangeSpec({
          '88+': 1.0, '66-77': 0.55,
          'ATs+': 1.0, 'A8s-A9s': 0.60, 'A4s-A5s': 0.50,
          'KJs+': 1.0, 'KTs': 0.65, 'QJs': 1.0, 'QTs': 0.55, 'JTs': 0.70, 'T9s': 0.45,
          'AJo+': 1.0, 'KQo': 1.0
        });
        const isoFreq = bbIsoMap[comboKey] || 0;
        const isoSize = isHeadsUp ? 3.5 : 4.0;
        return {
          raise: isoFreq,
          call: +(1 - isoFreq).toFixed(2),
          fold: 0,
          raiseSizeBB: isoSize,
          activeRange: bbIsoMap,
          scenarioTitle: `${isHeadsUp ? 'HU BB' : 'BB'} 面对平跟 (vs Limp · 隔离或免费看牌)`,
          note: '大盲位面对对手平跟(Limp)已拥有免费看翻牌权利：仅用强价值牌与少量优质同花构建极化隔离加注(3.5~4BB)，其余边缘/中等牌直接免费过牌看翻牌实现胜率。'
        };
      }
      const rfiKey = isHeadsUp ? 'HU_BTN' : (RFI_200BB[heroPos] ? heroPos : 'CO');
      const rfiMap = RFI_200BB[rfiKey];
      const openFreq = rfiMap[comboKey] || 0;
      const openSize = heroPos === 'SB' && !isHeadsUp ? 3.0 : 2.5;
      return {
        raise: openFreq,
        call: toCallBB === 0 ? (1 - openFreq) : 0, // BB 无人加注可免费看牌
        fold: toCallBB === 0 ? 0 : (1 - openFreq),
        raiseSizeBB: openSize,
        activeRange: rfiMap,
        scenarioTitle: `${isHeadsUp ? 'HU BTN/SB' : heroPos} 200BB 率先开池 (RFI)`,
        note: heroPos === 'SB' && !isHeadsUp
          ? '200BB 小盲位翻后全程不利位置(OOP)，GTO 采用 3BB 较大开池尺度，尽量拒绝直接平跟(Limp)复杂多人底池。'
          : '200BB 深筹码下标准开池尺度为 2.5BB；越靠后位(CO/BTN)，同花连张与同花Axs因深筹码坚果潜力与位置优势，入池频率显著提升。'
      };
    }

    // 2. 面对 1 次 Open Raise (vs 2-Bet -> 3-Bet / Call / Fold)
    if (raiseCount === 1) {
      let profileKey = 'IP_VS_EP';
      if (heroPos === 'SB') profileKey = 'SB_VS_OPEN';
      else if (heroPos === 'BB') {
        profileKey = (openerPos === 'BTN' || openerPos === 'CO' || openerPos === 'SB' || isHeadsUp)
          ? 'BB_VS_STEAL'
          : 'BB_VS_EP';
      } else if (heroPos === 'BTN' && (openerPos === 'CO' || openerPos === 'HJ')) {
        profileKey = 'BTN_VS_LP';
      }

      const prof = VS_OPEN_PROFILES[profileKey];
      const rFreq = prof.raise[comboKey] || 0;
      const cFreq = Math.min(1 - rFreq, prof.call[comboKey] || 0);
      const fFreq = Math.max(0, 1 - rFreq - cFreq);
      // 200BB 3-Bet 尺度 (本街总注额): IP ~3.4x, OOP ~4.4x
      const openAmt = currentBetBB && currentBetBB > 1.0
        ? currentBetBB
        : Math.max(2.0, toCallBB + (heroPos === 'BB' ? 1.0 : heroPos === 'SB' ? 0.5 : 0));
      const threeBetSize = isHeroIP ? +(openAmt * 3.4).toFixed(1) : +(openAmt * 4.4).toFixed(1);

      // 合并对手/英雄继续范围供蒙特卡洛估算
      const contRange = {};
      for (const k in prof.raise) contRange[k] = (contRange[k] || 0) + prof.raise[k];
      for (const k in prof.call) contRange[k] = Math.min(1, (contRange[k] || 0) + prof.call[k]);

      return {
        raise: rFreq,
        call: cFreq,
        fold: fFreq,
        raiseSizeBB: threeBetSize,
        activeRange: contRange,
        scenarioTitle: `${heroPos} 面对 ${openerPos || '前位'} 开池 (200BB vs Open)`,
        note: isHeroIP
          ? '200BB 有利位置面对开池：3-Bet 尺度约 3.4x；中小口袋对与同花连张满足“隐含赔率 20 倍法则”，具备极佳冷跟注(Call)价值。'
          : (heroPos === 'SB'
            ? '小盲位(SB)在 200BB 下应严格执行“3-Bet 或 弃牌”策略，尺度加大至 ~4.4x 以降低对手位置实现率。'
            : '大盲位(BB)拥有底池赔率与关门权，需宽范围防守，并用强牌+同花Axs/同花连张构建 ~4.4x 极化 3-Bet。')
      };
    }

    // 3. 面对 3-Bet (vs 3-Bet -> 4-Bet / Call / Fold)
    if (raiseCount === 2) {
      const prof = isHeroIP ? VS_3BET_200BB.IP : VS_3BET_200BB.OOP;
      const rFreq = prof.raise[comboKey] || 0;
      const cFreq = Math.min(1 - rFreq, prof.call[comboKey] || 0);
      const fFreq = Math.max(0, 1 - rFreq - cFreq);
      const currentBet = currentBetBB && currentBetBB > 2.5 ? currentBetBB : (toCallBB + 2.5);
      const fourBetSize = isHeroIP ? +(currentBet * 2.4).toFixed(1) : +(currentBet * 2.75).toFixed(1);

      const contRange = {};
      for (const k in prof.raise) contRange[k] = (contRange[k] || 0) + prof.raise[k];
      for (const k in prof.call) contRange[k] = Math.min(1, (contRange[k] || 0) + prof.call[k]);

      return {
        raise: rFreq,
        call: cFreq,
        fold: fFreq,
        raiseSizeBB: fourBetSize,
        activeRange: contRange,
        scenarioTitle: `${heroPos} 面对 3-Bet (${isHeroIP ? '有利位置 IP' : '不利位置 OOP'} 200BB)`,
        note: '200BB 深筹码面对 3-Bet 切忌用 AKo/QQ 盲目推光 200BB！4-Bet 应围绕 KK+/AKs 价值核心搭配 A5s/A4s 阻断牌诈唬，保留同花好牌与中大对子跟注打翻后。'
      };
    }

    // 4. 面对 4-Bet 及以上 (200BB 极端超强范围：仅 KK+, AKs 高频继续，AA 才愿意轻松打光 200BB)
    const vs4BetRaise = parseRangeSpec({ 'AA': 1.0, 'KK': 0.55, 'AKs': 0.25, 'A5s': 0.15 });
    const vs4BetCall = parseRangeSpec({ 'KK': 0.45, 'QQ': 0.75, 'JJ': 0.35, 'AKs': 0.75, 'AQs': 0.35, 'AKo': 0.45 });
    const rFreq = vs4BetRaise[comboKey] || 0;
    const cFreq = Math.min(1 - rFreq, vs4BetCall[comboKey] || 0);
    const fFreq = Math.max(0, 1 - rFreq - cFreq);
    return {
      raise: rFreq,
      call: cFreq,
      fold: fFreq,
      raiseSizeBB: Math.min(200, +(potBB + toCallBB * 2.5).toFixed(1)),
      activeRange: Object.assign({}, vs4BetRaise, vs4BetCall),
      scenarioTitle: `${heroPos} 面对 4-Bet+ 200BB 超深筹码极窄对抗`,
      note: '200BB 翻前 5-Bet 全下在均衡状态下几乎只有 AA（少量 KK 与 A5s 阻断诈唬）！QQ 与 AKo 面对紧手 200BB 5-Bet 全下甚至需要弃牌，这是 200BB 与 100BB 最大的生死分水岭。'
    };
  }

  /**
   * 估算对手在当前翻前行动线下的合理底牌范围，用于翻后 Range-vs-Hand 蒙特卡洛胜率计算
   */
  function estimateVillainRange(archetypeId, pos, raiseCount, wasAggressor) {
    let base = {};
    if (raiseCount <= 1 && !wasAggressor) {
      base = Object.assign({}, VS_OPEN_PROFILES.BB_VS_STEAL.call);
    } else if (raiseCount === 1 && wasAggressor) {
      base = Object.assign({}, RFI_200BB[pos] || RFI_200BB.CO);
    } else if (raiseCount === 2) {
      base = wasAggressor
        ? Object.assign({}, VS_OPEN_PROFILES.BTN_VS_LP.raise)
        : Object.assign({}, VS_3BET_200BB.IP.call);
    } else {
      base = parseRangeSpec({ 'TT+': 0.8, 'AQs+': 0.9, 'AKo': 0.9, 'A5s': 0.4 });
    }

    // 根据对手画像修正范围宽窄！这直接体现剥削理论中“对手范围重构(Range Construction)”
    if (archetypeId === 'STATION' || archetypeId === 'MANIAC') {
      // 松玩家包含大量边缘牌
      const looseAdd = parseRangeSpec({
        '22+': 0.8, 'A2s+': 0.9, 'K2s+': 0.75, 'Q4s+': 0.7, 'J6s+': 0.65,
        'T6s+': 0.65, '96s+': 0.6, '85s+': 0.55, '75s+': 0.55, '64s+': 0.5,
        'A2o+': 0.7, 'K7o+': 0.65, 'Q8o+': 0.6, 'J8o+': 0.55, 'T8o+': 0.5
      });
      for (const k in looseAdd) base[k] = Math.max(base[k] || 0, looseAdd[k]);
    } else if (archetypeId === 'NIT') {
      // 紧弱岩石只玩顶端强牌和口袋对
      const nitCap = parseRangeSpec({
        '22+': 0.9, 'ATs+': 1.0, 'KJs+': 0.9, 'QJs': 0.8, 'JTs': 0.8,
        'AQo+': 1.0, 'KQo': 0.7
      });
      const filtered = {};
      for (const k in base) {
        if (nitCap[k]) filtered[k] = Math.min(base[k], nitCap[k]);
      }
      if (Object.keys(filtered).length > 0) base = filtered;
    }
    return base;
  }

  global.PokerRanges200BB = {
    RFI_200BB,
    VS_OPEN_PROFILES,
    VS_3BET_200BB,
    parseRangeSpec,
    getPreflopGTOFrequencies,
    estimateVillainRange
  };
})(typeof window !== 'undefined' ? window : globalThis);
