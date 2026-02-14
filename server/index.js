const express = require('express');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { Server } = require('socket.io');
const { Connection, PublicKey, Keypair } = require('@solana/web3.js');
const { AnchorProvider, Program, BN } = require('@coral-xyz/anchor');
const SettlementService = require('./settlement');

// Load IDL
const IDL = require('../target/idl/sperm_game.json');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

// Configuration
const PROGRAM_ID = new PublicKey('7VfYActk3ZhYtJuRxGRriiZDMLgGDLonfEVddjfvPFWA');
const MAGIC_BLOCK_RPC = process.env.MAGIC_BLOCK_RPC || 'https://devnet.magicblock.app';
const DEVNET_RPC = process.env.SOLANA_RPC || 'https://api.devnet.solana.com';
const VRF_PREFETCH_COLUMNS = 3; // Request VRF seeds 3 columns ahead
const SEED_BUFFER_SIZE = 30; // Number of seeds to send on player join (need 25 for initial grid + buffer)

// Load authority keypair from environment or file
let authority;
try {
  const keypairPath = process.env.AUTHORITY_KEYPAIR_PATH || path.join(__dirname, 'authority.json');
  if (fs.existsSync(keypairPath)) {
    const keypairData = JSON.parse(fs.readFileSync(keypairPath, 'utf-8'));
    authority = Keypair.fromSecretKey(new Uint8Array(keypairData));
    console.log(`Authority loaded: ${authority.publicKey.toString()}`);
  } else {
    console.warn('No authority keypair found. Settlement will be disabled.');
    authority = null;
  }
} catch (error) {
  console.error('Failed to load authority keypair:', error);
  authority = null;
}

// Load mint address from environment
const mintAddress = process.env.SPL_MINT_ADDRESS
  ? new PublicKey(process.env.SPL_MINT_ADDRESS)
  : null;

// Solana connections
const connection = new Connection(DEVNET_RPC, 'confirmed');
const magicBlockConnection = new Connection(MAGIC_BLOCK_RPC, 'confirmed');

// Initialize Anchor program
let program;
let settlementService;

if (authority) {
  const provider = new AnchorProvider(
    connection,
    {
      publicKey: authority.publicKey,
      signTransaction: async (tx) => {
        tx.sign(authority);
        return tx;
      },
      signAllTransactions: async (txs) => {
        return txs.map((tx) => {
          tx.sign(authority);
          return tx;
        });
      },
    },
    { commitment: 'confirmed' }
  );

  program = new Program(IDL, provider);

  if (mintAddress) {
    settlementService = new SettlementService(connection, authority, program, mintAddress);
    console.log(`Settlement service initialized with mint: ${mintAddress.toString()}`);
  }
}

// Game state
const activePlayers = new Map();
const currentRound = {
  id: Date.now(),
  columnIndex: 0,
  bets: [],
};

// VRF seed storage for deterministic snake sync
const columnVrfSeeds = new Map();

// Global game clock state for synchronization
const gameClockState = {
  serverStartTime: Date.now(),
  gameStartTime: Date.now(), // Set to current time, represents game epoch
  currentGameTime: 0,
  lastTickTime: Date.now(),
};

/**
 * Get game state PDA
 */
function getGameStatePDA() {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from('game_state')],
    PROGRAM_ID
  );
  return pda;
}

/**
 * Request VRF for a column via Magic Block
 */
async function requestColumnVRF(roundId, columnIndex) {
  if (!program || !authority) {
    console.warn('Program not initialized, using fallback VRF');
    return generateFallbackVRF(roundId, columnIndex);
  }

  try {
    const gameState = getGameStatePDA();

    // Magic Block oracle queue address (from SDK constant embedded in IDL)
    const oracleQueue = new PublicKey(
      process.env.MAGIC_BLOCK_ORACLE_QUEUE ||
        'Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh'
    );

    const tx = await program.methods
      .requestColumnResult(new BN(roundId), columnIndex)
      .accounts({
        authority: authority.publicKey,
        gameState,
        oracleQueue,
      })
      .signers([authority])
      .rpc();

    console.log(`VRF requested for column ${columnIndex}: ${tx}`);
    return { requested: true, tx };
  } catch (error) {
    console.error('VRF request failed, using fallback:', error.message);
    return generateFallbackVRF(roundId, columnIndex);
  }
}

