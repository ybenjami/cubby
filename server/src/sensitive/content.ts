// Heuristic content classifier for a bounded peek (≤ 4 KiB). Not exhaustive;
// matches well-known secret shapes. Anthropic comes before OpenAI so that
// sk-ant-… is labelled correctly even though the OpenAI pattern would also
// match it.

export type SecretMatch = { readonly hit: true; readonly match: string } | { readonly hit: false };

const PATTERNS: readonly { readonly name: string; readonly re: RegExp }[] = [
  { name: 'PEM private key header', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'Anthropic API key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { name: 'OpenAI API key', re: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: 'AWS access key id', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub personal access token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}/ },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
];

export function looksLikeSecret(text: string): SecretMatch {
  for (const { name, re } of PATTERNS) {
    if (re.test(text)) return { hit: true, match: name };
  }
  return { hit: false };
}
