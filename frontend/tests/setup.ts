/// <reference types="@testing-library/jest-dom" />
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';

// React 18+ uses this flag to detect that it is running under a testing
// environment that supports act(); happy-dom doesn't set it on its own.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Clear the rendered DOM between tests so selectors don't match stale output.
afterEach(() => {
  cleanup();
});
