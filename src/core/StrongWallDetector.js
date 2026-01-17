/**
 * StrongWallDetector analyses market depth packets to identify large
 * limit order clusters ("walls") on the bid or ask side. A wall is
 * detected when the best bid or ask quantity exceeds a configurable
 * multiple of the recent average quantity for that side.
 *
 * This detector maintains a sliding window of recent depth events for
 * each security and computes the average bid and ask quantities. When
 * a new depth packet arrives, if the top level bid or ask quantity is
 * greater than `ratioThreshold` times the corresponding average, the
 * `onStrongWall` callback is invoked with the type ('buy' or 'sell'),
 * the detected quantity and price, and the computed average.
 *
 * Example usage:
 *
 *     const detector = new StrongWallDetector({ ratioThreshold: 10, windowSize: 20 });
 *     detector.onStrongWall = ({ securityId, side, quantity, price }) => {
 *       console.log(`${side} wall detected for ${securityId}: ${quantity}@${price}`);
 *     };
 *     // update with depth packets emitted by DhanBinaryFeed
 *     detector.update({ securityId: '1234', depthLevels: [...] });
 */
class StrongWallDetector {
  /**
   * @param {Object} options
   * @param {number} options.ratioThreshold Factor above average quantity to detect a wall (default 10)
   * @param {number} options.windowSize Number of recent packets to include in the average (default 50)
   */
  constructor({ ratioThreshold = 10, windowSize = 50 } = {}) {
    this.ratioThreshold = ratioThreshold;
    this.windowSize = windowSize;
    // Per security: arrays of recent top bid and ask quantities
    this.history = new Map();
    this.onStrongWall = null;
  }

  /**
   * Update the detector with a new depth packet. Each packet should
   * contain at least the best bid/ask quantities and prices in
   * `depthLevels[0]`.
   *
   * @param {Object} data
   * @param {string|number} data.securityId
   * @param {Array} data.depthLevels Array of depth levels from best to worst
   */
  update({ securityId, depthLevels }) {
    if (!securityId || !Array.isArray(depthLevels) || depthLevels.length === 0) return;
    const top = depthLevels[0];
    const bidQty = top.bidQuantity;
    const askQty = top.askQuantity;
    const bidPrice = top.bidPrice;
    const askPrice = top.askPrice;
    // Initialise history for this security if necessary
    if (!this.history.has(securityId)) {
      this.history.set(securityId, { bids: [], asks: [] });
    }
    const hist = this.history.get(securityId);
    hist.bids.push(bidQty);
    hist.asks.push(askQty);
    // Trim history to window size
    if (hist.bids.length > this.windowSize) hist.bids.shift();
    if (hist.asks.length > this.windowSize) hist.asks.shift();
    // Compute averages
    const avgBid = hist.bids.reduce((a, b) => a + b, 0) / hist.bids.length;
    const avgAsk = hist.asks.reduce((a, b) => a + b, 0) / hist.asks.length;
    // Detect buy wall
    if (avgBid > 0 && bidQty >= this.ratioThreshold * avgBid) {
      if (typeof this.onStrongWall === 'function') {
        this.onStrongWall({ securityId, side: 'buy', quantity: bidQty, price: bidPrice, average: avgBid });
      }
    }
    // Detect sell wall
    if (avgAsk > 0 && askQty >= this.ratioThreshold * avgAsk) {
      if (typeof this.onStrongWall === 'function') {
        this.onStrongWall({ securityId, side: 'sell', quantity: askQty, price: askPrice, average: avgAsk });
      }
    }
  }
}

module.exports = { StrongWallDetector };
