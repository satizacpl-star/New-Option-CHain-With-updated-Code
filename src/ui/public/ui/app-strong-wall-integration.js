/**
 * STRONG WALL INTEGRATION CODE
 * 
 * Add this to your existing app.js file:
 * 1. In the imports/modules section
 * 2. In the fetchLatestData() function's switch/case for module handlers
 * 3. In the tab button event listener
 * 
 * This snippet shows exactly what to add.
 */

// ============================================================
// 1. ADD TO TOP OF app.js (after other imports)
// ============================================================

import { renderStrongWall, initStrongWall } from './strong-wall.js';

// ============================================================
// 2. ADD TO fetchLatestData() FUNCTION
// ============================================================

// In fetchLatestData(), add this case:

async function fetchLatestData() {
  try {
    const response = await fetch('/api/v1/latest');
    const data = await response.json();

    // Update all modules...
    renderMarketStructure(data);
    
    // ADD THIS BLOCK:
    // Fetch and render Strong Wall data
    try {
      const strongWallResponse = await fetch('/api/v1/latest/strong-walls');
      const strongWallData = await strongWallResponse.json();
      renderStrongWall(strongWallData);
    } catch (error) {
      console.error('[Strong Wall] Fetch error:', error);
      renderStrongWall({});
    }
    // END ADD
    
    renderReversal(data);
    renderSentiment(data);
    // ... other module renders
    
  } catch (error) {
    console.error('Error fetching data:', error);
  }
}

// ============================================================
// 3. ADD STRONG WALL INIT TO MODULE INITIALIZATION
// ============================================================

// In your module initialization section (usually at document load):

document.addEventListener('DOMContentLoaded', () => {
  initializeApp();
});

function initializeApp() {
  // Initialize all modules
  initMarketStructure();
  initStrongWall();  // ADD THIS LINE
  initReversal();
  initSentiment();
  // ...
  
  // Setup tab switching
  setupTabSwitching();
  
  // Start data fetch cycle
  fetchLatestData();
  setInterval(fetchLatestData, 30000);  // 30 second refresh
}

// ============================================================
// 4. ENSURE TAB SWITCHING SUPPORTS STRONG-WALL PANEL
// ============================================================

// Your existing tab switching code should already handle it,
// but verify it looks like this:

function setupTabSwitching() {
  const tabButtons = document.querySelectorAll('.tab-button');
  const tabPanels = document.querySelectorAll('.tab-panel');

  tabButtons.forEach(button => {
    button.addEventListener('click', () => {
      const tabName = button.dataset.tab;

      // Hide all panels
      tabPanels.forEach(panel => {
        panel.classList.remove('is-active');
      });

      // Show selected panel
      const selectedPanel = document.querySelector(`[data-panel="${tabName}"]`);
      if (selectedPanel) {
        selectedPanel.classList.add('is-active');
        
        // Trigger chart resize for new visible panels
        setTimeout(() => {
          window.dispatchEvent(new Event('resize'));
        }, 100);
      }

      // Update button states
      tabButtons.forEach(btn => btn.classList.remove('is-active'));
      button.classList.add('is-active');
      button.setAttribute('aria-selected', 'true');
      tabButtons.forEach(btn => {
        if (btn !== button) btn.setAttribute('aria-selected', 'false');
      });
    });
  });
}

// ============================================================
// COMPLETE EXAMPLE: Minimal Working Integration
// ============================================================

// If you want a minimal drop-in, use this complete version:

/*

// app.js (complete integration example)
import { renderStrongWall, initStrongWall } from './strong-wall.js';

let dataRefreshInterval = null;

document.addEventListener('DOMContentLoaded', () => {
  initializeUI();
});

function initializeUI() {
  // Initialize modules
  initStrongWall();
  
  // Setup tabs
  setupTabs();
  
  // Start refresh cycle
  fetchData();
  dataRefreshInterval = setInterval(fetchData, 30000);
  
  // Manual fetch button
  document.getElementById('fetch-now')?.addEventListener('click', fetchData);
}

async function fetchData() {
  try {
    // Fetch strong wall data
    const response = await fetch('/api/v1/latest/strong-walls');
    const data = await response.json();
    renderStrongWall(data);
    
    // Update status
    document.getElementById('last-updated').textContent = `Last update: ${new Date().toLocaleTimeString()}`;
    document.getElementById('status-pill').textContent = 'Connected';
  } catch (error) {
    console.error('Fetch error:', error);
    document.getElementById('status-pill').textContent = 'Error';
  }
}

function setupTabs() {
  document.querySelectorAll('.tab-button').forEach(button => {
    button.addEventListener('click', () => {
      const tabName = button.dataset.tab;
      
      // Update button states
      document.querySelectorAll('.tab-button').forEach(b => {
        b.classList.toggle('is-active', b === button);
        b.setAttribute('aria-selected', b === button);
      });
      
      // Show/hide panels
      document.querySelectorAll('.tab-panel').forEach(panel => {
        panel.classList.toggle('is-active', panel.dataset.panel === tabName);
      });
      
      // Resize charts
      setTimeout(() => window.dispatchEvent(new Event('resize')), 100);
    });
  });
}

*/
