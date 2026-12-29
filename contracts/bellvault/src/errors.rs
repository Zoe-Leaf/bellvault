use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidAmount = 3,
    AssetNotAllowed = 4,
    RecipientNotWhitelisted = 5,
    MissingMuxedId = 6,
    InvalidMuxedContract = 7,
    RouteNotFound = 8,
    RouteInactive = 9,
    RouteExpired = 10,
    RouteAlreadySettled = 11,
    InvalidSplitConfig = 12,
    InsufficientSubBalance = 13,
    InsufficientUnallocatedBalance = 14,
    InsufficientUnreconciledBalance = 15,
    DuplicateReconciliation = 16,
    ExceedsDailyLimit = 17,
    QuantumLockdownActive = 18,
    SignatureExpired = 19,
    PqSchemeMismatch = 20,
    InvalidPqKeyOrSigLength = 21,
    PqPublicKeyMismatch = 22,
    InvalidDailyLimit = 23,
    ArithmeticOverflow = 24,
}
