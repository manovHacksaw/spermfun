import { Connection, PublicKey, Transaction, SystemProgram } from '@solana/web3.js';
import { AnchorProvider, Program, Idl } from '@coral-xyz/anchor';
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddress } from '@solana/spl-token';

// Program ID - update after deployment
export const PROGRAM_ID = new PublicKey('FdJtatgN4edaqovJG4VzdLTmDDy8twNkRXUnSqhXCEq3');

// Game state PDA seeds
export const GAME_STATE_SEED = 'game_state';
export const PLAYER_ROUND_SEED = 'player_round';

/**
 * Get game state PDA
 */
export function getGameStatePDA() {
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
) {
  const [pda] = PublicKey.findProgramAddressSync(
    [
      Buffer.from(PLAYER_ROUND_SEED),
      player.toBuffer(),
      Buffer.from(new Uint8Array(new BigUint64Array([BigInt(roundId)]).buffer)),
      Buffer.from(new Uint8Array(new Uint32Array([columnIndex]).buffer)),
    ],
    PROGRAM_ID
  );
  return pda;
}

/**
 * Place bets on boxes
 */
export async function placeBets(
  connection: Connection,
  wallet: any,
  roundId: number,
  columnIndex: number,
  boxSelections: Array<{ boxIndex: number; betAmount: number; multiplier: number }>,
  totalBetAmount: number,
  mintAddress: PublicKey
) {
  if (!wallet.publicKey) throw new Error('Wallet not connected');

  const gameState = getGameStatePDA();
  const playerRound = getPlayerRoundPDA(wallet.publicKey, roundId, columnIndex);
  
  const playerTokenAccount = await getAssociatedTokenAddress(
    mintAddress,
    wallet.publicKey
  );

  // Create instruction data
  const boxBets = boxSelections.map((sel) => ({
    boxIndex: sel.boxIndex,
    betAmount: BigInt(sel.betAmount),
    multiplier: sel.multiplier * 100, // Convert to basis points
  }));

  // TODO: Build actual transaction with Anchor
  // This is a placeholder structure
  const tx = new Transaction();
  
  // In production, you'd use:
  // const program = new Program(IDL, PROGRAM_ID, provider);
  // const tx = await program.methods
  //   .placeBets(roundId, columnIndex, boxBets, totalBetAmount)
  //   .accounts({
  //     playerRound,
  //     player: wallet.publicKey,
  //     playerTokenAccount,
  //     gameState,
  //     houseVault: ...,
  //     tokenProgram: TOKEN_PROGRAM_ID,
  //     systemProgram: SystemProgram.programId,
  //   })
  //   .transaction();

  const signature = await wallet.sendTransaction(tx, connection);
  await connection.confirmTransaction(signature, 'confirmed');

  return signature;
}

/**
 * Get game state account
 */
export async function getGameState(connection: Connection) {
  const gameState = getGameStatePDA();
  
  try {
    const accountInfo = await connection.getAccountInfo(gameState);
    if (!accountInfo) return null;

    // TODO: Deserialize account data using Anchor IDL
    // const program = new Program(IDL, PROGRAM_ID, provider);
    // return await program.account.gameState.fetch(gameState);
    
    return null;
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
) {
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
 * Format wallet address for display
 */
export function formatAddress(address: string, chars = 4) {
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

/**
 * Format token amount
 */
export function formatTokenAmount(amount: number, decimals = 2) {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(amount);
}
