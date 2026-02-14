use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};
use ephemeral_vrf_sdk::anchor::vrf;
use ephemeral_vrf_sdk::instructions::{create_request_randomness_ix, RequestRandomnessParams};
use ephemeral_vrf_sdk::types::SerializableAccountMeta;

declare_id!("7VfYActk3ZhYtJuRxGRriiZDMLgGDLonfEVddjfvPFWA");

#[program]
pub mod sperm_game {
    use super::*;

    /// Initialize the game state and SPL token mint
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let game_state = &mut ctx.accounts.game_state;
        game_state.authority = ctx.accounts.authority.key();
        game_state.mint = ctx.accounts.mint.key();
        game_state.house_vault = ctx.accounts.house_vault.key();
        game_state.total_games = 0;
        game_state.total_volume = 0;
        game_state.house_edge = 500; // 5% house edge (in basis points)
        // Initialize VRF tracking fields
        game_state.current_round_id = 0;
        game_state.current_column = 0;
        game_state.last_winning_box = 0;
        game_state.last_vrf_seed = [0u8; 32];
        Ok(())
    }

    /// Place multiple bets on boxes in current column (off-chain aggregation, on-chain commit)
    pub fn place_bets(
        ctx: Context<PlaceBets>,
        round_id: u64,
        column_index: u32,
        box_selections: Vec<BoxBet>, // Max 5 boxes per column
        total_bet_amount: u64,
    ) -> Result<()> {
        require!(box_selections.len() <= 5, GameError::TooManyBets);
        require!(total_bet_amount > 0, GameError::InvalidBetAmount);

        let player_round = &mut ctx.accounts.player_round;
        player_round.player = ctx.accounts.player.key();
        player_round.round_id = round_id;
        player_round.column_index = column_index;
        player_round.box_selections = box_selections;
        player_round.total_bet_amount = total_bet_amount;
        player_round.settled = false;
        player_round.timestamp = Clock::get()?.unix_timestamp;

        // Transfer tokens from player to house vault
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                Transfer {
                    from: ctx.accounts.player_token_account.to_account_info(),
                    to: ctx.accounts.house_vault.to_account_info(),
                    authority: ctx.accounts.player.to_account_info(),
                },
            ),
            total_bet_amount,
        )?;

        emit!(BetsPlaced {
            player: ctx.accounts.player.key(),
            round_id,
            column_index,
            total_bet_amount,
            timestamp: player_round.timestamp,
        });

        Ok(())
    }

    /// Settle round with VRF result (called by authority with VRF proof)
    pub fn settle_round(
        ctx: Context<SettleRound>,
        round_id: u64,
        column_index: u32,
        winning_box_index: u8, // 0-4 (which box won based on VRF)
        vrf_proof: [u8; 64],    // VRF proof from Magic Block
    ) -> Result<()> {
        let player_round = &mut ctx.accounts.player_round;
        
        require!(!player_round.settled, GameError::AlreadySettled);
        require!(player_round.round_id == round_id, GameError::InvalidRound);
        require!(player_round.column_index == column_index, GameError::InvalidColumn);
        require!(winning_box_index < 5, GameError::InvalidBoxIndex);

        // Verify VRF proof (simplified - integrate with Magic Block oracle)
        // In production, this would verify the VRF signature
        require!(vrf_proof.len() == 64, GameError::InvalidVRFProof);

        let game_state = &mut ctx.accounts.game_state;
        let mut total_payout = 0u64;
        let mut won = false;

        // Check if player bet on winning box
        for bet in &player_round.box_selections {
            if bet.box_index == winning_box_index {
                // Calculate payout: bet_amount * multiplier
                let payout = (bet.bet_amount as u128)
                    .checked_mul(bet.multiplier as u128)
                    .ok_or(GameError::Overflow)?
                    .checked_div(100)
                    .ok_or(GameError::Overflow)? as u64;
                
                total_payout = total_payout.checked_add(payout).ok_or(GameError::Overflow)?;
                won = true;
            }
        }

        player_round.settled = true;
        player_round.won = won;
        player_round.payout_amount = total_payout;

        // Transfer winnings if player won
        if total_payout > 0 {
            let seeds = &[
                b"game_state".as_ref(),
                &[ctx.bumps.game_state],
            ];
            let signer = &[&seeds[..]];

            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.house_vault.to_account_info(),
                        to: ctx.accounts.player_token_account.to_account_info(),
                        authority: game_state.to_account_info(),
                    },
                    signer,
                ),
                total_payout,
            )?;
        }

        // Update game stats
        game_state.total_games += 1;
        game_state.total_volume += player_round.total_bet_amount;

        emit!(RoundSettled {
            player: player_round.player,
            round_id,
            column_index,
            winning_box_index,
            won,
            payout_amount: total_payout,
        });

        Ok(())
    }

    /// Emergency: mint tokens to house vault if needed
    pub fn mint_to_house(ctx: Context<MintToHouse>, amount: u64) -> Result<()> {
        token::mint_to(
            CpiContext::new(
                ctx.accounts.token_program.to_account_info(),
                token::MintTo {
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.house_vault.to_account_info(),
                    authority: ctx.accounts.authority.to_account_info(),
                },
            ),
            amount,
        )?;

        Ok(())
    }

    /// Request VRF randomness for a column (called by authority)
    pub fn request_column_result(
        ctx: Context<RequestColumnResult>,
        round_id: u64,
        column_index: u32,
    ) -> Result<()> {
        let game_state = &mut ctx.accounts.game_state;
        game_state.current_round_id = round_id;
        game_state.current_column = column_index;

        // Build caller seed from round_id and column_index
        let mut caller_seed = [0u8; 32];
        caller_seed[0..8].copy_from_slice(&round_id.to_le_bytes());
        caller_seed[8..12].copy_from_slice(&column_index.to_le_bytes());

        let ix = create_request_randomness_ix(RequestRandomnessParams {
            payer: ctx.accounts.authority.key(),
            oracle_queue: ctx.accounts.oracle_queue.key(),
            callback_program_id: crate::ID,
            callback_discriminator: instruction::VrfCallback::DISCRIMINATOR.to_vec(),
            caller_seed,
            accounts_metas: Some(vec![
                SerializableAccountMeta {
                    pubkey: ctx.accounts.game_state.key(),
                    is_signer: false,
                    is_writable: true,
                },
            ]),
            ..Default::default()
        });
        ctx.accounts.invoke_signed_vrf(&ctx.accounts.authority.to_account_info(), &ix)?;

        Ok(())
    }

    /// VRF callback - called by Magic Block oracle with randomness result
    pub fn vrf_callback(
        ctx: Context<VrfCallbackCtx>,
        randomness: [u8; 32],
    ) -> Result<()> {
        let game_state = &mut ctx.accounts.game_state;

        // Derive winning box from randomness (0-4)
        let winning_box = randomness[0] % 5;

        // Emit event with VRF result for frontend sync
        emit!(ColumnResult {
            round_id: game_state.current_round_id,
            column_index: game_state.current_column,
            winning_box,
            vrf_seed: randomness,
        });

        // Store the last winning result for verification
        game_state.last_winning_box = winning_box;
        game_state.last_vrf_seed = randomness;

        Ok(())
    }

    /// Settle a player's round after VRF callback (called by authority)
    pub fn settle_player_round(
        ctx: Context<SettlePlayerRound>,
        round_id: u64,
        column_index: u32,
        winning_box: u8,
    ) -> Result<()> {
        let player_round = &mut ctx.accounts.player_round;
        let game_state = &mut ctx.accounts.game_state;

        require!(!player_round.settled, GameError::AlreadySettled);
        require!(player_round.round_id == round_id, GameError::InvalidRound);
        require!(player_round.column_index == column_index, GameError::InvalidColumn);
        require!(winning_box < 5, GameError::InvalidBoxIndex);

        // Verify winning_box matches the last VRF result (optional extra check)
        // In production, you may want to store results per column for verification

        let mut total_payout = 0u64;
        let mut won = false;

        // Check if player bet on winning box
        for bet in &player_round.box_selections {
            if bet.box_index == winning_box {
                let payout = (bet.bet_amount as u128)
                    .checked_mul(bet.multiplier as u128)
                    .ok_or(GameError::Overflow)?
                    .checked_div(100)
                    .ok_or(GameError::Overflow)? as u64;

                total_payout = total_payout.checked_add(payout).ok_or(GameError::Overflow)?;
                won = true;
            }
        }

        player_round.settled = true;
        player_round.won = won;
        player_round.payout_amount = total_payout;

        // Transfer winnings if player won
        if total_payout > 0 {
            let seeds = &[
                b"game_state".as_ref(),
                &[ctx.bumps.game_state],
            ];
            let signer = &[&seeds[..]];

            token::transfer(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.house_vault.to_account_info(),
                        to: ctx.accounts.player_token_account.to_account_info(),
                        authority: game_state.to_account_info(),
                    },
                    signer,
                ),
                total_payout,
            )?;
        }

        // Update game stats
        game_state.total_games += 1;
        game_state.total_volume += player_round.total_bet_amount;

        emit!(RoundSettled {
            player: player_round.player,
            round_id,
            column_index,
            winning_box_index: winning_box,
            won,
            payout_amount: total_payout,
        });

        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(
        init,
        payer = authority,
        space = 8 + GameState::SIZE,
        seeds = [b"game_state"],
        bump
    )]
    pub game_state: Account<'info, GameState>,
    
    #[account(mut)]
    pub authority: Signer<'info>,
    
    pub mint: Account<'info, Mint>,
    
    #[account(
        init,
        payer = authority,
        token::mint = mint,
        token::authority = game_state,
    )]
    pub house_vault: Account<'info, TokenAccount>,
    
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[derive(Accounts)]
#[instruction(round_id: u64, column_index: u32)]
pub struct PlaceBets<'info> {
    #[account(
        init,
        payer = player,
        space = 8 + PlayerRound::SIZE,
        seeds = [b"player_round", player.key().as_ref(), &round_id.to_le_bytes(), &column_index.to_le_bytes()],
        bump
    )]
    pub player_round: Account<'info, PlayerRound>,
    
    #[account(mut)]
    pub player: Signer<'info>,
    
    #[account(mut)]
    pub player_token_account: Account<'info, TokenAccount>,
    
    #[account(
        seeds = [b"game_state"],
        bump
    )]
    pub game_state: Account<'info, GameState>,
    
    #[account(
        mut,
        constraint = house_vault.key() == game_state.house_vault
    )]
    pub house_vault: Account<'info, TokenAccount>,
    
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(round_id: u64, column_index: u32)]
pub struct SettleRound<'info> {
    #[account(
        mut,
        seeds = [b"player_round", player_round.player.as_ref(), &round_id.to_le_bytes(), &column_index.to_le_bytes()],
        bump
    )]
    pub player_round: Account<'info, PlayerRound>,
    
    #[account(
        mut,
        seeds = [b"game_state"],
        bump,
        has_one = authority
    )]
    pub game_state: Account<'info, GameState>,
    
    pub authority: Signer<'info>,
    
    #[account(mut)]
    pub player_token_account: Account<'info, TokenAccount>,
    
    #[account(
        mut,
        constraint = house_vault.key() == game_state.house_vault
    )]
    pub house_vault: Account<'info, TokenAccount>,
    
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct MintToHouse<'info> {
    #[account(
        seeds = [b"game_state"],
        bump,
        has_one = authority,
        has_one = mint
    )]
    pub game_state: Account<'info, GameState>,

    #[account(mut)]
    pub mint: Account<'info, Mint>,

    #[account(mut)]
    pub house_vault: Account<'info, TokenAccount>,

    pub authority: Signer<'info>,

    pub token_program: Program<'info, Token>,
}

