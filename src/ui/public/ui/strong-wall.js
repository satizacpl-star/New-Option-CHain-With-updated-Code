// Strong Wall Dashboard Module
console.log('[Strong Wall] Module loaded');

let strongWallData = null;
let strongWallChart = null;
let timeSeriesChart = null;

// Initialize Strong Wall tab
function initStrongWallTab() {
  console.log('[Strong Wall] Initializing tab...');
  
  // Add event listener for tab activation
  const strongWallTab = document.querySelector('[data-tab="strong-wall"]');
  if (strongWallTab) {
    strongWallTab.addEventListener('click', () => {
      console.log('[Strong Wall] Tab clicked, loading data...');
      setTimeout(() => loadStrongWallData(), 100);
    });
  }
  
  // Check if tab is already active
  const tabContent = document.getElementById('tab-strong-wall');
  if (tabContent && !tabContent.classList.contains('hidden')) {
    loadStrongWallData();
  }
}

// Load Strong Wall data from API
async function loadStrongWallData() {
  try {
    console.log('[Strong Wall] Fetching data from /api/v1/latest/strong-walls');
    
    const response = await fetch('/api/v1/latest/strong-walls');
    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }
    
    const data = await response.json();
    console.log('[Strong Wall] Data received:', data);
    
    if (data.error) {
      console.error('[Strong Wall] API error:', data.error);
      showError(data.error);
      return;
    }
    
    strongWallData = data;
    renderStrongWallDashboard(data);
    
  } catch (error) {
    console.error('[Strong Wall] Error loading data:', error);
    showError(error.message);
  }
}

// Render the complete dashboard
function renderStrongWallDashboard(data) {
  console.log('[Strong Wall] Rendering dashboard with', data.walls?.length || 0, 'walls');
  
  renderMetricsSection(data);
  renderTopWallsTable(data);
  renderCallWallsTable(data);
  renderPutWallsTable(data);
  renderProximityAlert(data);
  renderComparisonChart(data);
  renderTimeSeriesChart(data);
  renderStabilityMetrics(data);
}

// Render key metrics summary
function renderMetricsSection(data) {
  const container = document.querySelector('.strong-wall-summary');
  
  if (!container) {
    console.warn('[Strong Wall] Metrics container not found');
    return;
  }
  
  const metrics = data.metrics || {};
  const walls = data.walls || [];
  
  // Calculate additional metrics
  const nearbyWalls = walls.filter(w => w.distance_from_spot <= 150);
  const highRiskWalls = walls.filter(w => w.score > 70);
  const strongWalls = walls.filter(w => w.status === 'STRONG');
  const battlegroundWalls = walls.filter(w => w.status === 'BATTLEGROUND');
  const weakeningWalls = walls.filter(w => w.status === 'WEAKENING');
  
  const avgScore = walls.length > 0 
    ? (walls.reduce((sum, w) => sum + w.score, 0) / walls.length).toFixed(2)
    : '0.00';
  
  // Update individual metric cards
  updateMetricCard('sw-strongest-strike', metrics.strongest_strike || 0);
  updateMetricCard('sw-strongest-score', (metrics.strongest_score || 0).toFixed(2));
  updateMetricCard('sw-strongest-side', metrics.strongest_side || 'UNKNOWN');
  
  updateMetricCard('sw-strong-count', strongWalls.length);
  updateMetricCard('sw-battleground-count', battlegroundWalls.length);
  updateMetricCard('sw-weakening-count', weakeningWalls.length);
  updateMetricCard('sw-total-count', walls.length);
  
  updateMetricCard('sw-nearby-walls', nearbyWalls.length);
  updateMetricCard('sw-high-risk-walls', highRiskWalls.length);
  updateMetricCard('sw-avg-score', avgScore);
  
  updateMetricCard('sw-spot', data.spot || 0);
  updateMetricCard('sw-atm', data.atm || 0);
  updateMetricCard('sw-expiry', data.expiry || 'N/A');
  updateMetricCard('sw-instrument', 'NIFTY'); // Hardcoded for now
}

// Helper to update individual metric cards
function updateMetricCard(id, value) {
  const element = document.getElementById(id);
  if (element) {
    element.textContent = value;
  }
}

