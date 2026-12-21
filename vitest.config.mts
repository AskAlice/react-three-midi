import { defineConfig } from 'vitest/config';

// Unit tests for the TypeScript side, run against the real WebAssembly core.
// The Rust core has its own tests: `cargo test` in crates/midi-core.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], environment: 'node' } });
