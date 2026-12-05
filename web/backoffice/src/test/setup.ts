/// <reference types="@testing-library/jest-dom/vitest" />
import * as matchers from '@testing-library/jest-dom/matchers'
import { cleanup } from '@testing-library/react'
import { afterEach, expect } from 'vitest'

// Register the DOM matchers on this test run's own expect.
expect.extend(matchers)

afterEach(() => {
  cleanup()
})