/**
 * Fallback VRF using deterministic hash (for when Magic Block is unavailable)
 * This provides consistency but is not cryptographically verifiable
 */
function generateFallbackVRF(roundId, columnIndex) {
  const crypto = require('crypto');

  // Create deterministic seed from round and column
  const seedString = `${roundId}-${columnIndex}-${Date.now()}`;
  const hash = crypto.createHash('sha256').update(seedString).digest();

  const winningBox = hash[0] % 5;
  const vrfSeed = hash;

  return {
    requested: false,
    winningBox,
    vrfSeed,
    seedHex: hash.toString('hex'),
  };
}

/**
 * Generate deterministic box multipliers from VRF seed
 */
function generateBoxMultipliers(vrfSeed, columnIndex) {
  const boxes = [];

  // Use VRF seed + column index to generate deterministic multipliers
  for (let i = 0; i < 5; i++) {
    // Create seed for this specific box
    const boxSeed = vrfSeed[i] + vrfSeed[(i + 5) % 32] + columnIndex;
    // Generate multiplier between 1.1x and 2.0x
    const normalized = (boxSeed % 90) / 100; // 0.00 to 0.90
    const multiplier = parseFloat((1.1 + normalized).toFixed(2));

    boxes.push({
      id: `col${columnIndex}-row${i}`,
      multiplier,
      row: i,
      colIndex: columnIndex,
    });
  }

  return boxes;
}

/**
 * Process column and determine winner
 */
async function processColumn(columnIndex) {
  console.log(`Processing column ${columnIndex}...`);

  // PRE-FETCH: Request VRF for future columns (N ahead)
  const prefetchColumnIndex = columnIndex + VRF_PREFETCH_COLUMNS;
  requestColumnVRF(currentRound.id, prefetchColumnIndex).catch(err => {
    console.error(`Pre-fetch VRF failed for column ${prefetchColumnIndex}:`, err.message);
  });

  // Check if we already have VRF for current column (from previous pre-fetch)
  let vrfSeed = columnVrfSeeds.get(columnIndex);
  let winningBox;
  let isFallback = false;

  if (vrfSeed) {
    // VRF seed available from pre-fetch
    winningBox = vrfSeed[0] % 5;
    console.log(`Column ${columnIndex}: Box ${winningBox} wins! (Pre-fetched VRF)`);
  } else {
    // VRF not available - generate fallback
    console.warn(`VRF seed missing for column ${columnIndex}, using fallback`);
    const fallback = generateFallbackVRF(currentRound.id, columnIndex);
    vrfSeed = fallback.vrfSeed;
    winningBox = fallback.winningBox;
    isFallback = true;

    // Store fallback seed
    columnVrfSeeds.set(columnIndex, vrfSeed);
  }

  // Generate deterministic box multipliers from VRF seed
  const boxes = generateBoxMultipliers(vrfSeed, columnIndex);

  // Emit result to all clients with timestamp and box data
  io.emit('column-result', {
    columnIndex,
    winningBox,
    vrfSeed: Buffer.from(vrfSeed).toString('hex'),
    boxes, // Send box data to all clients
    roundId: currentRound.id,
    timestamp: Date.now(),
    fallback: isFallback,
  });

  // Settle bets for this column
  await settleBetsForColumn(columnIndex, winningBox);
}

/**
 * Settle all bets for a column
 */
