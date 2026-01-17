/**
 * P0 Analytics Tab - Chart and Data Management
 * Handles all P0 feature visualizations and data fetching
 */

class P0Analytics {
  constructor() {
    this.charts = {};
    this.refreshInterval = null;
    this.isActive = false;
  }

  init() {
    console.log('[P0] Initializing P0 Analytics...');
    if (this.isActive) this.destroy();
    this.setupCharts();
    this.startAutoRefresh();
  }

  destroy() {
    console.log('[P0] Destroying P0 Analytics...');
    this.stopAutoRefresh();
    Object.values(this.charts).forEach(chart => {
      if (chart && chart.dispose) chart.dispose();
    });
    this.charts = {};
  }

  setupCharts() {
    // Initialize all chart containers
    this.initGexProfileChart();
    this.initIvSmileChart();
    this.initVolOiTimeseriesChart();
    this.initLiquidityVacuumChart();
    this.initPcrTrendChart();
  }

  startAutoRefresh() {
    this.isActive = true;
    this.fetchAllData();
    this.refreshInterval = setInterval(() => {
      if (this.isActive) {
        this.fetchAllData();
      }
    }, 10000); // Refresh every 10 seconds
  }

  stopAutoRefresh() {
    this.isActive = false;
    if (this.refreshInterval) {
      clearInterval(this.refreshInterval);
      this.refreshInterval = null;
    }
  }

  async fetchAllData() {
    try {
      await Promise.all([
        this.fetchGammaRegime(),
        this.fetchExecutionGates(),
        this.fetchMomentumVelocity(),
        this.fetchPremiumDecay(),
        this.fetchGexProfile(),
        this.fetchIvSmile(),
        this.fetchVolOiTimeseries(),
        this.fetchLiquidityVacuum(),
        this.fetchPcrTrend(),
        this.fetchPremiumMovers()
      ]);
    } catch (err) {
      console.error('[P0] Error fetching data:', err);
    }
  }

  // ========================================
  // Gamma Regime & Execution Gates
  // ========================================

  async fetchGammaRegime() {
    try {
      const res = await fetch('/api/v1/p0/gamma-regime');
      const data = await res.json();
      this.updateGammaRegimeBadge(data);
    } catch (err) {
      console.error('[P0] Error fetching gamma regime:', err);
    }
  }

  // Gamma regime badge
updateGammaRegimeBadge(data) {
  const badge = document.getElementById('gamma-regime-badge');
  if (!badge) return;

  if (!data.regime) {
    badge.textContent = 'No Data';
    badge.className = 'regime-badge';
    return;
  }

  const isChop = data.regime === 'CHOP';
  const updatedMs = data.updatedAt?.timestamp || Date.now();

  badge.className = `regime-badge ${isChop ? 'chop' : 'expand'}`;
  badge.innerHTML = `
    <div>REGIME: ${data.regime}</div>
    <div style="font-size: 0.9rem; font-weight: 400; margin-top: 8px;">
      ${isChop ? '⚠️ Mean-reverting zone' : '✅ Trend/expansion zone'}
    </div>
    <div class="timestamp">Updated: ${new Date(updatedMs).toLocaleTimeString()}</div>
  `;
}


  async fetchExecutionGates() {
    try {
      const res = await fetch('/api/v1/p0/execution-gates');
      const data = await res.json();
      this.updateExecutionGatesSummary(data);
    } catch (err) {
      console.error('[P0] Error fetching execution gates:', err);
    }
  }

  // Execution gates summary
updateExecutionGatesSummary(data) {
  const summary = document.getElementById('execution-gates-summary');
  if (!summary) return;

  const validCount = data.validContracts?.length || 0;
  const invalidCount = data.invalidContracts?.length || 0;
  const totalCount = validCount + invalidCount;
  const updatedMs = data.updatedAt?.timestamp || Date.now();

  summary.innerHTML = `
    <h3>Execution Gate Status</h3>
    <div class="gate-status">
      <span>Valid Contracts:</span>
      <span class="gate-pass">${validCount} / ${totalCount}</span>
    </div>
    <div class="gate-status">
      <span>Invalid Contracts:</span>
      <span class="gate-fail">${invalidCount} / ${totalCount}</span>
    </div>
    <div class="timestamp">Updated: ${new Date(updatedMs).toLocaleTimeString()}</div>
  `;
}


