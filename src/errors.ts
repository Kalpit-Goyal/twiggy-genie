export class AppError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(code: string, message: string, status = 400, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export const ERROR_STATUS: Record<string, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  INVALID_CREDENTIALS: 401,
  ALLERGEN_VIOLATION: 409,
  DIET_VIOLATION: 409,
  RESTAURANT_CLOSED: 409,
  CART_RESTAURANT_MISMATCH: 409,
  CART_EMPTY: 409,
  ITEM_NOT_IN_CART: 409,
  INVALID_QUANTITY: 400,
  CONFIRMATION_REQUIRED: 400,
  CONFIRMATION_INVALID: 400,
  CONFIRMATION_EXPIRED: 410,
  CONFIRMATION_USED: 410,
  CONFIRMATION_INVALIDATED: 409,
  BUDGET_CONFIRMATION_REQUIRED: 409,
  ORDER_NOT_CANCELLABLE: 409,
  CONVERSATION_NOT_FOUND: 404,
  GROUP_NOT_FOUND: 404,
  GROUP_EXPIRED: 410,
  GROUP_FORBIDDEN: 403,
};
