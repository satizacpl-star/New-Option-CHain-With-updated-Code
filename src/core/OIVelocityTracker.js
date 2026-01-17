/**
 * OIVelocityTracker monitors open interest (OI) updates for a set of
 * instruments and computes the rate of change (velocity) of OI over time.
 * When the velocity exceeds a configurable threshold, it emits a
 * notification via the `onHighVelocity` callback.
 *
 * Example usage:
 *
 *     const tracker = new OIVelocityTracker({ threshold: 1000 });
 *     tracker.onHighVelocity = ({ securityId, velocity, oldOI, newOI }) => {
 *       console.log(`High OI velocity on ${securityId}: ${velocity} OI/s`);
 *     };
 *     // call tracker.update whenever an OI packet arrives
 *     tracker.update({ securityId: 12345, openInterest: 5000 });
 */
class OIVelocityTracker {
  /**
   * @param {Object} options
   * @param {number} options.threshold Threshold for triggering high velocity (OI units per second)
   */
  constructor({ threshold = 0 } = {}) {
    // Record last OI and timestamp per security
    this.state = new Map();
    this.threshold = threshold;
    // Callback to invoke on high velocity
    this.onHighVelocity = null;
  }

  /**
   * Update the tracker with a new open interest reading. The timestamp
   * used for velocity calculation is derived from the current time.
   *
   * @param {Object} data
   * @param {string|number} data.securityId
   * @param {number} data.openInterest
   * @param {Date} [data.timestamp] Optional event timestamp; defaults to now
   */
  update({ securityId, openInterest, timestamp = new Date() }) {
    if (securityId === undefined || openInterest === undefined) return;
    const now = timestamp.getTime();
    const prev = this.state.get(securityId);
    if (prev) {
      const dt = (now - prev.timestamp) / 1000; // seconds
      if (dt > 0) {
        const velocity = (openInterest - prev.openInterest) / dt;
        if (this.threshold && Math.abs(velocity) >= this.threshold) {
          if (typeof this.onHighVelocity === 'function') {
            this.onHighVelocity({ securityId, velocity, oldOI: prev.openInterest, newOI: openInterest });
          }
        }
      }
    }
    this.state.set(securityId, { openInterest, timestamp: now });
  }
}

module.exports = { OIVelocityTracker };