// Render top walls table (combined)
function renderTopWallsTable(data) {
  const tbody = document.querySelector('#strong-walls-ranking-table tbody');
  
  if (!tbody) {
    console.warn('[Strong Wall] Top walls container not found');
    return;
  }
  
  tbody.innerHTML = '';
  
  const walls = data.walls || [];
  
  // Group by strike
  const strikeMap = new Map();
  walls.forEach(wall => {
    if (!strikeMap.has(wall.strike)) {
      strikeMap.set(wall.strike, { strike: wall.strike, callOI: 0, putOI: 0, callScore: 0, putScore: 0 });
    }
    const strike = strikeMap.get(wall.strike);
    if (wall.side === 'CE') {
      strike.callOI = wall.oi;
      strike.callScore = wall.score;
    } else {
      strike.putOI = wall.oi;
      strike.putScore = wall.score;
    }
  });
  
  // Convert to array and sort by combined score
  const strikeData = Array.from(strikeMap.values())
    .map(s => ({
      ...s,
      combinedScore: s.callScore + s.putScore,
      status: (s.callScore + s.putScore) > 150 ? 'STRONG' : (s.callScore + s.putScore) > 100 ? 'BATTLEGROUND' : 'WEAKENING'
    }))
    .sort((a, b) => b.combinedScore - a.combinedScore)
    .slice(0, 10);
  
  strikeData.forEach(strike => {
    const row = document.createElement('tr');
    row.innerHTML = `
      <td class="font-semibold">${strike.strike}</td>
      <td>${formatNumber(strike.callOI)}</td>
      <td>${formatNumber(strike.putOI)}</td>
      <td>${strike.combinedScore.toFixed(2)}</td>
      <td><span class="status-badge status-${strike.status.toLowerCase()}">${strike.status}</span></td>
      <td><span class="risk-badge risk-low">🟢 Low</span></td>
    `;
    tbody.appendChild(row);
  });
}

// Render call walls table
function renderCallWallsTable(data) {
  const tbody = document.querySelector('#call-walls-table tbody');
  if (!tbody) return;
  
  tbody.innerHTML = '';
  
  const callWalls = (data.walls || [])
    .filter(w => w.side === 'CE')
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
  
  callWalls.forEach(wall => {
    const row = document.createElement('tr');
    row.innerHTML = `
      <td class="font-semibold">${wall.strike}</td>
      <td>${formatNumber(wall.oi)}</td>
      <td>${formatNumber(wall.volume)}</td>
      <td>${wall.score.toFixed(2)}</td>
      <td>${wall.distance_from_spot.toFixed(0)} pts</td>
      <td><span class="status-badge status-${wall.status.toLowerCase()}">${wall.status}</span></td>
    `;
    tbody.appendChild(row);
  });
  
  if (callWalls.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center">No call walls found</td></tr>';
  }
}

// Render put walls table
function renderPutWallsTable(data) {
  const tbody = document.querySelector('#put-walls-table tbody');
  if (!tbody) return;
  
  tbody.innerHTML = '';
  
  const putWalls = (data.walls || [])
    .filter(w => w.side === 'PE')
    .sort((a, b) => b.score - a.score)
    .slice(0, 10);
  
  putWalls.forEach(wall => {
    const row = document.createElement('tr');
    row.innerHTML = `
      <td class="font-semibold">${wall.strike}</td>
      <td>${formatNumber(wall.oi)}</td>
      <td>${formatNumber(wall.volume)}</td>
      <td>${wall.score.toFixed(2)}</td>
      <td>${wall.distance_from_spot.toFixed(0)} pts</td>
      <td><span class="status-badge status-${wall.status.toLowerCase()}">${wall.status}</span></td>
    `;
    tbody.appendChild(row);
  });
  
  if (putWalls.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="text-center">No put walls found</td></tr>';
  }
}

// Render proximity alert
function renderProximityAlert(data) {
  const container = document.getElementById('proximity-alert-content');
  if (!container) return;
  
  const walls = data.walls || [];
  const nearbyWalls = walls
    .filter(w => w.distance_from_spot <= 150)
    .sort((a, b) => a.distance_from_spot - b.distance_from_spot);
  
  if (nearbyWalls.length === 0) {
    container.innerHTML = '<p class="text-gray-500">No walls within 150 points of spot</p>';
    return;
  }
  
  container.innerHTML = nearbyWalls.map(wall => `
    <div class="proximity-wall-card ${wall.side === 'CE' ? 'call-wall' : 'put-wall'}">
      <div class="wall-header">
        <span class="wall-strike">${wall.strike} ${wall.side}</span>
        <span class="wall-distance">${wall.distance_from_spot.toFixed(0)} pts</span>
      </div>
      <div class="wall-details">
        <span>Score: ${wall.score.toFixed(2)}</span>
        <span>OI: ${formatNumber(wall.oi)}</span>
        <span>${wall.status}</span>
      </div>
    </div>
  `).join('');
}

