/**
 * Instrument Selector Module
 * Handles instrument switching, expiry fetching, and backend context synchronization
 */

(function() {
  'use strict';

  let currentInstrument = 'NIFTY';
  let currentExpiry = '';
  let instrumentChangeCallback = null;
  let instruments = [];

  async function init() {
    const instrumentSelector = document.getElementById('instrument-selector');
    const expirySelector = document.getElementById('expiry-selector');
    
    if (!instrumentSelector || !expirySelector) {
      console.warn('Selectors not found');
      return;
    }

    // Fetch available instruments from backend
    try {
      const resp = await fetch('/api/v1/instruments');
      instruments = await resp.json();
      renderInstrumentOptions(instrumentSelector);
    } catch (err) {
      console.error('Failed to fetch instruments:', err);
    }

    // Load saved state from localStorage
    const savedInstrument = localStorage.getItem('selectedInstrument');
    const savedExpiry = localStorage.getItem('selectedExpiry');
    
    if (savedInstrument) {
      currentInstrument = savedInstrument;
      instrumentSelector.value = savedInstrument;
    }
    
    if (savedExpiry) {
      currentExpiry = savedExpiry;
    }

    // Initial expiry fetch
    await fetchExpiries(currentInstrument, false);

    // Handle instrument change
    instrumentSelector.addEventListener('change', async (e) => {
      const newInstrument = e.target.value;
      currentInstrument = newInstrument;
      localStorage.setItem('selectedInstrument', newInstrument);
      
      // Fetch new expiries and auto-select near expiry
      await fetchExpiries(newInstrument, true);
      
      updateUI();
      await syncContext();
      
      if (instrumentChangeCallback) {
        const inst = instruments.find(i => i.key === currentInstrument);
        instrumentChangeCallback(currentInstrument, currentExpiry, inst || null);
      }
      
      showNotification('Instrument Changed', `Switched to ${currentInstrument}`);
    });

    // Handle expiry change
    expirySelector.addEventListener('change', async (e) => {
      currentExpiry = e.target.value;
      localStorage.setItem('selectedExpiry', currentExpiry);
      
      await syncContext();
      
      if (instrumentChangeCallback) {
        const inst = instruments.find(i => i.key === currentInstrument);
        instrumentChangeCallback(currentInstrument, currentExpiry, inst || null);
      }
      
      showNotification('Expiry Changed', `Switched to ${currentExpiry}`);
    });

    updateUI();
  }

  function renderInstrumentOptions(selector) {
    // Group instruments by category
    const categories = {};
    instruments.forEach(inst => {
      if (!categories[inst.category]) categories[inst.category] = [];
      categories[inst.category].push(inst);
    });

    selector.innerHTML = '';
    Object.entries(categories).forEach(([cat, insts]) => {
      const group = document.createElement('optgroup');
      group.label = cat === 'INDEX' ? 'Indices' : 'Commodities';
      insts.forEach(inst => {
        const opt = document.createElement('option');
        opt.value = inst.key;
        opt.textContent = `${inst.emoji} ${inst.name}`;
        group.appendChild(opt);
      });
      selector.appendChild(group);
    });
    
    selector.value = currentInstrument;
  }

  async function fetchExpiries(instrumentKey, autoSelect = false) {
    const expirySelector = document.getElementById('expiry-selector');
    expirySelector.innerHTML = '<option value="">Loading...</option>';
    
    try {
      const resp = await fetch(`/api/v1/instruments/${instrumentKey}/expiries`);
      const data = await resp.json();
      
      if (data.ok && data.expiries && data.expiries.length > 0) {
        // Sort expiries to ensure nearest is first
        // Dhan API usually returns them in order, but we can be safe
        const sortedExpiries = data.expiries.sort((a, b) => new Date(a) - new Date(b));
        
        expirySelector.innerHTML = '';
        sortedExpiries.forEach(exp => {
          const opt = document.createElement('option');
          opt.value = exp;
          opt.textContent = exp;
          expirySelector.appendChild(opt);
        });
        
        // Logic for "Near Expiry":
        // If autoSelect is true (instrument changed), always pick the first (nearest) expiry.
        // If autoSelect is false (initial load), try to keep saved expiry if it's still valid, else pick nearest.
        if (autoSelect || !sortedExpiries.includes(currentExpiry)) {
          currentExpiry = sortedExpiries[0];
          localStorage.setItem('selectedExpiry', currentExpiry);
        }
        
        expirySelector.value = currentExpiry;
      } else {
        expirySelector.innerHTML = '<option value="">No Expiries</option>';
        currentExpiry = '';
      }
    } catch (err) {
      console.error('Failed to fetch expiries:', err);
      expirySelector.innerHTML = '<option value="">Error</option>';
    }
  }

  async function syncContext() {
    try {
      await fetch('/api/v1/context', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instrumentKey: currentInstrument,
          expiry: currentExpiry
        })
      });
    } catch (err) {
      console.error('Failed to sync context:', err);
    }
  }

  function updateUI() {
    const inst = instruments.find(i => i.key === currentInstrument);
    if (!inst) return;

    const exchangeBadge = document.getElementById('summary-exchange');
    if (exchangeBadge) {
      exchangeBadge.textContent = inst.exchange;
      exchangeBadge.style.backgroundColor = inst.color + '20';
      exchangeBadge.style.color = inst.color;
    }

    const footerInstrument = document.getElementById('footer-instrument');
    if (footerInstrument) {
      footerInstrument.textContent = inst.name;
    }

    document.title = `${inst.name} - Option Chain Monitor`;
  }

  function showNotification(title, subtitle) {
    const inst = instruments.find(i => i.key === currentInstrument) || { color: '#00d4ff', emoji: '📊' };
    const notification = document.createElement('div');
    notification.className = 'instrument-notification';
    notification.innerHTML = `
      <span class="notification-icon">${inst.emoji}</span>
      <div class="notification-content">
        <div class="notification-title">${title}</div>
        <div class="notification-subtitle">${subtitle}</div>
      </div>
    `;
    notification.style.cssText = `
      position: fixed;
      top: 80px;
      right: 20px;
      background: rgba(26, 41, 66, 0.95);
      border: 1px solid ${inst.color}40;
      border-radius: 12px;
      padding: 16px 20px;
      display: flex;
      align-items: center;
      gap: 12px;
      box-shadow: 0 10px 40px rgba(0, 0, 0, 0.3);
      backdrop-filter: blur(10px);
      z-index: 10000;
      animation: slideInRight 0.3s ease-out;
    `;

    document.body.appendChild(notification);
    setTimeout(() => {
      notification.style.animation = 'slideOutRight 0.3s ease-out';
      setTimeout(() => notification.remove(), 300);
    }, 3000);
  }

  window.InstrumentSelector = {
    init,
    onInstrumentChange: (cb) => { instrumentChangeCallback = cb; },
    getCurrent: () => {
      const inst = instruments.find(i => i.key === currentInstrument);
      return { instrument: currentInstrument, expiry: currentExpiry, instrumentDetails: inst || null };
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