  // ========================================
  // Option Buyer Survival Dashboard
  // ========================================

  async fetchMomentumVelocity() {
    try {
      const res = await fetch('/api/v1/p0/momentum-velocity');
      const data = await res.json();
      this.updateMomentumVelocityGauge(data);
    } catch (err) {
      console.error('[P0] Error fetching momentum velocity:', err);
    }
  }

  // Momentum velocity gauge
updateMomentumVelocityGauge(data) {
  const gauge = document.getElementById('momentum-velocity-gauge');
  if (!gauge || !data.momentum || data.momentum.length === 0) {
    if (gauge) gauge.innerHTML = '<h3>Momentum Velocity</h3><p>No data available</p>';
    return;
  }

  const latest = data.momentum;
  const velocity = latest.velocity || 0;
  const acceleration = latest.acceleration || 0;
  const entryAllowed = latest.entryAllowed;
  const velocityClass = velocity > 0 ? 'velocity-positive' : 'velocity-negative';
  const updatedMs = data.updatedAt?.timestamp || latest.time?.timestamp || Date.now();

  gauge.innerHTML = `
    <h3>⚡ Momentum Velocity Score</h3>
    <div class="velocity-gauge">
      <div class="velocity-value ${velocityClass}">
        ${velocity > 0 ? '+' : ''}${velocity.toFixed(2)}
      </div>
      <div class="velocity-label">Premium Velocity (Δ/60s)</div>
      <div class="velocity-label" style="margin-top: 12px;">
        Acceleration: ${acceleration > 0 ? '+' : ''}${acceleration.toFixed(3)}
      </div>
      <div style="margin-top: 16px; padding: 12px; border-radius: 6px; background: ${entryAllowed ? 'rgba(34, 197, 94, 0.1)' : 'rgba(239, 68, 68, 0.1)'};">
        <strong>${entryAllowed ? '✅ Entry Allowed' : '❌ Entry Blocked'}</strong>
      </div>
    </div>
    <div class="timestamp">Updated: ${new Date(updatedMs).toLocaleTimeString()}</div>
  `;
}


  async fetchPremiumDecay() {
    try {
      const res = await fetch('/api/v1/p0/premium-decay');
      const data = await res.json();
      this.updatePremiumDecayAlert(data);
    } catch (err) {
      console.error('[P0] Error fetching premium decay:', err);
    }
  }

  updatePremiumDecayAlert(data) {
    const alert = document.getElementById('premium-decay-alert');
    if (!alert) return;

    const hasDecay = data.decayAlerts && data.decayAlerts.length > 0;
    const alertClass = hasDecay ? 'active' : 'inactive';

    if (!hasDecay) {
      alert.innerHTML = `
        <h3>💰 Premium Decay Alert</h3>
        <div class="decay-alert inactive">
          <div style="text-align: center; padding: 20px;">
            <div style="font-size: 2rem; margin-bottom: 12px;">✅</div>
            <div><strong>No Decay Trap Detected</strong></div>
            <div style="color: var(--muted); margin-top: 8px;">Premium moving favorably</div>
          </div>
        </div>
        <div class="timestamp">Updated: ${new Date(data.updatedAt?.timestamp || Date.now()).toLocaleTimeString()}</div>
      `;
      return;
    }

    const latest = data.decayAlerts[0];
    alert.innerHTML = `
      <h3>💰 Premium Decay Alert</h3>
      <div class="decay-alert active">
        <div class="exit-badge">⚠️ EXIT NOW</div>
        <div style="margin-top: 12px;">
          <strong>Decay Trap Detected!</strong>
        </div>
        <div style="margin-top: 8px; font-size: 0.9rem;">
          <div>Spot Move: ${latest.spotMove > 0 ? '+' : ''}${latest.spotMove?.toFixed(2)}%</div>
          <div>Premium Move: ${latest.premiumMove > 0 ? '+' : ''}${latest.premiumMove?.toFixed(2)}%</div>
          <div style="margin-top: 8px; color: #eab308;">
            <strong>Cause:</strong> ${latest.decayCause || 'Unknown'}
          </div>
        </div>
      </div>
      <div class="timestamp">Updated: ${new Date(data.updatedAt?.timestamp).toLocaleTimeString()}</div>
    `;
  }

