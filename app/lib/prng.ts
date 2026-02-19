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
 * computeNoise - Simple 1D smoothing noise
 * Returns value between -1 and 1
 */
function computeNoise(seed: number, step: number): number {
  const rng = mulberry32(seed + step);
  return (rng() * 2) - 1;
}

/**
 * Compute interpolated noise at a specific step.
 * Uses linear interpolation between integer steps for smoothness.
 */
function interpolatedNoise(seed: number, step: number, scale: number): number {
  const scaledStep = step * scale;
  const floorStep = Math.floor(scaledStep);
  const ceilStep = floorStep + 1;
  const t = scaledStep - floorStep;

  // Smoothstep interpolation
  const smoothT = t * t * (3 - 2 * t);

  const n0 = computeNoise(seed, floorStep);
  const n1 = computeNoise(seed, ceilStep);

  return n0 * (1 - smoothT) + n1 * smoothT;
}

/**
 * Compute deterministic Y position at a specific step within a column.
 * ABSOLUTE POSITIONING: Does not depend on previous Y.
 * Returns Y percentage (0-100).
 */
export function computeYAtStep(
  vrfSeed: Uint8Array,
  stepInColumn: number,
  _startY: number, // Deprecated, kept for signature compatibility
  _movementScale: number = 3.0 // Deprecated
): number {
  const seed = vrfToSeed(vrfSeed);

  // Use a low frequency for the main path (the "winding" river look)
  // We use stepInColumn to drive the noise.
  // We add a large offset to the seed based on column index? 
  // vrfSeed is unique per column, so we just use stepInColumn.

  const frequency = 0.05; // How fast it wiggles
  const amplitude = 35;   // How far from center it goes (35% up/down)

  const noiseVal = interpolatedNoise(seed, stepInColumn, frequency);

  // Center is 50%.
  let y = 50 + (noiseVal * amplitude);

  // Clamp
  return Math.max(5, Math.min(95, y));
}

/**
 * Compute the ending Y of an entire column (used to chain columns together).
 * For the new absolute system, this is just computeYAtStep at the last step.
 */
export function computeColumnEndY(
  vrfSeed: Uint8Array,
  startY: number,
  stepsPerColumn: number,
  movementScale: number = 3.0
): number {
  return computeYAtStep(vrfSeed, stepsPerColumn - 1, startY, movementScale);
}
