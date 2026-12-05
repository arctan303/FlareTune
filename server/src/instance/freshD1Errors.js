const readQuotaError = /\bdaily row read limit\b/iu;
const transientError = /(?:D1 DB is overloaded|D1 DB.*(?:reset|exceeded timeout)|cannot resolve D1 DB due to transient issue)/iu;
const d1ErrorPrefix = /\bD1_(?:ERROR|EXEC_ERROR)\b/u;
const connectivityError = /(?:network connection lost|replica disconnected from primary)/iu;
const missingInstanceTable = /\bno such table:\s*(?:main\.)?ft_instance\b/iu;

function hasErrorMessage(error, pattern) {
  return pattern.test(String(error?.message ?? error ?? ''))
    || pattern.test(String(error?.cause?.message ?? error?.cause ?? ''));
}

export function isD1ReadQuotaError(error) {
  return hasErrorMessage(error, readQuotaError);
}

export function isTransientD1Error(error) {
  return hasErrorMessage(error, transientError)
    || (hasErrorMessage(error, d1ErrorPrefix) && hasErrorMessage(error, connectivityError));
}

export function isMissingInstanceTable(error) {
  return hasErrorMessage(error, missingInstanceTable);
}

export function retryAfterDailyD1Reset(now = Date.now()) {
  const day = 86_400_000;
  return Math.ceil((day - now % day) / 1000);
}