async function settleBetsForColumn(columnIndex, winningBox) {
  const columnBets = currentRound.bets.filter((bet) => bet.columnIndex === columnIndex);

  for (const bet of columnBets) {
    try {
      const won = bet.boxIndex === winningBox;
      const payout = won ? Math.floor(bet.amount * bet.multiplier) : 0;

      // Try on-chain settlement if available
      let txSignature = null;
      if (settlementService) {
        try {
          const isUnsettled = await settlementService.isRoundUnsettled(
            bet.player,
            bet.roundId,
            bet.columnIndex
          );

          if (isUnsettled) {
            txSignature = await settlementService.settlePlayerRound(
              bet.player,
              bet.roundId,
              bet.columnIndex,
              winningBox
            );
          }
        } catch (settleError) {
          console.error(`On-chain settlement failed for ${bet.player}:`, settleError.message);
        }
      }

      // Notify player via WebSocket
      io.to(bet.socketId).emit('round-settled', {
        player: bet.player,
        roundId: currentRound.id,
        columnIndex,
        winningBox,
        won,
        payoutAmount: payout,
        txSignature,
      });

      // Update local player balance (for UI sync)
      const player = activePlayers.get(bet.player);
      if (player && won) {
        player.balance += payout;
      }
    } catch (error) {
      console.error('Error settling bet:', error);
    }
  }

  // Clean up processed bets
  currentRound.bets = currentRound.bets.filter((bet) => bet.columnIndex !== columnIndex);

  // Broadcast updated player list
  broadcastPlayerList();
}

/**
 * Listen for on-chain ColumnResult events
 */
function setupEventListeners() {
  if (!program) return;

  try {
    program.addEventListener('ColumnResult', async (event) => {
      const roundId = event.roundId.toNumber();
      const columnIndex = event.columnIndex;
      const winningBox = event.winningBox;
      const vrfSeed = new Uint8Array(event.vrfSeed);

      console.log(`On-chain ColumnResult: Column ${columnIndex}, Box ${winningBox} wins!`);

      // Store VRF seed
      columnVrfSeeds.set(columnIndex, vrfSeed);

      // Broadcast to all clients
      io.emit('column-result', {
        columnIndex,
        winningBox,
        vrfSeed: Buffer.from(vrfSeed).toString('hex'),
        roundId,
        onChain: true,
      });

      // Settle bets for this column
      await settleBetsForColumn(columnIndex, winningBox);
    });

    console.log('Listening for on-chain ColumnResult events');
  } catch (error) {
    console.error('Failed to setup event listeners:', error);
  }
}

/**
 * Broadcast player list to all clients
 */
function broadcastPlayerList() {
  const playersList = Array.from(activePlayers.values()).map((p) => ({
    address: p.address,
    balance: p.balance,
  }));
  io.emit('players-update', playersList);
}

// Heartbeat mechanism for clock drift correction (every 5 seconds)
setInterval(() => {
  const currentTime = Date.now();
  gameClockState.currentGameTime = currentTime - gameClockState.gameStartTime;
  gameClockState.lastTickTime = currentTime;

  io.emit('game-heartbeat', {
    serverTime: currentTime,
    gameTime: gameClockState.currentGameTime,
    currentColumn: getServerColumn(),
    roundId: currentRound.id,
  });
}, 5000);

// Column processing - derive column from game time (must match client formula)
const STEPS_PER_SECOND = 60;
const COLUMN_DURATION_STEPS = Math.floor(STEPS_PER_SECOND * 2.3); // 138 steps per column

function getServerColumn() {
  const gameTime = Date.now() - gameClockState.gameStartTime;
  const globalStep = Math.floor((gameTime / 1000) * STEPS_PER_SECOND);
  return Math.floor(globalStep / COLUMN_DURATION_STEPS);
}

let lastProcessedColumn = -1;
setInterval(async () => {
  const col = getServerColumn();
  if (col > lastProcessedColumn) {
    // Process any columns we may have skipped
    for (let c = lastProcessedColumn + 1; c <= col; c++) {
      currentRound.columnIndex = c;
      await processColumn(c);
    }
    lastProcessedColumn = col;
  }
}, 500); // Check every 500ms for smooth column transitions

