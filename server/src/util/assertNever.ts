// Compile-time exhaustiveness check for discriminated unions. If a new
// variant is added and a switch forgets it, the call no longer type-checks.
export function assertNever(value: never): never {
  throw new Error(`unhandled variant: ${JSON.stringify(value)}`);
}