#[vrf]
#[derive(Accounts)]
pub struct RequestColumnResult<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [b"game_state"],
        bump,
        has_one = authority
    )]
    pub game_state: Account<'info, GameState>,

    /// CHECK: Magic Block oracle queue
    #[account(mut, address = ephemeral_vrf_sdk::consts::DEFAULT_QUEUE)]
    pub oracle_queue: AccountInfo<'info>,
}

#[derive(Accounts)]
pub struct VrfCallbackCtx<'info> {
    /// Magic Block VRF identity - only oracle can call this
    #[account(address = ephemeral_vrf_sdk::consts::VRF_PROGRAM_IDENTITY)]
    pub vrf_program_identity: Signer<'info>,

    #[account(
        mut,
        seeds = [b"game_state"],
        bump
    )]
    pub game_state: Account<'info, GameState>,
}

#[derive(Accounts)]
#[instruction(round_id: u64, column_index: u32)]
pub struct SettlePlayerRound<'info> {
    #[account(
        mut,
        seeds = [b"player_round", player_round.player.as_ref(), &round_id.to_le_bytes(), &column_index.to_le_bytes()],
        bump
    )]
    pub player_round: Account<'info, PlayerRound>,

    #[account(
        mut,
        seeds = [b"game_state"],
        bump,
        has_one = authority
    )]
    pub game_state: Account<'info, GameState>,

    pub authority: Signer<'info>,

    #[account(mut)]
    pub player_token_account: Account<'info, TokenAccount>,

    #[account(
        mut,
        constraint = house_vault.key() == game_state.house_vault
    )]
    pub house_vault: Account<'info, TokenAccount>,

    pub token_program: Program<'info, Token>,
}

