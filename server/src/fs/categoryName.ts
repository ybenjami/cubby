// A category name becomes exactly one directory directly under the organize
// root. Names come from the model, from the user's rename and from the memory
// file — all untrusted — so they are checked here before any filesystem use.

const MAX_LENGTH = 60;
// Characters Windows refuses in a name, plus both path separators.
const FORBIDDEN_CHARS = /[<>:"/\\|?*]/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function categoryNameProblem(name: unknown): string | null {
  if (typeof name !== 'string' || name.length === 0) return 'name is empty';
  if (name.length > MAX_LENGTH) return `name is longer than ${MAX_LENGTH} characters`;
  if (name.trim() !== name) return 'name starts or ends with whitespace';
  if (CONTROL_CHARS.test(name)) return 'name contains a control character';
  if (FORBIDDEN_CHARS.test(name)) return 'name contains a path separator or reserved character';
  // Leading dot covers `.`, `..`, `.cubby`, `.git` and every hidden name.
  if (name.startsWith('.')) return 'name starts with a dot';
  if (name.endsWith('.')) return 'name ends with a dot';
  if (WINDOWS_RESERVED.test(name)) return 'name is reserved by the operating system';
  return null;
}

export function isValidCategoryName(name: unknown): name is string {
  return categoryNameProblem(name) === null;
}
