/**
 * Seeded PRNG utilities for deterministic snake movement
 * All clients using the same VRF seed will generate identical paths
 */

/**
 * Mulberry32 - fast seeded 32-bit PRNG
 * Returns a function that generates pseudo-random numbers between 0 and 1
 */
export function mulberry32(seed: number): () => number {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Convert 32-byte VRF output to a 32-bit seed number
 * Uses first 4 bytes as big-endian 32-bit integer
 */
export function vrfToSeed(vrfBytes: Uint8Array): number {
  if (vrfBytes.length < 4) {
    throw new Error('VRF bytes must be at least 4 bytes');
  }
  return (
    (vrfBytes[0] << 24) |
    (vrfBytes[1] << 16) |
    (vrfBytes[2] << 8) |
    vrfBytes[3]
  );
}

/**
 * Convert hex string to Uint8Array
 */
export function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

/**
 * Generate deterministic snake Y positions for a column
 * All clients with the same seed will compute identical positions
 */
export function generateSnakePath(
  vrfSeed: Uint8Array,
  numSteps: number,
  startY: number = 50,
  movementRange: number = 20
): number[] {
  const rng = mulberry32(vrfToSeed(vrfSeed));
  const positions: number[] = [startY];

  for (let i = 1; i < numSteps; i++) {
    // Generate delta in range [-movementRange/2, +movementRange/2]
    const delta = (rng() - 0.5) * movementRange;
    // Clamp to valid Y range (5% to 95% of container)
    const newY = Math.max(5, Math.min(95, positions[i - 1] + delta));
    positions.push(newY);
  }

  return positions;
}

/**
 * Get a seeded random value for snake movement at a specific step
 * Useful for real-time animation where you need one value at a time
 */
export function getSeededRandomAtStep(
  vrfSeed: Uint8Array,
  step: number
): number {
  const rng = mulberry32(vrfToSeed(vrfSeed));
  // Advance RNG to the desired step
  for (let i = 0; i < step; i++) {
    rng();
  }
  return rng();
}

/**
 * Create a seeded RNG from hex string
 */
export function createSeededRngFromHex(hexSeed: string): () => number {
  const bytes = hexToBytes(hexSeed);
  return mulberry32(vrfToSeed(bytes));
}

/**
 * Compute deterministic Y position at a specific step within a column.
 * Pure function: same (seed, step, startY) => same result on every client.
 * Replays the PRNG chain from step 0 to stepInColumn.
 */
export function computeYAtStep(
  vrfSeed: Uint8Array,
  stepInColumn: number,
  startY: number,
  movementScale: number = 3.0
): number {
  const rng = mulberry32(vrfToSeed(vrfSeed));
  let y = startY;
  for (let i = 0; i <= stepInColumn; i++) {
    const delta = (rng() - 0.5) * movementScale;
    y = Math.max(5, Math.min(95, y + delta));
  }
  return y;
}

/**
 * Compute the ending Y of an entire column (used to chain columns together).
 * stepsPerColumn = total PRNG steps in one column.
 */
export function computeColumnEndY(
  vrfSeed: Uint8Array,
  startY: number,
  stepsPerColumn: number,
  movementScale: number = 3.0
): number {
  return computeYAtStep(vrfSeed, stepsPerColumn - 1, startY, movementScale);
}
