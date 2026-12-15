const EXCLUDED_ISSUE_PATTERN =
  /\b(?:duplicate(?:d|s)?|unique constraint|already exists|mismatch(?:ed|es)?|does not match|doesn't match|not matching)\b/i;

export function isExcludedDuplicateOrMismatch(value: unknown): boolean {
  return EXCLUDED_ISSUE_PATTERN.test(String(value ?? ''));
}