  // ========================================
  // GEX / Gamma Profile Chart
  // ========================================

  initGexProfileChart() {
    const container = document.getElementById('gex-profile-chart');
    if (!container) return;
    this.charts.gexProfile = echarts.init(container);
  }

  async fetchGexProfile() {
    try {
      const res = await fetch('/api/v1/p0/gex-profile');
      const data = await res.json();
      this.updateGexProfileChart(data);
    } catch (err) {
      console.error('[P0] Error fetching GEX profile:', err);
    }
  }

  updateGexProfileChart(data) {
    if (!this.charts.gexProfile || !data.profile || data.profile.length === 0) return;

    const strikes = data.profile.map(p => p.strike);
    const netGex = data.profile.map(p => p.netGex);
    const wallStrikes = data.profile.filter(p => p.isWall).map(p => p.strike);

    const option = {
      title: {
        text: 'Net GEX by Strike',
        textStyle: { color: '#e6edf3', fontSize: 14 }
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params) => {
          const p = params[0];
          const strike = p.axisValue;
          const gex = p.value;
          const isWall = wallStrikes.includes(parseInt(strike));
          return `Strike: ${strike}<br/>Net GEX: ${gex?.toFixed(2)}<br/>${isWall ? '<strong>⚡ Gamma Wall</strong>' : ''}`;
        }
      },
      grid: { left: 60, right: 20, top: 60, bottom: 40 },
      xAxis: {
        type: 'category',
        data: strikes,
        axisLabel: { color: '#8b93a7', rotate: 45 }
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: '#8b93a7' },
        splitLine: { lineStyle: { color: '#273046' } }
      },
      series: [{
        type: 'bar',
        data: netGex.map((val, idx) => ({
          value: val,
          itemStyle: {
            color: wallStrikes.includes(strikes[idx]) ? '#eab308' : (val > 0 ? '#22c55e' : '#ef4444')
          }
        })),
        barWidth: '60%'
      }],
      markLine: data.flipLevel ? {
        data: [{ yAxis: data.flipLevel, name: 'Flip Level' }],
        lineStyle: { color: '#4dd4ff', type: 'dashed' }
      } : undefined
    };

    this.charts.gexProfile.setOption(option);

    // Update gamma walls info
    const infoBox = document.getElementById('gamma-walls-info');
    if (infoBox) {
      const wallsAbove = data.topWalls?.above || [];
      const wallsBelow = data.topWalls?.below || [];
      
      infoBox.innerHTML = `
        <h4>Top Gamma Walls</h4>
        <div class="info-row">
          <span>Resistance (Above):</span>
          <span>${wallsAbove.map(w => w.strike).join(', ') || 'None'}</span>
        </div>
        <div class="info-row">
          <span>Support (Below):</span>
          <span>${wallsBelow.map(w => w.strike).join(', ') || 'None'}</span>
        </div>
        <div class="info-row">
          <span>Gamma Flip Level:</span>
          <span>${data.flipLevel?.toFixed(2) || 'N/A'}</span>
        </div>
      `;
    }
  }

  // ========================================
  // IV Smile / Skew Chart
  // ========================================

  initIvSmileChart() {
    const container = document.getElementById('iv-smile-chart');
    if (!container) return;
    this.charts.ivSmile = echarts.init(container);
  }

  async fetchIvSmile() {
    try {
      const res = await fetch('/api/v1/p0/iv-smile');
      const data = await res.json();
      this.updateIvSmileChart(data);
    } catch (err) {
      console.error('[P0] Error fetching IV smile:', err);
    }
  }

  updateIvSmileChart(data) {
    if (!this.charts.ivSmile || !data.smile) return;

    const ceData = data.smile.CE.map(d => [d.strike, d.iv]);
    const peData = data.smile.PE.map(d => [d.strike, d.iv]);

    const option = {
      title: {
        text: 'IV Smile (Strike vs IV)',
        textStyle: { color: '#e6edf3', fontSize: 14 }
      },
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          let result = `Strike: ${params[0].axisValue}<br/>`;
          params.forEach(p => {
            result += `${p.seriesName}: ${p.value[1]?.toFixed(2)}%<br/>`;
          });
          return result;
        }
      },
      legend: {
        data: ['CE IV', 'PE IV'],
        textStyle: { color: '#e6edf3' },
        top: 30
      },
      grid: { left: 60, right: 20, top: 70, bottom: 40 },
      xAxis: {
        type: 'value',
        name: 'Strike',
        axisLabel: { color: '#8b93a7' },
        splitLine: { lineStyle: { color: '#273046' } }
      },
      yAxis: {
        type: 'value',
        name: 'IV %',
        axisLabel: { color: '#8b93a7' },
        splitLine: { lineStyle: { color: '#273046' } }
      },
      series: [
        {
          name: 'CE IV',
          type: 'line',
          data: ceData,
          smooth: true,
          lineStyle: { color: '#22c55e', width: 2 },
          itemStyle: { color: '#22c55e' }
        },
        {
          name: 'PE IV',
          type: 'line',
          data: peData,
          smooth: true,
          lineStyle: { color: '#ef4444', width: 2 },
          itemStyle: { color: '#ef4444' }
        }
      ]
    };

    this.charts.ivSmile.setOption(option);

    // Update skew metrics
    const metricsBox = document.getElementById('iv-skew-metrics');
    if (metricsBox && data.skewMetrics) {
      const m = data.skewMetrics;
      const signalClass = m.signal ? 'warning' : 'safe';
      
      metricsBox.innerHTML = `
        <h4>Skew Metrics</h4>
        <div class="metric-row">
          <span>Skew Slope (PE - CE):</span>
          <span class="metric-value">${m.skewSlope?.toFixed(2) || 'N/A'}%</span>
        </div>
        <div class="metric-row">
          <span>Smirk Steepness:</span>
          <span class="metric-value">${m.smirkSteepness?.toFixed(2) || 'N/A'}%</span>
        </div>
        <div class="metric-row">
          <span>Smirk Z-Score:</span>
          <span class="metric-value">${m.smirkZscore?.toFixed(2) || 'N/A'}</span>
        </div>
        ${m.signal ? `<div class="alert-box ${signalClass}" style="margin-top: 12px;"><div class="alert-message"><span class="alert-icon">⚠️</span><span>${m.signal}</span></div></div>` : ''}
      `;
    }
  }

  // ========================================
  // Vol/OI Time-Series Chart
  // ========================================

  initVolOiTimeseriesChart() {
    const container = document.getElementById('vol-oi-timeseries-chart');
    if (!container) return;
    this.charts.volOiTimeseries = echarts.init(container);
  }

  async fetchVolOiTimeseries() {
    try {
      const res = await fetch('/api/v1/p0/vol-oi-timeseries');
      const data = await res.json();
      this.updateVolOiTimeseriesChart(data);
    } catch (err) {
      console.error('[P0] Error fetching Vol/OI timeseries:', err);
    }
  }

  updateVolOiTimeseriesChart(data) {
    if (!this.charts.volOiTimeseries || !data.timeseries) return;

    const ceData = data.timeseries.CE.map(d => [d.ts, d.volOi]);
    const peData = data.timeseries.PE.map(d => [d.ts, d.volOi]);

    const option = {
      title: {
        text: 'Vol/OI Time-Series (ATM)',
        textStyle: { color: '#e6edf3', fontSize: 14 }
      },
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const time = new Date(params[0].axisValue).toLocaleTimeString();
          let result = `Time: ${time}<br/>`;
          params.forEach(p => {
            result += `${p.seriesName}: ${p.value[1]?.toFixed(3)}<br/>`;
          });
          return result;
        }
      },
      legend: {
        data: ['ATM CE', 'ATM PE'],
        textStyle: { color: '#e6edf3' },
        top: 30
      },
      grid: { left: 60, right: 20, top: 70, bottom: 40 },
      xAxis: {
        type: 'time',
        axisLabel: { color: '#8b93a7', formatter: '{HH}:{mm}' },
        splitLine: { lineStyle: { color: '#273046' } }
      },
      yAxis: {
        type: 'value',
        name: 'Vol/OI',
        axisLabel: { color: '#8b93a7' },
        splitLine: { lineStyle: { color: '#273046' } }
      },
      series: [
        {
          name: 'ATM CE',
          type: 'line',
          data: ceData,
          smooth: false,
          lineStyle: { color: '#22c55e', width: 2 },
          itemStyle: { color: '#22c55e' }
        },
        {
          name: 'ATM PE',
          type: 'line',
          data: peData,
          smooth: false,
          lineStyle: { color: '#ef4444', width: 2 },
          itemStyle: { color: '#ef4444' }
        }
      ]
    };

    this.charts.volOiTimeseries.setOption(option);

    // Update spikes list
    const spikesList = document.getElementById('vol-oi-spikes');
    if (spikesList && data.spikes && data.spikes.length > 0) {
      spikesList.innerHTML = `
        <h4>Recent Impulse Spikes</h4>
        ${data.spikes.slice(0, 5).map(spike => `
          <div class="spike-item">
            <div>
              <strong>${spike.side} ${spike.strike}</strong> - Vol/OI: ${spike.volOi?.toFixed(3)}
              <div style="font-size: 0.85rem; color: var(--muted);">
                ${new Date(spike.ts).toLocaleTimeString()} - ROC: ${spike.roc5m?.toFixed(1)}%
              </div>
            </div>
            <div class="spike-badge">IMPULSE</div>
          </div>
        `).join('')}
      `;
    } else if (spikesList) {
      spikesList.innerHTML = '<p style="color: var(--muted);">No recent spikes detected</p>';
    }
  }

  // ========================================
  // Liquidity Vacuum Chart
  // ========================================

  initLiquidityVacuumChart() {
    const container = document.getElementById('liquidity-vacuum-chart');
    if (!container) return;
    this.charts.liquidityVacuum = echarts.init(container);
  }

  async fetchLiquidityVacuum() {
    try {
      const res = await fetch('/api/v1/p0/liquidity-vacuum');
      const data = await res.json();
      this.updateLiquidityVacuumChart(data);
    } catch (err) {
      console.error('[P0] Error fetching liquidity vacuum:', err);
    }
  }

  updateLiquidityVacuumChart(data) {
    if (!this.charts.liquidityVacuum || !data.history) return;

    const ceData = data.history.CE.map(d => [d.ts, d.spreadPct]);
    const peData = data.history.PE.map(d => [d.ts, d.spreadPct]);

    const option = {
      title: {
        text: 'Spread % Time-Series (ATM)',
        textStyle: { color: '#e6edf3', fontSize: 14 }
      },
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const time = new Date(params[0].axisValue).toLocaleTimeString();
          let result = `Time: ${time}<br/>`;
          params.forEach(p => {
            result += `${p.seriesName}: ${p.value[1]?.toFixed(2)}%<br/>`;
          });
          return result;
        }
      },
      legend: {
        data: ['CE Spread%', 'PE Spread%'],
        textStyle: { color: '#e6edf3' },
        top: 30
      },
      grid: { left: 60, right: 20, top: 70, bottom: 40 },
      xAxis: {
        type: 'time',
        axisLabel: { color: '#8b93a7', formatter: '{HH}:{mm}' },
        splitLine: { lineStyle: { color: '#273046' } }
      },
      yAxis: {
        type: 'value',
        name: 'Spread %',
        axisLabel: { color: '#8b93a7' },
        splitLine: { lineStyle: { color: '#273046' } }
      },
      series: [
        {
          name: 'CE Spread%',
          type: 'line',
          data: ceData,
          smooth: false,
          lineStyle: { color: '#22c55e', width: 2 },
          itemStyle: { color: '#22c55e' }
        },
        {
          name: 'PE Spread%',
          type: 'line',
          data: peData,
          smooth: false,
          lineStyle: { color: '#ef4444', width: 2 },
          itemStyle: { color: '#ef4444' }
        }
      ]
    };

    this.charts.liquidityVacuum.setOption(option);

    // Update liquidity alert
    const alertBox = document.getElementById('liquidity-alert');
    if (alertBox) {
      const hasVacuum = data.blockNewEntries;
      const alertClass = hasVacuum ? 'danger' : 'safe';
      
      alertBox.className = `alert-box ${alertClass}`;
      alertBox.innerHTML = `
        <div class="alert-message">
          <span class="alert-icon">${hasVacuum ? '⚠️' : '✅'}</span>
          <span><strong>${hasVacuum ? 'LIQUIDITY VACUUM DETECTED - BLOCK NEW ENTRIES' : 'Liquidity Normal'}</strong></span>
        </div>
        ${hasVacuum && data.currentVacuum ? `
          <div style="margin-top: 8px; font-size: 0.9rem;">
            ${data.currentVacuum.side} ${data.currentVacuum.strike} - Spread: ${data.currentVacuum.spreadPct?.toFixed(2)}%
            <div style="color: var(--muted); margin-top: 4px;">${data.currentVacuum.reason}</div>
          </div>
        ` : ''}
      `;
    }
  }

  // ========================================
  // PCR Trend Chart
  // ========================================

  initPcrTrendChart() {
    const container = document.getElementById('pcr-trend-chart');
    if (!container) return;
    this.charts.pcrTrend = echarts.init(container);
  }

  async fetchPcrTrend() {
    try {
      const res = await fetch('/api/v1/p0/pcr-trend');
      const data = await res.json();
      this.updatePcrTrendChart(data);
    } catch (err) {
      console.error('[P0] Error fetching PCR trend:', err);
    }
  }

  updatePcrTrendChart(data) {
    if (!this.charts.pcrTrend || !data.history || data.history.length === 0) return;

    const timeData = data.history.map(d => d.ts);
    const pcrData = data.history.map(d => d.pcrValue);
    const velocityData = data.history.map(d => d.velocity);

    const option = {
      title: {
        text: 'PCR Trend & Velocity',
        textStyle: { color: '#e6edf3', fontSize: 14 }
      },
      tooltip: {
        trigger: 'axis',
        formatter: (params) => {
          const time = new Date(params[0].axisValue).toLocaleTimeString();
          let result = `Time: ${time}<br/>`;
          params.forEach(p => {
            result += `${p.seriesName}: ${p.value?.toFixed(4)}<br/>`;
          });
          return result;
        }
      },
      legend: {
        data: ['PCR Value', 'PCR Velocity'],
        textStyle: { color: '#e6edf3' },
        top: 30
      },
      grid: { left: 60, right: 60, top: 70, bottom: 40 },
      xAxis: {
        type: 'category',
        data: timeData.map(t => new Date(t).toLocaleTimeString()),
        axisLabel: { color: '#8b93a7', rotate: 45 }
      },
      yAxis: [
        {
          type: 'value',
          name: 'PCR',
          axisLabel: { color: '#8b93a7' },
          splitLine: { lineStyle: { color: '#273046' } }
        },
        {
          type: 'value',
          name: 'Velocity',
          axisLabel: { color: '#8b93a7' },
          splitLine: { show: false }
        }
      ],
      series: [
        {
          name: 'PCR Value',
          type: 'line',
          data: pcrData,
          smooth: true,
          lineStyle: { color: '#4dd4ff', width: 2 },
          itemStyle: { color: '#4dd4ff' }
        },
        {
          name: 'PCR Velocity',
          type: 'line',
          yAxisIndex: 1,
          data: velocityData,
          smooth: true,
          lineStyle: { color: '#eab308', width: 2 },
          itemStyle: { color: '#eab308' }
        }
      ]
    };

    this.charts.pcrTrend.setOption(option);

    // Update PCR metrics
    const metricsBox = document.getElementById('pcr-metrics');
    if (metricsBox && data.latest) {
      const l = data.latest;
      const hasReversal = data.reversals && data.reversals.length > 0;
      
      metricsBox.innerHTML = `
        <h4>PCR Metrics</h4>
        <div class="metric-row">
          <span>Current PCR:</span>
          <span class="metric-value">${l.pcrValue?.toFixed(4) || 'N/A'}</span>
        </div>
        <div class="metric-row">
          <span>Velocity (Δ/5m):</span>
          <span class="metric-value">${l.velocity?.toFixed(4) || 'N/A'}</span>
        </div>
        <div class="metric-row">
          <span>Acceleration:</span>
          <span class="metric-value">${l.acceleration?.toFixed(4) || 'N/A'}</span>
        </div>
        <div class="metric-row">
          <span>Trend Strength (z-score):</span>
          <span class="metric-value">${l.trendStrength?.toFixed(2) || 'N/A'}</span>
        </div>
        ${hasReversal ? `
          <div class="alert-box warning" style="margin-top: 12px;">
            <div class="alert-message">
              <span class="alert-icon">🔄</span>
              <span><strong>PCR Reversal: ${data.reversals[0].direction}</strong></span>
            </div>
          </div>
        ` : ''}
      `;
    }
  }

  // ========================================
  // Premium Movers Table
  // ========================================

  async fetchPremiumMovers() {
    try {
      const res = await fetch('/api/v1/p0/premium-movers');
      const data = await res.json();
      this.updatePremiumMoversTable(data);
    } catch (err) {
      console.error('[P0] Error fetching premium movers:', err);
    }
  }

  updatePremiumMoversTable(data) {
    const gainersTable = document.getElementById('premium-gainers-table');
    const losersTable = document.getElementById('premium-losers-table');

    if (!gainersTable || !losersTable) return;

    const renderTable = (contracts) => {
      if (!contracts || contracts.length === 0) {
        return '<p style="color: var(--muted); padding: 16px;">No data available</p>';
      }

      return `
        <table class="p0-table">
          <thead>
            <tr>
              <th>Strike</th>
              <th>Type</th>
              <th>LTP</th>
              <th>%Chg 1m</th>
              <th>%Chg 5m</th>
              <th>Volume</th>
              <th>ΔOI</th>
            </tr>
          </thead>
          <tbody>
            ${contracts.map(c => `
              <tr>
                <td>${c.strike}</td>
                <td>${c.side}</td>
                <td>${c.ltp?.toFixed(2)}</td>
                <td class="${c.pctChg1m > 0 ? 'positive-change' : 'negative-change'}">
                  ${c.pctChg1m > 0 ? '+' : ''}${c.pctChg1m?.toFixed(2)}%
                </td>
                <td class="${c.pctChg5m > 0 ? 'positive-change' : 'negative-change'}">
                  ${c.pctChg5m > 0 ? '+' : ''}${c.pctChg5m?.toFixed(2)}%
                </td>
                <td>${c.volume?.toLocaleString()}</td>
                <td class="${c.deltaOi > 0 ? 'positive-change' : 'negative-change'}">
                  ${c.deltaOi > 0 ? '+' : ''}${c.deltaOi?.toLocaleString()}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    };

    gainersTable.innerHTML = renderTable(data.topGainers);
    losersTable.innerHTML = renderTable(data.topLosers);
  }
}

// Export for use in main app
window.P0Analytics = P0Analytics;
