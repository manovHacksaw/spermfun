const { PublicKey } = require('@solana/web3.js');
const { BN } = require('@coral-xyz/anchor');
const { getAssociatedTokenAddress } = require('@solana/spl-token');

const PROGRAM_ID = new PublicKey('7VfYActk3ZhYtJuRxGRriiZDMLgGDLonfEVddjfvPFWA');

/**
 * Settlement service for settling player rounds on-chain
 */
class SettlementService {
  constructor(connection, authority, program, mintAddress) {
    this.connection = connection;
    this.authority = authority;
    this.program = program;
    this.mintAddress = mintAddress;
  }

  /**
   * Get player round PDA
   */
  getPlayerRoundPDA(player, roundId, columnIndex) {
    const playerPubkey = typeof player === 'string' ? new PublicKey(player) : player;

    const roundIdBuffer = Buffer.alloc(8);
    roundIdBuffer.writeBigUInt64LE(BigInt(roundId));

    const columnIndexBuffer = Buffer.alloc(4);
    columnIndexBuffer.writeUInt32LE(columnIndex);

    const [pda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from('player_round'),
        playerPubkey.toBuffer(),
        roundIdBuffer,
        columnIndexBuffer,
      ],
      PROGRAM_ID
    );
    return pda;
  }

  /**
   * Get game state PDA
   */
  getGameStatePDA() {
    const [pda] = PublicKey.findProgramAddressSync(
      [Buffer.from('game_state')],
      PROGRAM_ID
    );
    return pda;
  }

  /**
   * Settle a player's round after VRF callback
   * @param {string} playerAddress - Player's wallet address
   * @param {number} roundId - Round ID
   * @param {number} columnIndex - Column index
   * @param {number} winningBox - Winning box index (0-4)
   * @returns {Promise<string>} Transaction signature
   */
  async settlePlayerRound(playerAddress, roundId, columnIndex, winningBox) {
    const playerPubkey = new PublicKey(playerAddress);
    const playerRound = this.getPlayerRoundPDA(playerAddress, roundId, columnIndex);
    const gameState = this.getGameStatePDA();

    // Fetch game state to get house vault
    const gameStateAccount = await this.program.account.gameState.fetch(gameState);

    // Get player's token account
    const playerTokenAccount = await getAssociatedTokenAddress(
      this.mintAddress,
      playerPubkey
    );

    try {
      const tx = await this.program.methods
        .settlePlayerRound(new BN(roundId), columnIndex, winningBox)
        .accounts({
          playerRound,
          gameState,
          authority: this.authority.publicKey,
          playerTokenAccount,
          houseVault: gameStateAccount.houseVault,
          tokenProgram: new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
        })
        .signers([this.authority])
        .rpc();

      console.log(`Settled round for ${playerAddress}: tx=${tx}`);
      return tx;
    } catch (error) {
      console.error(`Settlement failed for ${playerAddress}:`, error);
      throw error;
    }
  }

  /**
   * Settle multiple player rounds in batch
   * @param {Array<{player: string, roundId: number, columnIndex: number}>} bets - Bets to settle
   * @param {number} winningBox - Winning box index (0-4)
   * @returns {Promise<Array<{player: string, txSignature: string, error?: string}>>}
   */
  async settleMultipleRounds(bets, winningBox) {
    const results = [];

    for (const bet of bets) {
      try {
        const txSignature = await this.settlePlayerRound(
          bet.player,
          bet.roundId,
          bet.columnIndex,
          winningBox
        );
        results.push({
          player: bet.player,
          txSignature,
          won: bet.boxIndex === winningBox,
        });
      } catch (error) {
        results.push({
          player: bet.player,
          error: error.message,
        });
      }
    }

    return results;
  }

  /**
   * Check if a player round exists and is unsettled
   * @param {string} playerAddress - Player's wallet address
   * @param {number} roundId - Round ID
   * @param {number} columnIndex - Column index
   * @returns {Promise<boolean>}
   */
  async isRoundUnsettled(playerAddress, roundId, columnIndex) {
    const playerRound = this.getPlayerRoundPDA(playerAddress, roundId, columnIndex);

    try {
      const account = await this.program.account.playerRound.fetch(playerRound);
      return !account.settled;
    } catch (error) {
      // Account doesn't exist
      return false;
    }
  }

  /**
   * Get player round data
   * @param {string} playerAddress - Player's wallet address
   * @param {number} roundId - Round ID
   * @param {number} columnIndex - Column index
   */
  async getPlayerRound(playerAddress, roundId, columnIndex) {
    const playerRound = this.getPlayerRoundPDA(playerAddress, roundId, columnIndex);

    try {
      const account = await this.program.account.playerRound.fetch(playerRound);
      return {
        player: account.player.toString(),
        roundId: account.roundId.toNumber(),
        columnIndex: account.columnIndex,
        boxSelections: account.boxSelections.map((bet) => ({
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
      return null;
    }
  }
}

module.exports = SettlementService;
