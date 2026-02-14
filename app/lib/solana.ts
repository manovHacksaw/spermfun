import {
  Connection,
  PublicKey,
  SystemProgram,
} from '@solana/web3.js';
import { AnchorProvider, Program, BN } from '@coral-xyz/anchor';
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddress,
} from '@solana/spl-token';
import type { WalletContextState } from '@solana/wallet-adapter-react';

// Import IDL - ensure this path is correct after build
// eslint-disable-next-line @typescript-eslint/no-var-requires
const IDL = require('../../target/idl/sperm_game.json');

// Program ID - deployed contract
export const PROGRAM_ID = new PublicKey(
  '7VfYActk3ZhYtJuRxGRriiZDMLgGDLonfEVddjfvPFWA'
);

// Game state PDA seeds
export const GAME_STATE_SEED = 'game_state';
export const PLAYER_ROUND_SEED = 'player_round';

/**
 * Get game state PDA
 */
export function getGameStatePDA(): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from(GAME_STATE_SEED)],
    PROGRAM_ID
  );
  return pda;
}

/**
 * Get player round PDA
 */
export function getPlayerRoundPDA(
  player: PublicKey,
  roundId: number,
  columnIndex: number
): PublicKey {
  const roundIdBuffer = Buffer.alloc(8);
  roundIdBuffer.writeBigUInt64LE(BigInt(roundId));

  const columnIndexBuffer = Buffer.alloc(4);
  columnIndexBuffer.writeUInt32LE(columnIndex);

  const [pda] = PublicKey.findProgramAddressSync(
    [
      Buffer.from(PLAYER_ROUND_SEED),
      player.toBuffer(),
      roundIdBuffer,
      columnIndexBuffer,
    ],
    PROGRAM_ID
  );
  return pda;
}

/**
 * Create Anchor program instance
 */
export function getProgram(
  connection: Connection,
  wallet?: WalletContextState
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
): any {
  const provider = wallet?.publicKey
    ? new AnchorProvider(connection, wallet as any, {
        commitment: 'confirmed',
      })
    : new AnchorProvider(connection, {} as any, { commitment: 'confirmed' });

  return new Program(IDL, provider);
}

/**
 * Place bets on boxes - calls on-chain program
 */
export async function placeBets(
  connection: Connection,
  wallet: WalletContextState,
  roundId: number,
  columnIndex: number,
  boxSelections: Array<{
    boxIndex: number;
    betAmount: number;
    multiplier: number;
  }>,
  totalBetAmount: number,
  mintAddress: PublicKey
): Promise<string> {
  if (!wallet.publicKey || !wallet.signTransaction) {
    throw new Error('Wallet not connected');
  }

  const provider = new AnchorProvider(connection, wallet as any, {
    commitment: 'confirmed',
  });
  const program = new Program<SpermGame>(IDL as SpermGame, PROGRAM_ID, provider);

  const gameState = getGameStatePDA();

  // Fetch game state to get house vault address
  const gameStateAccount = await program.account.gameState.fetch(gameState);

  const playerTokenAccount = await getAssociatedTokenAddress(
    mintAddress,
    wallet.publicKey
  );

  // Format box bets for on-chain call
  const boxBets = boxSelections.map((sel) => ({
    boxIndex: sel.boxIndex,
    betAmount: new BN(sel.betAmount),
    multiplier: Math.floor(sel.multiplier * 100), // Convert to basis points (1.5x -> 150)
  }));

  // Build and send transaction
  const tx = await program.methods
    .placeBets(new BN(roundId), columnIndex, boxBets, new BN(totalBetAmount))
    .accounts({
      playerRound: getPlayerRoundPDA(wallet.publicKey, roundId, columnIndex),
      player: wallet.publicKey,
      playerTokenAccount,
      gameState,
      houseVault: gameStateAccount.houseVault,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  return tx;
}

/**
 * Get game state account data
 */
export async function getGameState(
  connection: Connection,
  wallet?: WalletContextState
) {
  const program = getProgram(connection, wallet);
  const gameState = getGameStatePDA();

  try {
    const account = await program.account.gameState.fetch(gameState);
    return {
      authority: account.authority,
      mint: account.mint,
      houseVault: account.houseVault,
      totalGames: account.totalGames.toNumber(),
      totalVolume: account.totalVolume.toNumber(),
      houseEdge: account.houseEdge,
      currentRoundId: account.currentRoundId.toNumber(),
      currentColumn: account.currentColumn,
      lastWinningBox: account.lastWinningBox,
      lastVrfSeed: account.lastVrfSeed,
    };
  } catch (error) {
    console.error('Error fetching game state:', error);
    return null;
  }
}

/**
 * Get player token balance
 */
export async function getPlayerBalance(
  connection: Connection,
  walletAddress: PublicKey,
  mintAddress: PublicKey
): Promise<number> {
  try {
    const tokenAccount = await getAssociatedTokenAddress(
      mintAddress,
      walletAddress
    );

    const balance = await connection.getTokenAccountBalance(tokenAccount);
    return balance.value.uiAmount || 0;
  } catch (error) {
    console.error('Error fetching balance:', error);
    return 0;
  }
}

/**
 * Get player round account data
 */
export async function getPlayerRound(
  connection: Connection,
  player: PublicKey,
  roundId: number,
  columnIndex: number,
  wallet?: WalletContextState
) {
  const program = getProgram(connection, wallet);
  const playerRound = getPlayerRoundPDA(player, roundId, columnIndex);

  try {
    const account = await program.account.playerRound.fetch(playerRound);
    return {
      player: account.player,
      roundId: account.roundId.toNumber(),
      columnIndex: account.columnIndex,
      boxSelections: account.boxSelections.map((bet: any) => ({
        boxIndex: bet.boxIndex,
        betAmount: bet.betAmount.toNumber(),
        multiplier: bet.multiplier,
      })),
      totalBetAmount: account.totalBetAmount.toNumber(),
      settled: account.settled,
      won: account.won,
      payoutAmount: account.payoutAmount.toNumber(),
      timestamp: account.timestamp.toNumber(),
    };
  } catch (error) {
    console.error('Error fetching player round:', error);
    return null;
  }
}

/**
 * Subscribe to ColumnResult events
 */
export function subscribeToColumnResults(
  connection: Connection,
  onResult: (event: {
    roundId: number;
    columnIndex: number;
    winningBox: number;
    vrfSeed: Uint8Array;
  }) => void
): number {
  const program = getProgram(connection);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const listener = program.addEventListener('ColumnResult', (event: any) => {
    onResult({
      roundId: event.roundId.toNumber(),
      columnIndex: event.columnIndex,
      winningBox: event.winningBox,
      vrfSeed: new Uint8Array(event.vrfSeed),
    });
  });

  return listener;
}

/**
 * Unsubscribe from events
 */
export async function unsubscribeFromEvents(
  connection: Connection,
  listenerId: number
): Promise<void> {
  const program = getProgram(connection);
  await program.removeEventListener(listenerId);
}

/**
 * Format wallet address for display
 */
export function formatAddress(address: string, chars = 4): string {
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

/**
 * Format token amount
 */
export function formatTokenAmount(amount: number, decimals = 2): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount);
}
