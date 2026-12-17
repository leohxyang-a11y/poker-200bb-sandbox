/**
 * app.js
 * 主界面控制器：连接牌桌引擎、实时教练舱、13x13范围训练器、节点锁定计算器、万手模拟画布与理论学院
 */
(function () {
  'use strict';

  const Eval = window.PokerEvaluator;
  const Ranges = window.PokerRanges200BB;
  const Brain = window.PokerBrain;
  const Academy = window.PokerAcademyData;
  const TableEngine = window.PokerTableEngine;
  const Simulator = window.PokerSimulator;
  const STORAGE_KEY = 'poker_200bb_sandbox_pwa_v1';

  // ==================== 0. PWA 离线 Service Worker 注册 ====================
  if (
    'serviceWorker' in navigator &&
    (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  // ==================== 1. 顶部/底部标签页切换 ====================
  const navButtons = document.querySelectorAll('.nav-tab');
  const tabPanels = document.querySelectorAll('.tab-panel');
  navButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      navButtons.forEach(b => b.classList.remove('active'));
      tabPanels.forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      const target = document.getElementById(btn.dataset.tab);
      if (target) target.classList.add('active');
    });
  });

  // ==================== 2. 实战陪练牌桌控制器 ====================
  let currentLiveAdvice = null;
  let quizProgress = {}; // { [quizId]: { pickedId, isCorrect } }
  let drillState = { correct: 0, total: 0, current: null, answered: false };

  const table = new TableEngine({
    mode: '6MAX',
    rakeEnabled: false,
    coachMode: 'LIVE',
    onStateChange: handleTableStateChange
  });

  function saveAllState() {
    try {
      const payload = {
        v: 1,
        settings: {
          mode: table.mode,
          coachMode: table.coachMode,
          rakeEnabled: table.rakeEnabled
        },
        handNumber: table.handNumber,
        dealerIdx: table.dealerIdx,
        players: table.players.map(p => ({
          archetype: p.archetype,
          name: p.name,
          stackBB: p.stackBB,
          totalBuyInBB: p.totalBuyInBB,
          hud: p.hud
        })),
        heroStats: table.heroStats,
        sessionHistory: table.sessionHistory.slice(0, 30),
        drillScore: { correct: drillState.correct, total: drillState.total },
        quizProgress
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      // 忽略隐私模式或配额限制异常
    }
  }

  function loadSavedState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (!data || data.v !== 1) return;

      if (data.settings) {
        table.mode = data.settings.mode === 'HU' ? 'HU' : '6MAX';
        table.coachMode = data.settings.coachMode === 'EXAM' ? 'EXAM' : 'LIVE';
        table.rakeEnabled = !!data.settings.rakeEnabled;
      }

      const savedArchs = Array.isArray(data.players)
        ? data.players.slice(1).map(p => p.archetype)
        : null;
      table.initSeats(savedArchs);

      if (typeof data.handNumber === 'number') table.handNumber = data.handNumber;
      if (typeof data.dealerIdx === 'number') table.dealerIdx = data.dealerIdx % table.players.length;

      if (Array.isArray(data.players)) {
        for (let i = 0; i < Math.min(table.players.length, data.players.length); i++) {
          const sp = data.players[i];
          const tp = table.players[i];
          if (typeof sp.stackBB === 'number') tp.stackBB = sp.stackBB;
          if (typeof sp.totalBuyInBB === 'number') tp.totalBuyInBB = sp.totalBuyInBB;
          if (sp.name) tp.name = sp.name;
          if (sp.hud && typeof sp.hud === 'object') {
            tp.hud = Object.assign({}, tp.hud, sp.hud);
          }
        }
      }

      if (data.heroStats && typeof data.heroStats === 'object') {
        table.heroStats = Object.assign(table.heroStats, data.heroStats);
      }
      if (Array.isArray(data.sessionHistory)) {
        table.sessionHistory = data.sessionHistory.slice(0, 30);
      }
      if (data.drillScore) {
        drillState.correct = data.drillScore.correct || 0;
        drillState.total = data.drillScore.total || 0;
      }
      if (data.quizProgress && typeof data.quizProgress === 'object') {
        quizProgress = data.quizProgress;
      }

      document.getElementById('selTableMode').value = table.mode;
      document.getElementById('selCoachMode').value = table.coachMode;
      document.getElementById('selRakeMode').value = table.rakeEnabled ? '1' : '0';
      document.getElementById('lblDrillScore').textContent = `正确率: ${drillState.correct} / ${drillState.total}`;
    } catch (e) {
      // 存档损坏时回退默认状态
    }
  }

  function renderCardHtml(cardInt, small, hidden) {
    if (hidden || cardInt === undefined || cardInt === null) {
      return `<div class="playing-card ${small ? 'small' : ''} back"></div>`;
    }
    const r = Eval.RANKS[cardInt >> 2];
    const s = Eval.SUITS[cardInt & 3];
    const sym = Eval.SUIT_SYMBOLS[s];
    const rDisp = r === 'T' ? '10' : r;
    return `<div class="playing-card ${small ? 'small' : ''} suit-${s}"><span>${rDisp}</span><span>${sym}</span></div>`;
  }

  function renderSeatConfigDrawer() {
    const grid = document.getElementById('seatConfigGrid');
    grid.innerHTML = '';
    for (let i = 1; i < table.players.length; i++) {
      const p = table.players[i];
      const div = document.createElement('div');
      div.className = 'seat-cfg-item';
      const opts = Object.keys(Brain.ARCHETYPES).map(k => {
        const a = Brain.ARCHETYPES[k];
        return `<option value="${k}" ${p.archetype === k ? 'selected' : ''}>${a.name} — ${a.badge}</option>`;
      }).join('');
      div.innerHTML = `<label>座位 #${i} AI 角色：</label><select data-seat="${i}">${opts}</select>`;
      div.querySelector('select').addEventListener('change', e => {
        table.setSeatArchetype(i, e.target.value);
      });
      grid.appendChild(div);
    }
  }

  function handleTableStateChange() {
    renderTableUI();
    renderLogsAndKpis();
    renderLiveCoach();
    renderReviewHistory();
    saveAllState();
  }

  function renderTableUI() {
    document.getElementById('lblPotBB').textContent = `${table.potBB.toFixed(1)} BB`;
    const streetNames = ['翻前 Preflop', '翻牌圈 Flop', '转牌圈 Turn', '河牌圈 River', '摊牌结算'];
    document.getElementById('lblStreetBadge').textContent = table.handNumber === 0
      ? '准备开局'
      : (table.handOver ? '本手结束' : streetNames[table.street] || '');

    // 渲染公共牌
    const boardEl = document.getElementById('boardCardsContainer');
    let boardHtml = '';
    for (let i = 0; i < 5; i++) {
      if (i < table.board.length) {
        boardHtml += renderCardHtml(table.board[i], false, false);
      } else {
        boardHtml += '<div class="card-slot empty"></div>';
      }
    }
    boardEl.innerHTML = boardHtml;

    // 渲染座位
    const seatsEl = document.getElementById('seatsLayer');
    const n = table.players.length;
    let seatsHtml = '';

    for (let i = 0; i < n; i++) {
      const p = table.players[i];
      const isTurn = !table.handOver && table.actingIdx === i;
      const revealCards = p.isHero || (table.handOver && !p.folded && table.board.length === 5 && table.getActivePlayers().length > 1);
      const cardsHtml = p.holeCards.length === 2
        ? renderCardHtml(p.holeCards[0], true, !revealCards) + renderCardHtml(p.holeCards[1], true, !revealCards)
        : '<div class="card-slot empty" style="width:38px;height:54px"></div><div class="card-slot empty" style="width:38px;height:54px"></div>';

      let hudHtml = '';
      if (!p.isHero) {
        const rep = Brain.analyzeHudTendencies(p.hud);
        const vpipPct = p.hud.hands > 0 ? Math.round((p.hud.vpipCount / p.hud.hands) * 100) : 0;
        const pfrPct = p.hud.hands > 0 ? Math.round((p.hud.pfrCount / p.hud.hands) * 100) : 0;
        const fcbPct = p.hud.cbetFaced > 0 ? Math.round((p.hud.cbetFolded / p.hud.cbetFaced) * 100) : '-';
        const archInfo = Brain.ARCHETYPES[p.archetype];
        hudHtml = `
          <div class="hud-strip">
            <span>VPIP:${vpipPct}% PFR:${pfrPct}% FCB:${fcbPct}${fcbPct === '-' ? '' : '%'}</span>
            <span>(${p.hud.hands}手)</span>
            <div class="hud-tooltip">
              <strong style="color:${archInfo ? archInfo.color : '#38bdf8'}">${p.name}</strong><br/>
              样本置信权重 w = ${(rep.confidence * 100) | 0}% (${p.hud.hands}手)<br/>
              推断标签：<strong>${rep.leakTags.join(' / ')}</strong><br/>
              <hr style="border:none;border-top:1px solid #334155;margin:5px 0"/>
              ${archInfo ? archInfo.counterTip : ''}
            </div>
          </div>`;
      } else {
        const heroNet = +(p.stackBB - p.totalBuyInBB).toFixed(1);
        hudHtml = `
          <div class="hud-strip">
            <span>累计带入: ${p.totalBuyInBB.toFixed(0)} BB</span>
            <span style="color:${heroNet >= 0 ? '#34d399' : '#f87171'}">净盈亏: ${heroNet >= 0 ? '+' : ''}${heroNet} BB</span>
          </div>`;
      }

      const isDealer = i === table.dealerIdx;
      seatsHtml += `
        <div class="seat-pod seat-pos-${n}-${i} ${isTurn ? 'active-turn' : ''} ${p.folded ? 'folded' : ''}">
          <div class="seat-top-row">
            <span class="seat-name">${p.name}</span>
            <span class="pos-chip ${isDealer ? 'dealer' : ''}">${isDealer ? 'D · ' : ''}${p.pos || '-'}</span>
          </div>
          <div class="seat-mid-row">
            <div class="seat-cards">${cardsHtml}</div>
            <div class="seat-stack-info">
              <div class="stack-bb">${p.stackBB.toFixed(1)} BB</div>
              <div class="action-tag">${p.lastActionText || (p.streetBetBB > 0 ? '投入 ' + p.streetBetBB.toFixed(1) : '')}</div>
            </div>
          </div>
          ${hudHtml}
        </div>`;
    }
    seatsEl.innerHTML = seatsHtml;

    // 手机触屏支持：点按 AI HUD 条展开/收起对手剥削诊断气泡
    seatsEl.querySelectorAll('.hud-strip').forEach(strip => {
      if (!strip.querySelector('.hud-tooltip')) return;
      strip.addEventListener('click', e => {
        e.stopPropagation();
        const wasOpen = strip.classList.contains('hud-open');
        seatsEl.querySelectorAll('.hud-strip.hud-open').forEach(el => el.classList.remove('hud-open'));
        if (!wasOpen) strip.classList.add('hud-open');
      });
    });

    // 切换底部操作条
    const heroTurn = !table.handOver && table.actingIdx === 0;
    document.getElementById('nextHandBar').classList.toggle('hidden', !table.handOver);
    document.getElementById('heroActionBar').classList.toggle('hidden', !heroTurn);

    if (heroTurn) {
      const hero = table.players[0];
      const toCall = Math.min(hero.stackBB, Math.max(0, +(table.currentBetBB - hero.streetBetBB).toFixed(2)));
      document.getElementById('btnFold').disabled = toCall <= 0.005;
      document.getElementById('btnFold').style.opacity = toCall <= 0.005 ? '0.4' : '1';
      document.getElementById('btnCheckCall').textContent = toCall <= 0.005
        ? '过牌 Check (C)'
        : `跟注 ${toCall.toFixed(1)} BB (C)`;

      const maxTotalOnStreet = +(hero.streetBetBB + hero.stackBB).toFixed(1);
      const minTotalOnStreet = Math.min(maxTotalOnStreet, Math.max(1.0, +(table.currentBetBB + table.minRaiseIncrementBB).toFixed(1)));

      const canRaise = maxTotalOnStreet > table.currentBetBB + 0.01;
      document.getElementById('btnBetRaise').disabled = !canRaise;
      document.getElementById('sizingControls').classList.toggle('hidden', !canRaise);
      currentLiveAdvice = table.getHeroLiveCoachAdvice();

      if (canRaise) {
        const advice = currentLiveAdvice;
        const isExam = table.coachMode === 'EXAM';
        const btnRec = document.getElementById('btnRecSize');
        let recTotal = minTotalOnStreet;

        if (btnRec) {
          btnRec.classList.toggle('hidden', isExam);
        }

        if (!isExam && advice) {
          // 统一口径：strategy.exploit.sizeBB 本身即为【本街总注额】，不再叠加 hero.streetBetBB
          recTotal = Math.min(maxTotalOnStreet, Math.max(minTotalOnStreet, +advice.strategy.exploit.sizeBB.toFixed(1)));
          if (btnRec) {
            if (advice.strategy.isExploitSizeShifted) {
              btnRec.textContent = `剥削推荐 ${recTotal.toFixed(1)}BB`;
              btnRec.title = `GTO 基准: ${advice.strategy.gto.sizeBB.toFixed(1)} BB | 剥削推荐: ${recTotal.toFixed(1)} BB`;
            } else {
              btnRec.textContent = `教练推荐 ${recTotal.toFixed(1)}BB`;
              btnRec.title = `GTO 与教练推荐一致: ${recTotal.toFixed(1)} BB`;
            }
          }
        }

        const rng = document.getElementById('rngBetSize');
        const num = document.getElementById('numBetSize');
        rng.min = minTotalOnStreet;
        rng.max = maxTotalOnStreet;
        rng.value = recTotal.toFixed(1);
        num.min = minTotalOnStreet;
        num.max = maxTotalOnStreet;
        num.value = recTotal.toFixed(1);
        updateRaiseButtonLabel(recTotal, table.currentBetBB);
      }
    } else {
      currentLiveAdvice = null;
    }
  }

  function updateRaiseButtonLabel(val, curBet) {
    const verb = curBet <= 0.01 ? '下注 Bet' : '加注至 Raise';
    document.getElementById('btnBetRaise').textContent = `${verb} ${(+val).toFixed(1)} BB (R)`;
  }

  function renderLogsAndKpis() {
    const hero = table.players[0];
    const net = +(hero.stackBB - hero.totalBuyInBB).toFixed(1);
    document.getElementById('kpiHandNum').textContent = table.handNumber;
    const netEl = document.getElementById('kpiNetProfit');
    netEl.textContent = `${net >= 0 ? '+' : ''}${net} BB`;
    netEl.style.color = net >= 0 ? '#34d399' : '#f87171';
    document.getElementById('kpiTopUps').textContent = table.heroStats.autoTopUpCount;

    // 同步手机端顶部精简 KPI
    const mHand = document.getElementById('mKpiHandNum');
    const mNet = document.getElementById('mKpiNetProfit');
    const mTop = document.getElementById('mKpiTopUps');
    if (mHand) mHand.textContent = table.handNumber;
    if (mNet) {
      mNet.textContent = `${net >= 0 ? '+' : ''}${net}BB`;
      mNet.style.color = net >= 0 ? '#34d399' : '#f87171';
    }
    if (mTop) mTop.textContent = table.heroStats.autoTopUpCount;
    const avgLoss = table.heroStats.decisionsCount > 0
      ? (table.heroStats.totalEvLossBB / table.heroStats.decisionsCount).toFixed(2)
      : '0.00';
    document.getElementById('kpiAvgLoss').textContent = `${avgLoss} BB`;

    const gc = table.heroStats.gradeCounts;
    document.getElementById('lblGradeSummary').textContent =
      `评级统计: S(${gc.S}) · A(${gc.A}) · B(${gc.B}) · C(${gc.C}) · D(${gc.D})`;

    const logList = document.getElementById('actionLogList');
    logList.innerHTML = table.logs.map(l => `<div class="log-item ${l.type}">${l.text}</div>`).join('');
    logList.scrollTop = logList.scrollHeight;
  }

  function updateMobileCoachSummary(text) {
    const el = document.getElementById('mobileCoachSummaryText');
    if (el) el.textContent = text;
  }

  function renderLiveCoach() {
    const body = document.getElementById('liveCoachBody');
    const modeTag = document.getElementById('coachModeTag');
    modeTag.textContent = table.coachMode === 'LIVE' ? '实时导航开启' : '实战盲测模式';

    if (table.handOver) {
      body.innerHTML = `<div class="empty-coach-hint">本手牌已结束。请查看下方<strong>逐街动作评分与复盘诊断</strong>，或按空格键发下一手牌继续训练！</div>`;
      const lastRev = table.heroDecisionReviews[table.heroDecisionReviews.length - 1];
      updateMobileCoachSummary(
        lastRev
          ? `本手复盘就绪 · 末街 ${lastRev.gradeInfo.grade} 级 (${lastRev.gradeInfo.label}) · 点击展开`
          : '本手已结束 · 点击查看逐街复盘诊断'
      );
      return;
    }

    if (table.actingIdx !== 0) {
      body.innerHTML = `<div class="empty-coach-hint">等待桌上 AI 对手行动中...</div>`;
      updateMobileCoachSummary('等待桌上 AI 行动中 · 点击查看历史复盘');
      return;
    }

    if (table.coachMode === 'EXAM') {
      body.innerHTML = `
        <div class="empty-coach-hint">
          🔒 <strong>盲测考核进行中</strong>：当前已隐藏实时 GTO 频率与剥削答案。<br/>
          请观察桌面底池赔率、位置与对手 HUD 独立做出正 EV 决策！本手结束后将自动揭晓全部街道评分。
        </div>`;
      updateMobileCoachSummary('🔒 盲测模式进行中 · 独立决策，局后揭晓评分');
      return;
    }

    const advice = currentLiveAdvice || table.getHeroLiveCoachAdvice();
    if (!advice) return;
    const { ctx, strategy } = advice;
    const m = strategy.math;
    const exp = strategy.exploit;
    const bestAct = exp.raise >= exp.call && exp.raise >= exp.fold
      ? `加注/下注 ${exp.sizeLabel}`
      : (exp.call >= exp.fold ? (ctx.toCallBB > 0 ? '跟注' : '过牌') : '弃牌');
    updateMobileCoachSummary(`教练建议: ${bestAct} · 胜率 ${(strategy.equity * 100).toFixed(0)}% · 点看推导`);

    function buildFreqBar(obj) {
      let rPct = Math.max(0, Math.round((obj.raise || 0) * 100));
      let cPct = Math.max(0, Math.round((obj.call || 0) * 100));
      if (rPct + cPct > 100) {
        const over = rPct + cPct - 100;
        if (rPct >= cPct) rPct -= over;
        else cPct -= over;
      }
      const fPct = Math.max(0, 100 - rPct - cPct);
      return `
        <div class="freq-bar">
          ${rPct > 0 ? `<div class="seg-raise" style="width:${rPct}%">${rPct >= 12 ? (ctx.toCallBB > 0 ? '加注 ' : '下注 ') + rPct + '%' : ''}</div>` : ''}
          ${cPct > 0 ? `<div class="seg-call" style="width:${cPct}%">${cPct >= 12 ? (ctx.toCallBB > 0 ? '跟注 ' : '过牌 ') + cPct + '%' : ''}</div>` : ''}
          ${fPct > 0 ? `<div class="seg-fold" style="width:${fPct}%">${fPct >= 12 ? '弃牌 ' + fPct + '%' : ''}</div>` : ''}
        </div>`;
    }

    function buildBlockerCardHtml(blk) {
      if (!blk) return '';
      const tagHtml = (blk.tags || []).map(t => `<span class="blk-tag">${t}</span>`).join('');
      return `
        <div class="blocker-card">
          <div class="blocker-head">
            <span>🧱 <strong>阻挡牌与反向阻挡</strong></span>
            <span class="blk-badge ${blk.badgeClass || 'blk-neutral'}">${blk.badgeText || '中性阻挡'}</span>
          </div>
          <div class="blk-tags">${tagHtml}</div>
          <div class="blk-desc">${blk.summary || ''}</div>
        </div>`;
    }

    const expSizeRightHtml = strategy.isExploitSizeShifted
      ? `剥削尺度: <strong style="color:#f5b942">${strategy.exploit.sizeLabel}</strong>`
      : `教练尺度: <strong style="color:#34d399">${strategy.exploit.sizeLabel} (与GTO一致)</strong>`;

    body.innerHTML = `
      <div class="coach-metrics-mini">
        <div class="m-cell"><span>范围胜率 Equity</span><strong>${(strategy.equity * 100).toFixed(1)}%</strong></div>
        <div class="m-cell"><span>所需胜率 Odds</span><strong>${ctx.toCallBB > 0 ? (m.requiredEquity * 100).toFixed(1) + '%' : '免费看牌'}</strong></div>
        <div class="m-cell"><span>防守频率 MDF</span><strong>${ctx.toCallBB > 0 ? (m.mdf * 100).toFixed(0) + '%' : '--'}</strong></div>
        <div class="m-cell"><span>有效 SPR / 几何</span><strong>${m.spr} / ${(m.geoFraction * 100).toFixed(0)}%</strong></div>
      </div>

      ${buildBlockerCardHtml(strategy.blocker)}

      <div class="freq-bar-group">
        <div class="freq-bar-title">
          <span>🛡️ <strong>GTO 均衡基准</strong> (${strategy.gto.title})</span>
          <span>推荐尺度: <strong>${strategy.gto.sizeLabel}</strong></span>
        </div>
        ${buildFreqBar(strategy.gto)}
        <div class="coach-note-box">${strategy.gto.reasoning}</div>
      </div>

      <div class="freq-bar-group">
        <div class="freq-bar-title">
          <span>⚔️ <strong>贝叶斯动态剥削</strong> (vs ${ctx.villainName} · 置信度 ${(strategy.hudReport.confidence * 100) | 0}%)</span>
          <span>${expSizeRightHtml}</span>
        </div>
        ${buildFreqBar(strategy.exploit)}
        <div class="coach-note-box exploit">${strategy.exploit.reasoning}</div>
      </div>

      <div class="ev-pills-row">
        ${ctx.toCallBB > 0 ? `<span class="ev-chip">EV(弃牌): <strong>0.00 BB</strong></span>` : ''}
        <span class="ev-chip">EV(${ctx.toCallBB > 0 ? '跟注' : '过牌'}): <strong>${strategy.evMap.call >= 0 ? '+' : ''}${strategy.evMap.call} BB</strong></span>
        <span class="ev-chip">EV(${ctx.toCallBB > 0 ? '加注' : '下注'}): <strong>${strategy.evMap.raise >= 0 ? '+' : ''}${strategy.evMap.raise} BB</strong></span>
      </div>`;
  }

  function renderReviewHistory() {
    const sel = document.getElementById('selHistoryHand');
    const prevVal = sel.value;
    let opts = `<option value="current">当前手牌 (#${table.handNumber}) 实时点评</option>`;
    for (const h of table.sessionHistory) {
      opts += `<option value="h_${h.handNumber}">第 #${h.handNumber} 手 (${h.heroPos} ${h.heroCombo} · 底池 ${h.potBB.toFixed(1)}BB)</option>`;
    }
    sel.innerHTML = opts;
    if (Array.from(sel.options).some(o => o.value === prevVal)) sel.value = prevVal;

    renderSelectedReviewList();
  }

  function renderSelectedReviewList() {
    const selVal = document.getElementById('selHistoryHand').value;
    const container = document.getElementById('decisionReviewList');

    // 若处于盲测模式且当前手牌未结束，暂不剧透当前手牌点评
    if (selVal === 'current' && table.coachMode === 'EXAM' && !table.handOver) {
      container.innerHTML = `<div class="muted-note">盲测进行中：本手牌结束后将统一揭晓你的逐街评分与 EV 复盘报告。</div>`;
      return;
    }

    let reviews = table.heroDecisionReviews;
    if (selVal !== 'current') {
      const num = parseInt(selVal.replace('h_', ''), 10);
      const found = table.sessionHistory.find(x => x.handNumber === num);
      reviews = found ? found.reviews : [];
    }

    if (!reviews || reviews.length === 0) {
      container.innerHTML = `<div class="muted-note">暂无玩家决策记录。</div>`;
      return;
    }

    function normalizeLegacyFreq(obj) {
      if (!obj) return null;
      let r = Math.max(0, Math.round((obj.raise || 0) * 100));
      let c = Math.max(0, Math.round((obj.call || 0) * 100));
      if (r + c > 100) {
        const over = r + c - 100;
        if (r >= c) r -= over;
        else c -= over;
      }
      const f = Math.max(0, 100 - r - c);
      return { raise: r, call: c, fold: f };
    }

    function buildReviewFreqRow(titleHtml, sizeText, freqs, facingBet, chosenType) {
      if (!freqs) return '';
      const raiseVerb = facingBet ? '加注' : '下注';
      const callVerb = facingBet ? '跟注' : '过牌';
      return `
        <div class="rf-row">
          <div class="rf-header">
            <span class="rf-title">${titleHtml}</span>
            ${sizeText ? `<span class="rf-size">尺度: <strong>${sizeText}</strong></span>` : ''}
          </div>
          <div class="rf-pills">
            <span class="rf-pill pill-raise ${chosenType === 'raise' ? 'is-chosen' : ''}">${raiseVerb} <strong>${freqs.raise}%</strong></span>
            <span class="rf-pill pill-call ${chosenType === 'call' ? 'is-chosen' : ''}">${callVerb} <strong>${freqs.call}%</strong></span>
            ${(facingBet || freqs.fold > 0) ? `<span class="rf-pill pill-fold ${chosenType === 'fold' ? 'is-chosen' : ''}">弃牌 <strong>${freqs.fold}%</strong></span>` : ''}
          </div>
          <div class="review-mini-bar">
            ${freqs.raise > 0 ? `<div class="seg-raise" style="width:${freqs.raise}%"></div>` : ''}
            ${freqs.call > 0 ? `<div class="seg-call" style="width:${freqs.call}%"></div>` : ''}
            ${freqs.fold > 0 ? `<div class="seg-fold" style="width:${freqs.fold}%"></div>` : ''}
          </div>
        </div>`;
    }

    container.innerHTML = reviews.map(r => {
      const g = r.gradeInfo || {};
      const facingBet = (r.toCallBB || 0) > 0.005;
      const gtoFreqs = g.gtoFreqs || (r.strategy ? normalizeLegacyFreq(r.strategy.gto) : null);
      const expFreqs = g.expFreqs || (r.strategy ? normalizeLegacyFreq(r.strategy.exploit) : null);
      const gtoSizeTxt = g.gtoSizeLabel || (r.strategy && r.strategy.gto ? r.strategy.gto.sizeLabel : '');
      const expSizeTxt = g.expSizeLabel || (r.strategy && r.strategy.exploit ? r.strategy.exploit.sizeLabel : '');
      const chosenType = g.chosenActionType || '';
      const blk = g.blocker || (r.strategy ? r.strategy.blocker : null);
      const chosenEvVal = typeof g.chosenEV === 'number' ? `${g.chosenEV >= 0 ? '+' : ''}${g.chosenEV.toFixed(2)} BB` : '--';
      const evLossVal = typeof g.evLoss === 'number' ? g.evLoss.toFixed(2) : '0.00';

      const freqPanelHtml = (gtoFreqs || expFreqs)
        ? `<div class="review-freq-panel">
             ${buildReviewFreqRow('🛡️ GTO 基准', gtoSizeTxt, gtoFreqs, facingBet, chosenType)}
             ${buildReviewFreqRow(`⚔️ 贝叶斯剥削${g.hudConfidencePct !== undefined ? ` (置信${g.hudConfidencePct}%)` : ''}`, expSizeTxt, expFreqs, facingBet, chosenType)}
           </div>`
        : '';

      const blockerHtml = blk
        ? `<div class="review-blocker-box">
             <div class="blocker-head">
               <span>🧱 <strong>阻挡牌分析</strong></span>
               <span class="blk-badge ${blk.badgeClass || 'blk-neutral'}">${blk.badgeText || '中性阻挡'}</span>
             </div>
             <div class="blk-tags">${(blk.tags || []).map(t => `<span class="blk-tag">${t}</span>`).join('')}</div>
             <div class="blk-desc">${blk.summary || ''}</div>
           </div>`
        : '';

      return `
        <div class="review-item">
          <div class="review-top">
            <strong>${r.streetName} · 你的动作：${r.heroActionDesc}</strong>
            <span class="grade-badge ${g.badgeClass}">${g.grade} · ${g.label}</span>
          </div>
          <div class="review-meta-row">
            <span>你的选择占比：GTO <strong>${Math.round((g.gtoFreq || 0) * 100)}%</strong> / 剥削 <strong>${Math.round((g.expFreq || 0) * 100)}%</strong></span>
            <span>节点 EV: <strong>${chosenEvVal}</strong> · EV 损失: <strong style="color:${g.evLoss > 0.5 ? '#fb923c' : '#34d399'}">-${evLossVal} BB</strong></span>
            ${g.equityPct !== undefined ? `<span>范围胜率: <strong>${g.equityPct}%</strong>${facingBet ? ` (需 ${g.requiredEqPct}%)` : ''}</span>` : ''}
          </div>
          ${freqPanelHtml}
          ${blockerHtml}
          <div style="margin:6px 0 5px;color:#e2e8f0">${g.summary}</div>
          <div style="font-size:11.5px;color:#93a7be">
            • <strong>GTO 逻辑</strong>：${g.gtoReasoning}<br/>
            • <strong>剥削逻辑</strong>：${g.exploitReasoning}
          </div>
        </div>`;
    }).join('');
  }

  // 绑定牌桌交互事件
  document.getElementById('btnDealHand').addEventListener('click', () => table.startNewHand());
  document.getElementById('selHistoryHand').addEventListener('change', renderSelectedReviewList);

  document.getElementById('selTableMode').addEventListener('change', e => {
    table.mode = e.target.value;
    table.heroStats = {
      handsPlayed: 0,
      decisionsCount: 0,
      gradeCounts: { S: 0, A: 0, B: 0, C: 0, D: 0 },
      totalEvLossBB: 0,
      profitCurve: [0],
      autoTopUpCount: 0
    };
    table.sessionHistory = [];
    table.heroDecisionReviews = [];
    table.logs = [];
    currentLiveAdvice = null;
    table.initSeats();
    renderSeatConfigDrawer();
    handleTableStateChange();
  });

  document.getElementById('selCoachMode').addEventListener('change', e => {
    table.coachMode = e.target.value;
    handleTableStateChange();
  });

  document.getElementById('selRakeMode').addEventListener('change', e => {
    table.rakeEnabled = e.target.value === '1';
    saveAllState();
  });

  // 手机端折叠设置栏与教练底部抽屉控制
  const mobileSettingsBtn = document.getElementById('btnToggleMobileSettings');
  if (mobileSettingsBtn) {
    mobileSettingsBtn.addEventListener('click', () => {
      document.getElementById('tableToolbar').classList.toggle('mobile-open');
    });
  }

  function setMobileCoachDrawer(open) {
    const drawer = document.getElementById('coachDrawerColumn');
    const backdrop = document.getElementById('mobileCoachBackdrop');
    if (!drawer || !backdrop) return;
    drawer.classList.toggle('drawer-open', open);
    backdrop.classList.toggle('hidden', !open);
  }

  const coachTrigger = document.getElementById('mobileCoachTrigger');
  const coachCloseBtn = document.getElementById('btnCloseMobileCoach');
  const coachBackdrop = document.getElementById('mobileCoachBackdrop');
  if (coachTrigger) coachTrigger.addEventListener('click', () => setMobileCoachDrawer(true));
  if (coachCloseBtn) coachCloseBtn.addEventListener('click', () => setMobileCoachDrawer(false));
  if (coachBackdrop) coachBackdrop.addEventListener('click', () => setMobileCoachDrawer(false));

  // 点击空白处收起触屏展开的 AI HUD 浮窗
  document.addEventListener('click', () => {
    document.querySelectorAll('.hud-strip.hud-open').forEach(el => el.classList.remove('hud-open'));
  });

  // 重置全部本地存档
  const resetAllBtn = document.getElementById('btnResetAllStorage');
  if (resetAllBtn) {
    resetAllBtn.addEventListener('click', () => {
      if (!window.confirm('确定清空全部本地存档（含筹码战绩、AI HUD样本、复盘记录、翻前快练与学院测验进度）并恢复 200BB 初始状态吗？')) {
        return;
      }
      try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
      table.mode = '6MAX';
      table.coachMode = 'LIVE';
      table.rakeEnabled = false;
      document.getElementById('selTableMode').value = '6MAX';
      document.getElementById('selCoachMode').value = 'LIVE';
      document.getElementById('selRakeMode').value = '0';
      table.heroStats = {
        handsPlayed: 0,
        decisionsCount: 0,
        gradeCounts: { S: 0, A: 0, B: 0, C: 0, D: 0 },
        totalEvLossBB: 0,
        profitCurve: [0],
        autoTopUpCount: 0
      };
      table.sessionHistory = [];
      table.logs = [];
      table.initSeats();
      drillState.correct = 0;
      drillState.total = 0;
      quizProgress = {};
      document.getElementById('lblDrillScore').textContent = '正确率: 0 / 0';
      renderSeatConfigDrawer();
      handleTableStateChange();
    });
  }

  document.getElementById('btnConfigSeats').addEventListener('click', () => {
    document.getElementById('seatConfigDrawer').classList.toggle('hidden');
  });
  document.getElementById('btnCloseSeatDrawer').addEventListener('click', () => {
    document.getElementById('seatConfigDrawer').classList.add('hidden');
  });

  document.getElementById('btnResetTable').addEventListener('click', () => {
    const archetypes = table.players.slice(1).map(p => p.archetype);
    table.heroStats = {
      handsPlayed: 0,
      decisionsCount: 0,
      gradeCounts: { S: 0, A: 0, B: 0, C: 0, D: 0 },
      totalEvLossBB: 0,
      profitCurve: [0],
      autoTopUpCount: 0
    };
    table.sessionHistory = [];
    table.logs = [];
    table.initSeats(archetypes);
    handleTableStateChange();
  });

  const rngBet = document.getElementById('rngBetSize');
  const numBet = document.getElementById('numBetSize');
  rngBet.addEventListener('input', () => {
    numBet.value = rngBet.value;
    updateRaiseButtonLabel(rngBet.value, table.currentBetBB);
  });
  numBet.addEventListener('input', () => {
    rngBet.value = numBet.value;
    updateRaiseButtonLabel(numBet.value, table.currentBetBB);
  });

  document.querySelectorAll('.btn-size').forEach(btn => {
    btn.addEventListener('click', () => {
      if (table.handOver || table.actingIdx !== 0) return;
      const hero = table.players[0];
      const maxTotal = +(hero.streetBetBB + hero.stackBB).toFixed(1);
      const minTotal = +rngBet.min;
      const mode = btn.dataset.pct;
      let target = minTotal;

      if (mode === 'allin') {
        target = maxTotal;
      } else if (mode === 'geo' && currentLiveAdvice) {
        const toCall = Math.max(0, table.currentBetBB - hero.streetBetBB);
        const potAfterCall = table.potBB + toCall;
        target = +(table.currentBetBB + potAfterCall * currentLiveAdvice.strategy.math.geoFraction).toFixed(1);
      } else if (mode === 'rec') {
        if (table.coachMode === 'EXAM' || !currentLiveAdvice) return;
        // 统一口径：strategy.exploit.sizeBB 本身即为本街总注额，与面板显示 100% 一致
        target = +currentLiveAdvice.strategy.exploit.sizeBB.toFixed(1);
      } else {
        const pct = parseFloat(mode);
        const toCall = Math.max(0, table.currentBetBB - hero.streetBetBB);
        const potAfterCall = table.potBB + toCall;
        target = +(table.currentBetBB + potAfterCall * pct).toFixed(1);
      }
      target = Math.min(maxTotal, Math.max(minTotal, +target.toFixed(1)));
      rngBet.value = target.toFixed(1);
      numBet.value = target.toFixed(1);
      updateRaiseButtonLabel(target, table.currentBetBB);
    });
  });

  document.getElementById('btnFold').addEventListener('click', () => {
    if (!table.handOver && table.actingIdx === 0) table.applyAction(0, 'fold', 0);
  });
  document.getElementById('btnCheckCall').addEventListener('click', () => {
    if (table.handOver || table.actingIdx !== 0) return;
    const toCall = Math.max(0, table.currentBetBB - table.players[0].streetBetBB);
    table.applyAction(0, toCall <= 0.005 ? 'check' : 'call', 0);
  });
  document.getElementById('btnBetRaise').addEventListener('click', () => {
    if (table.handOver || table.actingIdx !== 0) return;
    const minVal = parseFloat(rngBet.min) || 1.0;
    const maxVal = parseFloat(rngBet.max) || 200.0;
    const rawVal = parseFloat(numBet.value);
    const val = isNaN(rawVal) ? minVal : Math.min(maxVal, Math.max(minVal, rawVal));
    table.applyAction(0, table.currentBetBB <= 0.01 ? 'bet' : 'raise', val);
  });

  // 键盘快捷键支持 (Space 发牌, F 弃牌, C 过牌/跟注, R 下注/加注)
  document.addEventListener('keydown', e => {
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
    if (!document.getElementById('tab-table').classList.contains('active')) return;
    if (e.code === 'Space' && table.handOver) {
      e.preventDefault();
      table.startNewHand();
    } else if (!table.handOver && table.actingIdx === 0) {
      if (e.key === 'f' || e.key === 'F') document.getElementById('btnFold').click();
      else if (e.key === 'c' || e.key === 'C') document.getElementById('btnCheckCall').click();
      else if (e.key === 'r' || e.key === 'R') document.getElementById('btnBetRaise').click();
    }
  });

  // ==================== 3. TAB 2: 13x13 范围矩阵 & 闪电快练 & 节点锁定推演 ====================
  function getScenarioFreqForCombo(scenKey, combo) {
    if (scenKey.startsWith('RFI_')) {
      const pos = scenKey.replace('RFI_', '');
      const map = Ranges.RFI_200BB[pos === 'HU' ? 'HU_BTN' : pos] || {};
      const r = map[combo] || 0;
      return { raise: r, call: 0, fold: 1 - r };
    }
    if (scenKey.startsWith('VS_')) {
      const profKey = scenKey.slice(3);
      const prof = Ranges.VS_OPEN_PROFILES[profKey] || Ranges.VS_OPEN_PROFILES.IP_VS_EP;
      const r = prof.raise[combo] || 0;
      const c = Math.min(1 - r, prof.call[combo] || 0);
      return { raise: r, call: c, fold: Math.max(0, 1 - r - c) };
    }
    const isIP = scenKey === 'VS3B_IP';
    const prof3 = isIP ? Ranges.VS_3BET_200BB.IP : Ranges.VS_3BET_200BB.OOP;
    const r = prof3.raise[combo] || 0;
    const c = Math.min(1 - r, prof3.call[combo] || 0);
    return { raise: r, call: c, fold: Math.max(0, 1 - r - c) };
  }

  function render13x13Matrix() {
    const scenKey = document.getElementById('selRangeScenario').value;
    const matEl = document.getElementById('rangeMatrix13x13');
    matEl.innerHTML = '';

    let totalWeightedCombos = 0;
    for (let i = 12; i >= 0; i--) {
      for (let j = 12; j >= 0; j--) {
        let combo, weightCount;
        if (i === j) { combo = Eval.RANKS[i] + Eval.RANKS[j]; weightCount = 6; }
        else if (i > j) { combo = Eval.RANKS[i] + Eval.RANKS[j] + 's'; weightCount = 4; }
        else { combo = Eval.RANKS[j] + Eval.RANKS[i] + 'o'; weightCount = 12; }

        const freq = getScenarioFreqForCombo(scenKey, combo);
        totalWeightedCombos += (freq.raise + freq.call) * weightCount;

        const rPct = Math.round(freq.raise * 100);
        const cPct = Math.round((freq.raise + freq.call) * 100);
        const cell = document.createElement('div');
        cell.className = 'm-hand';
        cell.textContent = combo;
        cell.style.background = `linear-gradient(90deg, #d97706 0% ${rPct}%, #0284c7 ${rPct}% ${cPct}%, #1e293b ${cPct}% 100%)`;

        cell.addEventListener('click', () => {
          document.querySelectorAll('.m-hand').forEach(el => el.classList.remove('selected'));
          cell.classList.add('selected');
          showMatrixCellDetail(combo, freq, weightCount);
        });
        matEl.appendChild(cell);
      }
    }

    const pctTotal = ((totalWeightedCombos / 1326) * 100).toFixed(1);
    document.getElementById('lblRangeComboStat').textContent =
      `继续范围占比: ${pctTotal}% (${totalWeightedCombos.toFixed(0)} / 1326 组合)`;
  }

  function showMatrixCellDetail(combo, freq, weightCount) {
    const detail = document.getElementById('rangeCellDetail');
    const isPair = combo.length === 2;
    const isSuited = combo.endsWith('s');
    let tip = '';
    if (isPair) tip = '口袋对在 200BB 深筹码具备极高暗三条(Set-mining)隐含赔率，在有利位置面对小注可高频跟注，但无坚果前切忌在湿面打光单对。';
    else if (isSuited) tip = '同花手牌(仅 4 种花色组合)拥有翻后同花听牌与后门花权益实现加成；尤其是 Axs 能制作坚果同花清空对手次坚果花 200BB！';
    else tip = '非同花杂色牌(占 12 种组合，数量是同花牌的 3 倍！)在 200BB 最易遭遇被统治(Dominated)的反向隐含赔率，因此 GTO 对杂色牌筛选极严。';

    detail.innerHTML = `
      <strong>手牌 <code>${combo}</code> (${weightCount} 种具体组合)</strong> —
      加注频率: <strong style="color:#f59e0b">${Math.round(freq.raise * 100)}%</strong> |
      平跟频率: <strong style="color:#38bdf8">${Math.round(freq.call * 100)}%</strong> |
      弃牌频率: <strong>${Math.round(freq.fold * 100)}%</strong><br/>
      <span style="color:#93a7be;font-size:12px">💡 200BB 战略解析：${tip}</span>`;
  }

  document.getElementById('selRangeScenario').addEventListener('change', render13x13Matrix);

  // 翻前闪电刷题器
  const DRILL_SCENARIOS = [
    { key: 'RFI_UTG', name: 'UTG 枪口位率先行动 (200BB)' },
    { key: 'RFI_CO', name: 'CO 位率先行动 (200BB)' },
    { key: 'RFI_BTN', name: 'BTN 庄位率先行动 (200BB)' },
    { key: 'VS_IP_VS_EP', name: 'BTN 面对 UTG 开池 2.5BB (200BB)' },
    { key: 'VS_SB_VS_OPEN', name: 'SB 小盲面对 CO 开池 2.5BB (200BB)' },
    { key: 'VS_BB_VS_STEAL', name: 'BB 大盲面对 BTN 偷盲开池 (200BB)' },
    { key: 'VS3B_IP', name: 'BTN 开池后面对 SB 的 3-Bet (200BB)' }
  ];

  function generateNextDrill() {
    const scen = DRILL_SCENARIOS[(Math.random() * DRILL_SCENARIOS.length) | 0];
    const combo = Eval.ALL_169_KEYS[(Math.random() * Eval.ALL_169_KEYS.length) | 0];
    const freq = getScenarioFreqForCombo(scen.key, combo);
    drillState.current = { scen, combo, freq };
    drillState.answered = false;
    document.getElementById('drillPrompt').textContent = `情境：${scen.name} · 你的手牌为 【 ${combo} 】，GTO 主导动作是？`;
    document.getElementById('drillFeedback').innerHTML = '';
  }

  document.querySelectorAll('[data-drill]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!drillState.current || drillState.answered) return;
      drillState.answered = true;
      drillState.total++;
      const pick = btn.dataset.drill;
      const f = drillState.current.freq;
      const maxFreq = Math.max(f.raise, f.call, f.fold);
      const chosenFreq = f[pick];
      // 若玩家选的动作频率 >= 25% 或即为最大频率，则判为正确
      const ok = chosenFreq >= 0.25 || Math.abs(chosenFreq - maxFreq) < 0.05;
      if (ok) drillState.correct++;

      document.getElementById('lblDrillScore').textContent = `正确率: ${drillState.correct} / ${drillState.total}`;
      saveAllState();
      const fb = document.getElementById('drillFeedback');
      fb.innerHTML = ok
        ? `<span style="color:#34d399">✅ 回答正确！</span> <code>${drillState.current.combo}</code> 标准频率为：加注 ${(f.raise * 100) | 0}% / 跟注 ${(f.call * 100) | 0}% / 弃牌 ${(f.fold * 100) | 0}%。`
        : `<span style="color:#f87171">❌ 存在偏差！</span> <code>${drillState.current.combo}</code> 在此位置标准频率为：加注 ${(f.raise * 100) | 0}% / 跟注 ${(f.call * 100) | 0}% / 弃牌 ${(f.fold * 100) | 0}%。`;
    });
  });
  document.getElementById('btnNextDrill').addEventListener('click', generateNextDrill);

  // 博弈数学与 Node-Locking 推演计算器
  function updateCalculatorUI() {
    const P = parseFloat(document.getElementById('sldCalcPot').value);
    const B = parseFloat(document.getElementById('sldCalcBet').value);
    const S = parseFloat(document.getElementById('sldCalcStack').value);
    const N = parseInt(document.getElementById('selCalcStreets').value, 10);
    const lockFold = parseFloat(document.getElementById('sldLockFold').value) / 100;
    const lockBluff = parseFloat(document.getElementById('sldLockBluff').value) / 100;

    document.getElementById('valCalcPot').textContent = P;
    document.getElementById('valCalcBet').textContent = B;
    document.getElementById('valCalcBetPct').textContent = `${Math.round((B / P) * 100)}%`;
    document.getElementById('valCalcStack').textContent = S;
    document.getElementById('valCalcStreets').textContent = N;
    document.getElementById('valLockFold').textContent = `${Math.round(lockFold * 100)}%`;
    document.getElementById('valLockBluff').textContent = `${Math.round(lockBluff * 100)}%`;

    const m = Brain.computeMathMetrics(P, B, S, N);
    document.getElementById('calcMetricsGrid').innerHTML = `
      <div class="metric-tile">
        <div class="k">跟注所需胜率 (Pot Odds)</div>
        <div class="v">${(m.requiredEquity * 100).toFixed(1)}%</div>
        <div class="d">公式: B / (P + 2B)</div>
      </div>
      <div class="metric-tile">
        <div class="k">0-EV 诈唬门槛 (Alpha α)</div>
        <div class="v">${(m.alpha * 100).toFixed(1)}%</div>
        <div class="d">公式: B / (P + B)</div>
      </div>
      <div class="metric-tile">
        <div class="k">最小防守频率 (MDF)</div>
        <div class="v">${(m.mdf * 100).toFixed(1)}%</div>
        <div class="d">公式: P / (P + B) = 1 - α</div>
      </div>
      <div class="metric-tile">
        <div class="k">河牌极化最优诈唬占比</div>
        <div class="v">${(m.optimalBluffShare * 100).toFixed(1)}%</div>
        <div class="d">诈唬:价值 = ${B.toFixed(1)} : ${(P + B).toFixed(1)}</div>
      </div>
      <div class="metric-tile">
        <div class="k">当前筹码底池比 (SPR)</div>
        <div class="v">${m.spr}</div>
        <div class="d">S / P (${S} / ${P})</div>
      </div>
      <div class="metric-tile">
        <div class="k">${N} 条街几何全下尺度</div>
        <div class="v">${(m.geoFraction * 100).toFixed(1)}% 池</div>
        <div class="d">首街建议打 ${(P * m.geoFraction).toFixed(1)} BB</div>
      </div>`;

    // 节点锁定 1：纯空气诈唬 EV = F * P - (1 - F) * B
    const pureBluffEV = +(lockFold * P - (1 - lockFold) * B).toFixed(2);
    const bluffEl = document.getElementById('resBluffLock');
    if (pureBluffEV > 0.2) {
      bluffEl.innerHTML = `🔥 <strong>纯空气诈唬 EV = +${pureBluffEV} BB (暴利正期望！)</strong><br/>因为对手真实弃牌率 (${Math.round(lockFold * 100)}%) &gt; 盈亏平衡点 Alpha (${(m.alpha * 100).toFixed(1)}%)，<strong>最优节点锁定剥削：将你范围里所有 0% 胜率废牌 100% 全部下注偷池！</strong>`;
    } else if (pureBluffEV < -0.2) {
      bluffEl.innerHTML = `🛑 <strong>纯空气诈唬 EV = ${pureBluffEV} BB (亏损陷阱！)</strong><br/>因为对手太粘池，真实弃牌率 (${Math.round(lockFold * 100)}%) &lt; Alpha (${(m.alpha * 100).toFixed(1)}%)，<strong>最优节点锁定剥削：0% 纯空气诈唬，全部过牌放弃，改用强成牌重锤榨价值！</strong>`;
    } else {
      bluffEl.innerHTML = `⚖️ <strong>纯空气诈唬 EV ≈ ${pureBluffEV} BB (完美纳什均衡无差异)</strong>：对手防守恰好等于 MDF，空气诈唬无超额便宜可占，按 GTO 阻断牌混合即可。`;
    }

    // 节点锁定 2：抓诈牌跟注 EV = lockBluff * (P + 2B) - B
    const catchCallEV = +(lockBluff * (P + 2 * B) - B).toFixed(2);
    const catchEl = document.getElementById('resCatchLock');
    if (catchCallEV > 0.2) {
      catchEl.innerHTML = `🎯 <strong>抓诈牌跟注 EV = +${catchCallEV} BB (高收益抓诈！)</strong><br/>对手诈唬比例 (${Math.round(lockBluff * 100)}%) &gt; 所需胜率 (${(m.requiredEquity * 100).toFixed(1)}%)，<strong>最优节点锁定剥削：100% 跟注所有抓诈牌（顶对/中对绝不弃牌）！</strong>`;
    } else if (catchCallEV < -0.2) {
      catchEl.innerHTML = `🚨 <strong>抓诈牌跟注 EV = ${catchCallEV} BB (严重负期望！)</strong><br/>对手诈唬不足 (${Math.round(lockBluff * 100)}% &lt; 平衡值 ${(m.optimalBluffShare * 100).toFixed(1)}%)！<strong>最优节点锁定剥削：彻底无视 MDF (${(m.mdf * 100).toFixed(0)}%)，100% 剥削性弃掉所有抓诈牌！每少跟一枪直接省下 ${Math.abs(catchCallEV).toFixed(1)} BB！</strong>`;
    } else {
      catchEl.innerHTML = `⚖️ <strong>抓诈牌跟注 EV ≈ ${catchCallEV} BB (0-EV 无差异点)</strong>：对手价值诈唬比极度标准，按 MDF 与去阻断效应混合防守。`;
    }
  }

  ['sldCalcPot', 'sldCalcBet', 'sldCalcStack', 'selCalcStreets', 'sldLockFold', 'sldLockBluff'].forEach(id => {
    document.getElementById(id).addEventListener('input', updateCalculatorUI);
  });

  // ==================== 4. TAB 3: 万手策略 EV 验证画布 ====================
  let activeSimJob = null;

  function drawSimChart(snap) {
    const canvas = document.getElementById('simChartCanvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);

    const padL = 68, padR = 28, padT = 28, padB = 40;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const gCurve = snap ? snap.gtoCurve : [{ hand: 0, netBB: 0 }];
    const eCurve = snap ? snap.expCurve : [{ hand: 0, netBB: 0 }];

    let minY = -100, maxY = 200;
    for (const pt of gCurve) { if (pt.netBB < minY) minY = pt.netBB; if (pt.netBB > maxY) maxY = pt.netBB; }
    for (const pt of eCurve) { if (pt.netBB < minY) minY = pt.netBB; if (pt.netBB > maxY) maxY = pt.netBB; }
    const padY = Math.max(40, (maxY - minY) * 0.12);
    minY -= padY; maxY += padY;

    const maxHand = snap ? Math.max(100, snap.totalHands) : 3000;
    const xOf = h => padL + (h / maxHand) * plotW;
    const yOf = v => padT + ((maxY - v) / (maxY - minY)) * plotH;

    // 网格与 0 轴
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    ctx.font = '12px sans-serif';
    ctx.fillStyle = '#94a3b8';
    for (let i = 0; i <= 5; i++) {
      const val = minY + ((maxY - minY) * i) / 5;
      const y = yOf(val);
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - padR, y); ctx.stroke();
      ctx.fillText(`${val >= 0 ? '+' : ''}${Math.round(val)} BB`, 8, y + 4);
    }

    // 0 BB 基准虚线
    if (minY < 0 && maxY > 0) {
      const y0 = yOf(0);
      ctx.save();
      ctx.strokeStyle = '#64748b';
      ctx.setLineDash([5, 5]);
      ctx.beginPath(); ctx.moveTo(padL, y0); ctx.lineTo(W - padR, y0); ctx.stroke();
      ctx.restore();
    }

    // X 轴手数刻度
    for (let i = 0; i <= 5; i++) {
      const hVal = Math.round((maxHand * i) / 5);
      const x = xOf(hVal);
      ctx.fillText(`${hVal}手`, x - 16, H - 12);
    }

    function strokeCurve(pts, color, width) {
      if (pts.length < 2) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const x = xOf(p.hand !== undefined ? p.hand : 0);
        const y = yOf(p.netBB !== undefined ? p.netBB : 0);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    strokeCurve(gCurve, '#38bdf8', 2.4);
    strokeCurve(eCurve, '#f5b942', 3.0);

    // 图例
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(padL + 12, padT + 8, 16, 4);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText('纯 GTO 均衡基准策略', padL + 34, padT + 14);

    ctx.fillStyle = '#f5b942';
    ctx.fillRect(padL + 195, padT + 8, 16, 4);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillText('GTO + 贝叶斯动态剥削策略 (200BB 自动补码)', padL + 218, padT + 14);
  }

  document.getElementById('btnRunSim').addEventListener('click', () => {
    if (activeSimJob) activeSimJob.cancel();
    const pool = document.getElementById('selSimPool').value;
    const hands = parseInt(document.getElementById('selSimHands').value, 10);
    const btn = document.getElementById('btnRunSim');
    btn.disabled = true;
    btn.textContent = '⏳ 正在高速推演中...';

    activeSimJob = Simulator.runBenchmarkSimulation(
      { hands, villainPool: pool },
      snap => {
        document.getElementById('simGtoBB100').textContent = `${snap.gtoBB100 >= 0 ? '+' : ''}${snap.gtoBB100} BB/100`;
        document.getElementById('simExpBB100').textContent = `${snap.expBB100 >= 0 ? '+' : ''}${snap.expBB100} BB/100`;
        const delta = +(snap.expBB100 - snap.gtoBB100).toFixed(2);
        document.getElementById('simDeltaBB100').textContent = `${delta >= 0 ? '+' : ''}${delta} BB/100`;
        document.getElementById('simGtoDetail').textContent =
          `累计净利: ${snap.gtoNetBB >= 0 ? '+' : ''}${snap.gtoNetBB} BB | 自动补码: ${snap.gtoTopUps} 次 | 最大回撤: ${snap.gtoMaxDD} BB`;
        document.getElementById('simExpDetail').textContent =
          `累计净利: ${snap.expNetBB >= 0 ? '+' : ''}${snap.expNetBB} BB | 自动补码: ${snap.expTopUps} 次 | 最大回撤: ${snap.expMaxDD} BB`;
        document.getElementById('simProgressLabel').textContent = `已完成 ${snap.handsDone} / ${snap.totalHands} 手模拟`;
        drawSimChart(snap);
      },
      snap => {
        btn.disabled = false;
        btn.textContent = '🚀 重新启动双轨万手模拟';
        const delta = +(snap.expBB100 - snap.gtoBB100).toFixed(2);
        const concl = document.getElementById('simConclusionBox');
        if (pool === 'GTO') {
          concl.innerHTML = `✅ <strong>对照实验结论（面对无漏洞 GTO 大师）</strong>：当对手本身处于纳什均衡时，纯 GTO 与 GTO+贝叶斯模型的盈率均收敛在 <code>0 BB/100</code> 附近（差值 ${delta} BB/100），验证了<strong>面对顶尖平衡牌手时，紧贴 GTO 护城河不强行脑补过度剥削才是最稳健策略</strong>！`;
        } else {
          concl.innerHTML = `🏆 <strong>实证结论（跑完 ${snap.totalHands} 手 200BB 自动补码对局）</strong>：纯 GTO 策略凭借不犯错底线取得了 <code>${snap.gtoBB100 >= 0 ? '+' : ''}${snap.gtoBB100} BB/100</code>；而结合 HUD 样本置信权重的 <strong>GTO + 动态剥削策略</strong> 将盈率提升至 <code>${snap.expBB100 >= 0 ? '+' : ''}${snap.expBB100} BB/100</code>（每百手多赚 <strong>${delta >= 0 ? '+' : ''}${delta} BB</strong>）！这直观证明了：<strong>GTO 守下限，剥削冲上限！</strong>`;
        }
      }
    );
  });

  // ==================== 5. TAB 4: 理论学院与实战考题 ====================
  function renderAcademySidebar() {
    const list = document.getElementById('chapterNavList');
    list.innerHTML = Academy.CHAPTERS.map((ch, idx) => `
      <button class="chapter-btn ${idx === 0 ? 'active' : ''}" data-cid="${ch.id}">
        <span class="c-tag">${ch.tag}</span>
        <span class="c-title">${ch.title}</span>
      </button>`).join('');

    list.querySelectorAll('.chapter-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        list.querySelectorAll('.chapter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        renderChapter(btn.dataset.cid);
      });
    });
  }

  function renderChapter(chapterId) {
    const ch = Academy.CHAPTERS.find(c => c.id === chapterId) || Academy.CHAPTERS[0];
    const area = document.getElementById('academyMainArea');
    area.innerHTML = `
      <div class="lesson-header">
        <span class="mode-tag">${ch.tag}</span>
        <h2>${ch.title}</h2>
        <p class="muted-note">${ch.summary}</p>
      </div>
      ${ch.sections.map(s => `
        <div class="lesson-sec">
          <h4>${s.heading}</h4>
          <div class="lesson-body">${s.body.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</div>
        </div>`).join('')}`;
  }

  function renderQuizzesView() {
    document.querySelectorAll('.chapter-btn').forEach(b => b.classList.remove('active'));
    const area = document.getElementById('academyMainArea');
    const doneCount = Object.keys(quizProgress).length;
    const correctCount = Object.values(quizProgress).filter(x => x && x.isCorrect).length;
    area.innerHTML = `
      <div class="lesson-header">
        <span class="mode-tag">实战通关考场 · 进度 ${doneCount} / ${Academy.QUIZZES.length} (答对 ${correctCount} 题)</span>
        <h2>200BB 深筹码 GTO 与剥削理论 8 大核心测验</h2>
        <p class="muted-note">点击选项立即批改并展开完整数学证明与实战复盘（作答进度自动保存在本机）。</p>
      </div>
      ${Academy.QUIZZES.map((q, idx) => {
        const saved = quizProgress[q.id];
        return `
        <div class="quiz-card" data-qid="${q.id}">
          <span class="mode-tag">${q.tag}</span>
          <h4 style="margin-top:6px">第 ${idx + 1} 题：${q.title}</h4>
          <div class="quiz-scenario">${q.scenario}</div>
          <div class="quiz-opts">
            ${q.options.map(o => {
              let cls = 'quiz-opt';
              if (saved) {
                if (o.isCorrect) cls += ' correct';
                else if (saved.pickedId === o.id) cls += ' wrong';
              }
              return `<button class="${cls}" data-oid="${o.id}" data-correct="${o.isCorrect}" ${saved ? 'disabled' : ''}>${o.id}. ${o.text}</button>`;
            }).join('')}
          </div>
          <div class="quiz-exp ${saved ? '' : 'hidden'}">${q.explanation.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')}</div>
        </div>`;
      }).join('')}`;

    area.querySelectorAll('.quiz-card').forEach(card => {
      const qid = card.dataset.qid;
      const expEl = card.querySelector('.quiz-exp');
      card.querySelectorAll('.quiz-opt').forEach(btn => {
        btn.addEventListener('click', () => {
          const isOk = btn.dataset.correct === 'true';
          quizProgress[qid] = { pickedId: btn.dataset.oid, isCorrect: isOk };
          saveAllState();
          card.querySelectorAll('.quiz-opt').forEach(b => {
            b.disabled = true;
            if (b.dataset.correct === 'true') b.classList.add('correct');
          });
          if (!isOk) btn.classList.add('wrong');
          expEl.classList.remove('hidden');
          const dCount = Object.keys(quizProgress).length;
          const cCount = Object.values(quizProgress).filter(x => x && x.isCorrect).length;
          const hdrTag = area.querySelector('.lesson-header .mode-tag');
          if (hdrTag) hdrTag.textContent = `实战通关考场 · 进度 ${dCount} / ${Academy.QUIZZES.length} (答对 ${cCount} 题)`;
        });
      });
    });
  }

  document.getElementById('btnOpenQuizView').addEventListener('click', renderQuizzesView);

  // ==================== 初始化全部模块 ====================
  loadSavedState();
  renderSeatConfigDrawer();
  handleTableStateChange();
  render13x13Matrix();
  generateNextDrill();
  updateCalculatorUI();
  drawSimChart(null);
  renderAcademySidebar();
  renderChapter(Academy.CHAPTERS[0].id);
})();