// Socket.io connection handling
io.on('connection', (socket) => {
  // Player connected

  // Clock synchronization handler (NTP-style)
  socket.on('clock-sync-request', (clientTimestamp) => {
    const serverTime = Date.now();
    socket.emit('clock-sync-response', {
      clientTimestamp,
      serverTime,
      serverReceiveTime: serverTime,
    });
  });

  socket.on('join', (data) => {
    activePlayers.set(data.address, {
      socketId: socket.id,
      address: data.address,
      balance: data.balance,
      lastSeen: Date.now(),
    });

    broadcastPlayerList();
    console.log(`Player joined: ${data.address}`);

    // Build VRF seed buffer and box data from current column forward
    const currentCol = getServerColumn();
    const seedBuffer = {};
    const boxBuffer = {};

    // Ensure seeds exist for current + upcoming columns
    for (let i = currentCol; i < currentCol + SEED_BUFFER_SIZE; i++) {
      if (!columnVrfSeeds.has(i)) {
        const fallback = generateFallbackVRF(currentRound.id, i);
        columnVrfSeeds.set(i, fallback.vrfSeed);
      }
      const seed = columnVrfSeeds.get(i);
      seedBuffer[i] = Buffer.from(seed).toString('hex');
      boxBuffer[i] = generateBoxMultipliers(seed, i);
    }

    // Send current round info with game clock, seed buffer, and box data
    socket.emit('round-info', {
      roundId: currentRound.id,
      columnIndex: currentCol,
      serverTime: Date.now(),
      gameStartTime: gameClockState.gameStartTime,
      vrfSeeds: seedBuffer,
      boxData: boxBuffer,
    });
  });

  socket.on('place-bet', (data) => {
    const player = activePlayers.get(data.address);
    if (!player) return;

    // Parse box info
    const boxIdParts = data.boxId.match(/col(\d+)-row(\d+)/);
    if (!boxIdParts) {
      console.error('Invalid boxId format:', data.boxId);
      return;
    }

    const columnIndex = parseInt(boxIdParts[1]);
    const boxIndex = parseInt(boxIdParts[2]);

    // Add bet to current round
    currentRound.bets.push({
      socketId: socket.id,
      player: data.address,
      boxId: data.boxId,
      boxIndex,
      columnIndex,
      amount: data.amount,
      multiplier: data.multiplier || 1.5,
      roundId: data.roundId || currentRound.id,
      timestamp: Date.now(),
      txSignature: data.txSignature, // If bet was placed on-chain
    });

    console.log(`Bet placed: ${data.address} on col${columnIndex}-row${boxIndex} for $${data.amount}`);

    // Update player balance locally
    player.balance -= data.amount;
    broadcastPlayerList();
  });

  socket.on('player-win', (data) => {
    const player = activePlayers.get(data.address);
    if (player) {
      player.balance += data.amount;
      broadcastPlayerList();
    }
  });

  socket.on('disconnect', () => {
    // Remove player
    for (const [address, player] of activePlayers.entries()) {
      if (player.socketId === socket.id) {
        activePlayers.delete(address);
        console.log(`Player disconnected: ${address}`);
        break;
      }
    }

    broadcastPlayerList();
  });
});

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    roundId: currentRound.id,
    columnIndex: currentRound.columnIndex,
    activePlayers: activePlayers.size,
    settlementEnabled: !!settlementService,
  });
});

// Pre-generate VRF seeds for initial columns (for players joining mid-game)
// Pre-generate VRF seeds for initial columns
for (let i = 0; i < SEED_BUFFER_SIZE; i++) {
  if (!columnVrfSeeds.has(i)) {
    const fallback = generateFallbackVRF(currentRound.id, i);
    columnVrfSeeds.set(i, fallback.vrfSeed);
  }
}

// Setup event listeners
setupEventListeners();

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`Game server running on port ${PORT}`);
  console.log(`WebSocket ready for connections`);
  console.log(`Settlement service: ${settlementService ? 'enabled' : 'disabled'}`);
  console.log(`Magic Block RPC: ${MAGIC_BLOCK_RPC}`);
});
