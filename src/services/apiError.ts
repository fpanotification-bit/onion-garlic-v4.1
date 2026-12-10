export class ApiError extends Error {
  status: number;
  requiresConfirmation?: boolean;
  isProxyBlocked?: boolean;

  constructor(
    message: string,
    status: number,
    requiresConfirmation = false,
    isProxyBlocked = false
  ) {
    super(message);
    this.status = status;
    this.requiresConfirmation = requiresConfirmation;
    this.isProxyBlocked = isProxyBlocked;
  }
}