// Render comparison chart (Call vs Put)
function renderComparisonChart(data) {
  const canvas = document.getElementById('strong-wall-comparison-chart');
  if (!canvas) return;
  
  const walls = data.walls || [];
  const callWalls = walls.filter(w => w.side === 'CE').slice(0, 10);
  const putWalls = walls.filter(w => w.side === 'PE').slice(0, 10);
  
  // Get unique strikes
  const strikes = [...new Set([...callWalls.map(w => w.strike), ...putWalls.map(w => w.strike)])]
    .sort((a, b) => a - b);
  
  const callScores = strikes.map(strike => {
    const wall = callWalls.find(w => w.strike === strike);
    return wall ? wall.score : 0;
  });
  
  const putScores = strikes.map(strike => {
    const wall = putWalls.find(w => w.strike === strike);
    return wall ? wall.score : 0;
  });
  
  if (strongWallChart) {
    strongWallChart.destroy();
  }
  
  strongWallChart = new Chart(canvas, {
    type: 'bar',
    data: {
      labels: strikes,
      datasets: [
        {
          label: 'Call Walls',
          data: callScores,
          backgroundColor: 'rgba(239, 68, 68, 0.7)',
          borderColor: 'rgb(239, 68, 68)',
          borderWidth: 1
        },
        {
          label: 'Put Walls',
          data: putScores,
          backgroundColor: 'rgba(59, 130, 246, 0.7)',
          borderColor: 'rgb(59, 130, 246)',
          borderWidth: 1
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: {
          beginAtZero: true,
          title: { display: true, text: 'Wall Score' }
        },
        x: {
          title: { display: true, text: 'Strike' }
        }
      }
    }
  });
}

// Render time series chart
function renderTimeSeriesChart(data) {
  const canvas = document.getElementById('wall-evolution-chart');
  if (!canvas) return;
  
  const history = data.wall_history || [];
  
  if (history.length === 0) {
    return;
  }
  
  const timestamps = history.map(h => new Date(h.timestamp).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }));
  const scores = history.map(h => h.max_score);
  
  if (timeSeriesChart) {
    timeSeriesChart.destroy();
  }
  
  timeSeriesChart = new Chart(canvas, {
    type: 'line',
    data: {
      labels: timestamps,
      datasets: [{
        label: 'Max Wall Strength',
        data: scores,
        borderColor: 'rgb(34, 197, 94)',
        backgroundColor: 'rgba(34, 197, 94, 0.1)',
        tension: 0.3,
        fill: true
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        y: {
          beginAtZero: true,
          title: { display: true, text: 'Wall Score' }
        },
        x: {
          title: { display: true, text: 'Time' }
        }
      }
    }
  });
}

// Render stability metrics
function renderStabilityMetrics(data) {
  const container = document.getElementById('wall-stability-content');
  if (!container) return;
  
  const walls = data.walls || [];
  const strongWalls = walls.filter(w => w.score > 75);
  
  const stabilityScore = walls.length > 0 
    ? (strongWalls.length / walls.length * 100).toFixed(1)
    : 0;
  
  container.innerHTML = `
    <div class="stability-metric">
      <h4>Overall Stability: ${stabilityScore}%</h4>
      <p>${strongWalls.length} out of ${walls.length} walls are strong (>75 score)</p>
    </div>
  `;
}

// Show error message
function showError(message) {
  const container = document.querySelector('.strong-wall-summary');
  if (container) {
    container.innerHTML = `<div class="error-message">Error: ${message}</div>`;
  }
}

// Helper: Format large numbers
function formatNumber(num) {
  if (!num || num === 0) return '0';
  if (num >= 10000000) return (num / 10000000).toFixed(2) + ' Cr';
  if (num >= 100000) return (num / 100000).toFixed(2) + ' L';
  if (num >= 1000) return (num / 1000).toFixed(2) + ' K';
  return num.toString();
}

// Auto-refresh every 60 seconds
setInterval(() => {
  const tabContent = document.getElementById('tab-strong-wall');
  if (tabContent && !tabContent.classList.contains('hidden')) {
    loadStrongWallData();
  }
}, 60000);
