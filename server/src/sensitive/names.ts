// Patterns from docs/intent.md guard rail 1 and docs/SPEC.md §F5.
// Case-insensitive throughout.
//
// This is a deliberately broad classifier: better to flag a false positive and
// ask the user than to let a secret slip through. Everything it flags is
// surfaced to the user for an explicit decision; nothing is moved silently.

export function isSensitiveName(filename: string): boolean {
  const name = filename.toLowerCase();
  if (name === '.env') return true;
  if (name.startsWith('.env.')) return true;
  if (name.endsWith('.pem')) return true;
  if (name.endsWith('.key')) return true;
  if (name === 'id_rsa') return true;
  if (name.startsWith('credentials')) return true;
  if (name.includes('secret')) return true;
  if (name.includes('token')) return true;
  return false;
}
