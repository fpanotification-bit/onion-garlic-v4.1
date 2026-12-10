export class ApiError extends Error {
  status: number;
  requiresConfirmation?: boolean;
  isProxyBlocked?: boolean;
  requiresGoogleBridge?: boolean;

  constructor(
    message: string,
    status: number,
    requiresConfirmation = false,
    isProxyBlocked = false,
    requiresGoogleBridge = false
  ) {
    super(message);
    this.status = status;
    this.requiresConfirmation = requiresConfirmation;
    this.isProxyBlocked = isProxyBlocked;
    this.requiresGoogleBridge = requiresGoogleBridge;
  }
}