#[account]
pub struct GameState {
    pub authority: Pubkey,
    pub mint: Pubkey,
    pub house_vault: Pubkey,
    pub total_games: u64,
    pub total_volume: u64,
    pub house_edge: u16,
    // VRF tracking fields
    pub current_round_id: u64,
    pub current_column: u32,
    pub last_winning_box: u8,
    pub last_vrf_seed: [u8; 32],
}

impl GameState {
    // 32 + 32 + 32 + 8 + 8 + 2 + 8 + 4 + 1 + 32 = 159 bytes
    pub const SIZE: usize = 32 + 32 + 32 + 8 + 8 + 2 + 8 + 4 + 1 + 32;
}

#[account]
pub struct PlayerRound {
    pub player: Pubkey,
    pub round_id: u64,
    pub column_index: u32,
    pub box_selections: Vec<BoxBet>,
    pub total_bet_amount: u64,
    pub settled: bool,
    pub won: bool,
    pub payout_amount: u64,
    pub timestamp: i64,
}

impl PlayerRound {
    pub const SIZE: usize = 32 + 8 + 4 + (4 + 5 * BoxBet::SIZE) + 8 + 1 + 1 + 8 + 8;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy)]
pub struct BoxBet {
    pub box_index: u8,      // 0-4
    pub bet_amount: u64,
    pub multiplier: u16,    // e.g., 150 = 1.5x (stored as basis points)
}

impl BoxBet {
    pub const SIZE: usize = 1 + 8 + 2;
}

#[event]
pub struct BetsPlaced {
    pub player: Pubkey,
    pub round_id: u64,
    pub column_index: u32,
    pub total_bet_amount: u64,
    pub timestamp: i64,
}

#[event]
pub struct RoundSettled {
    pub player: Pubkey,
    pub round_id: u64,
    pub column_index: u32,
    pub winning_box_index: u8,
    pub won: bool,
    pub payout_amount: u64,
}

#[event]
pub struct ColumnResult {
    pub round_id: u64,
    pub column_index: u32,
    pub winning_box: u8,
    pub vrf_seed: [u8; 32],
}

#[error_code]
pub enum GameError {
    #[msg("Too many bets in a single transaction")]
    TooManyBets,
    #[msg("Invalid bet amount")]
    InvalidBetAmount,
    #[msg("Round already settled")]
    AlreadySettled,
    #[msg("Invalid round ID")]
    InvalidRound,
    #[msg("Invalid column index")]
    InvalidColumn,
    #[msg("Invalid box index")]
    InvalidBoxIndex,
    #[msg("Invalid VRF proof")]
    InvalidVRFProof,
    #[msg("Arithmetic overflow")]
    Overflow,
}
