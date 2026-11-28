const PLACEHOLDER_ACCOUNT_KEYWORDS =
  /(?:YOUR_BANK_ACCOUNT_NUMBER|PLACEHOLDER|DUMMY|TEST|DEMO|CHANGE_ME|REPLACE_ME)/i;

const PLACEHOLDER_API_KEY_KEYWORDS =
  /(?:GENERATE_A_LONG_RANDOM_WEBHOOK_KEY|YOUR_SEPAY_API_KEY|YOUR_API_KEY|YOUR_WEBHOOK_KEY|PLACEHOLDER|DUMMY|TEST|DEMO|CHANGE_ME|REPLACE_ME)/i;

const SEQUENTIAL_PLACEHOLDER_NUMBERS = new Set([
  '0123456789',
  '1234567890',
  '123456789',
  '9876543210',
]);

export function isPlaceholderSepayAccountNumber(value?: string | null): boolean {
  const normalized = value?.trim();
  if (!normalized) {
    return false;
  }

  const compact = normalized.replace(/[\s-]+/g, '');

  if (
    compact === '0000000001' ||
    /^(\d)\1+$/.test(compact) ||
    /^0{4,}\d$/.test(compact) ||
    SEQUENTIAL_PLACEHOLDER_NUMBERS.has(compact)
  ) {
    return true;
  }

  return PLACEHOLDER_ACCOUNT_KEYWORDS.test(normalized);
}

export function isPlaceholderSepayApiKey(value?: string | null): boolean {
  const normalized = value?.trim();
  if (!normalized) {
    return false;
  }

  const compact = normalized.replace(/[\s-]+/g, '');

  if (
    /^(.)\1+$/.test(compact) ||
    /^0{4,}\d$/.test(compact) ||
    SEQUENTIAL_PLACEHOLDER_NUMBERS.has(compact)
  ) {
    return true;
  }

  return PLACEHOLDER_API_KEY_KEYWORDS.test(normalized);
}
