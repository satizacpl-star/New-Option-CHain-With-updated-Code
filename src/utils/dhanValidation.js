/**
 * Dhan API Validation Utilities
 * 
 * Production-grade validation helpers for Dhan broker API
 * Prevents bad API calls and provides clear error messages
 */

/**
 * Validate order parameters before placing/modifying order
 * @param {Object} order - Order parameters
 * @param {boolean} isModify - Whether this is a modify operation (some fields optional)
 * @returns {Object} - { valid: boolean, errors: string[] }
 */
export function validateOrderParams(order, isModify = false) {
  const errors = [];

  // Required fields for new orders
  if (!isModify) {
    if (!order.transactionType) {
      errors.push("transactionType is required (BUY/SELL)");
    } else if (!["BUY", "SELL"].includes(order.transactionType)) {
      errors.push("transactionType must be BUY or SELL");
    }

    if (!order.exchangeSegment) {
      errors.push("exchangeSegment is required");
    }

    if (!order.productType) {
      errors.push("productType is required");
    }

    if (!order.securityId) {
      errors.push("securityId is required");
    }
  }

  // Order type validation
  if (order.orderType) {
    const validOrderTypes = ["LIMIT", "MARKET", "STOP_LOSS", "STOP_LOSS_MARKET"];
    if (!validOrderTypes.includes(order.orderType)) {
      errors.push(`orderType must be one of: ${validOrderTypes.join(", ")}`);
    }
  } else if (!isModify) {
    errors.push("orderType is required");
  }

  // Validity validation
  if (order.validity) {
    if (!["DAY", "IOC"].includes(order.validity)) {
      errors.push("validity must be DAY or IOC");
    }
  } else if (!isModify) {
    errors.push("validity is required");
  }

  // Quantity validation
  if (order.quantity !== undefined) {
    if (!Number.isFinite(order.quantity)) {
      errors.push("quantity must be a number");
    } else if (order.quantity <= 0) {
      errors.push("quantity must be positive");
    } else if (!Number.isInteger(order.quantity)) {
      errors.push("quantity must be an integer");
    } else if (order.quantity > 100000) {
      errors.push("quantity exceeds maximum limit (100000)");
    }
  } else if (!isModify) {
    errors.push("quantity is required");
  }

  // Price validation for LIMIT orders
  if (order.orderType === "LIMIT") {
    if (order.price === undefined) {
      errors.push("price is required for LIMIT orders");
    } else if (!Number.isFinite(order.price)) {
      errors.push("price must be a number");
    } else if (order.price <= 0) {
      errors.push("price must be positive");
    } else if (order.price > 1000000) {
      errors.push("price exceeds reasonable limit");
    }
  }

  // Trigger price validation for STOP_LOSS orders
  if (order.orderType === "STOP_LOSS" || order.orderType === "STOP_LOSS_MARKET") {
    if (order.triggerPrice === undefined) {
      errors.push("triggerPrice is required for STOP_LOSS orders");
    } else if (!Number.isFinite(order.triggerPrice)) {
      errors.push("triggerPrice must be a number");
    } else if (order.triggerPrice <= 0) {
      errors.push("triggerPrice must be positive");
    }
  }

  // Disclosed quantity validation
  if (order.disclosedQuantity !== undefined) {
    if (!Number.isFinite(order.disclosedQuantity)) {
      errors.push("disclosedQuantity must be a number");
    } else if (order.disclosedQuantity < 0) {
      errors.push("disclosedQuantity cannot be negative");
    } else if (order.quantity && order.disclosedQuantity > order.quantity) {
      errors.push("disclosedQuantity cannot exceed quantity");
    }
  }

  // Bracket order validation
  if (order.productType === "BO") {
    if (!Number.isFinite(order.boProfitValue) || order.boProfitValue <= 0) {
      errors.push("boProfitValue must be positive for BO orders");
    }
    if (!Number.isFinite(order.boStopLossValue) || order.boStopLossValue <= 0) {
      errors.push("boStopLossValue must be positive for BO orders");
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Validate security ID format
 * @param {string} securityId - Security ID to validate
 * @returns {Object} - { valid: boolean, errors: string[] }
 */
export function validateSecurityId(securityId) {
  const errors = [];

  if (!securityId) {
    errors.push("securityId is required");
  } else if (typeof securityId !== "string") {
    errors.push("securityId must be a string");
  } else if (securityId.trim().length === 0) {
    errors.push("securityId cannot be empty");
  } else if (!/^\d+$/.test(securityId)) {
    errors.push("securityId must contain only digits");
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Validate position conversion parameters
 * @param {Object} conversion - Conversion parameters
 * @returns {Object} - { valid: boolean, errors: string[] }
 */
export function validateConvertPosition(conversion) {
  const errors = [];

  if (!conversion.securityId) {
    errors.push("securityId is required");
  }

  if (!conversion.exchangeSegment) {
    errors.push("exchangeSegment is required");
  }

  if (!conversion.positionType) {
    errors.push("positionType is required");
  } else if (!["LONG", "SHORT"].includes(conversion.positionType)) {
    errors.push("positionType must be LONG or SHORT");
  }

  if (!conversion.fromProductType) {
    errors.push("fromProductType is required");
  }

  if (!conversion.toProductType) {
    errors.push("toProductType is required");
  }

  if (conversion.fromProductType === conversion.toProductType) {
    errors.push("fromProductType and toProductType must be different");
  }

  if (!Number.isFinite(conversion.convertQty) || conversion.convertQty <= 0) {
    errors.push("convertQty must be a positive number");
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Validate historical data request parameters
 * @param {Object} request - Historical data request
 * @param {boolean} isIntraday - Whether this is intraday request
 * @returns {Object} - { valid: boolean, errors: string[] }
 */
export function validateHistoricalDataRequest(request, isIntraday = false) {
  const errors = [];

  if (!request.exchangeSegment) {
    errors.push("exchangeSegment is required");
  }

  if (isIntraday) {
    if (!request.securityId) {
      errors.push("securityId is required for intraday data");
    }
    if (!request.instrument) {
      errors.push("instrument is required for intraday data");
    }
  } else {
    if (!request.symbol) {
      errors.push("symbol is required for daily data");
    }
    if (!request.instrument) {
      errors.push("instrument is required for daily data");
    }
    if (!request.fromDate) {
      errors.push("fromDate is required");
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(request.fromDate)) {
      errors.push("fromDate must be in YYYY-MM-DD format");
    }
    if (!request.toDate) {
      errors.push("toDate is required");
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(request.toDate)) {
      errors.push("toDate must be in YYYY-MM-DD format");
    }

    // Date range validation
    if (request.fromDate && request.toDate) {
      const from = new Date(request.fromDate);
      const to = new Date(request.toDate);
      if (from > to) {
        errors.push("fromDate must be before toDate");
      }
      const daysDiff = (to - from) / (1000 * 60 * 60 * 24);
      if (daysDiff > 365) {
        errors.push("date range cannot exceed 365 days");
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Validate option chain request parameters
 * @param {Object} request - Option chain request
 * @returns {Object} - { valid: boolean, errors: string[] }
 */
export function validateOptionChainRequest(request) {
  const errors = [];

  if (!request.UnderlyingScrip) {
    errors.push("UnderlyingScrip is required");
  } else if (!Number.isFinite(Number(request.UnderlyingScrip))) {
    errors.push("UnderlyingScrip must be a number");
  }

  if (!request.UnderlyingSeg) {
    errors.push("UnderlyingSeg is required");
  }

  // Expiry is optional, but if provided should be in correct format
  if (request.Expiry && !/^\d{4}-\d{2}-\d{2}$/.test(request.Expiry)) {
    errors.push("Expiry must be in YYYY-MM-DD format");
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Validate order ID
 * @param {string|number} orderId - Order ID to validate
 * @returns {Object} - { valid: boolean, errors: string[] }
 */
export function validateOrderId(orderId) {
  const errors = [];

  if (!orderId) {
    errors.push("orderId is required");
  } else if (typeof orderId !== "string" && typeof orderId !== "number") {
    errors.push("orderId must be a string or number");
  } else if (String(orderId).trim().length === 0) {
    errors.push("orderId cannot be empty");
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Sanitize order parameters (remove undefined/null values)
 * @param {Object} order - Order parameters
 * @returns {Object} - Sanitized order object
 */
export function sanitizeOrderParams(order) {
  const sanitized = {};
  
  for (const [key, value] of Object.entries(order)) {
    if (value !== undefined && value !== null) {
      sanitized[key] = value;
    }
  }
  
  return sanitized;
}

/**
 * Format validation errors for display
 * @param {string[]} errors - Array of error messages
 * @returns {string} - Formatted error message
 */
export function formatValidationErrors(errors) {
  if (errors.length === 0) return "";
  if (errors.length === 1) return errors[0];
  return `Multiple validation errors:\n  - ${errors.join("\n  - ")}`;
}

/**
 * Validate and throw if invalid
 * @param {Object} validationResult - Result from validation function
 * @param {string} context - Context for error message
 * @throws {Error} - If validation fails
 */
export function validateOrThrow(validationResult, context = "Validation") {
  if (!validationResult.valid) {
    throw new Error(`${context} failed: ${formatValidationErrors(validationResult.errors)}`);
  }
}

/**
 * Create validation error object
 * @param {string[]} errors - Array of error messages
 * @returns {Error} - Error object with validation details
 */
export function createValidationError(errors) {
  const error = new Error(formatValidationErrors(errors));
  error.name = "ValidationError";
  error.validationErrors = errors;
  return error;
}
