export const VAULT_ERROR_NAMES: Record<number, string> = {
  1: 'AlreadyInitialized',
  2: 'NotInitialized',
  3: 'InvalidAmount',
  4: 'AssetNotAllowed',
  5: 'RecipientNotWhitelisted',
  6: 'MissingMuxedId',
  7: 'InvalidMuxedContract',
  8: 'RouteNotFound',
  9: 'RouteInactive',
  10: 'RouteExpired',
  11: 'RouteAlreadySettled',
  12: 'InvalidSplitConfig',
  13: 'InsufficientSubBalance',
  14: 'InsufficientUnallocatedBalance',
  15: 'InsufficientUnreconciledBalance',
  16: 'DuplicateReconciliation',
  17: 'ExceedsDailyLimit',
  18: 'QuantumLockdownActive',
  19: 'SignatureExpired',
  20: 'PqSchemeMismatch',
  21: 'InvalidPqKeyOrSigLength',
  22: 'PqPublicKeyMismatch',
  23: 'InvalidDailyLimit',
  24: 'ArithmeticOverflow',
};

export function decodeContractError(rawError: string): string {
  const match = rawError.match(/Error\(Contract,\s*#(\d+)\)/);
  if (match) {
    const code = Number(match[1]);
    const name = VAULT_ERROR_NAMES[code];
    if (name) {
      return `VaultError::${name} (#${code})`;
    }
  }
  if (rawError.includes('Error(Crypto, InvalidInput)')) {
    return 'Protocol 30 Host Trap: Error(Crypto, InvalidInput) — ML-DSA signature or FIPS 204 context verification failed';
  }
  return rawError;
}
