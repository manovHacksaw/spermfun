const anchor = require('@coral-xyz/anchor');
const { PublicKey, Keypair, SystemProgram } = require('@solana/web3.js');
const { TOKEN_PROGRAM_ID, createMint, getOrCreateAssociatedTokenAccount, mintTo } = require('@solana/spl-token');
const fs = require('fs');
const path = require('path');

// Load program IDL
const idl = JSON.parse(fs.readFileSync(path.join(__dirname, '../target/idl/sperm_game.json'), 'utf-8'));
const programId = new PublicKey('7VfYActk3ZhYtJuRxGRriiZDMLgGDLonfEVddjfvPFWA');

// Load authority keypair
const authorityKeypairData = JSON.parse(fs.readFileSync(path.join(__dirname, '../server/authority.json'), 'utf-8'));
const authority = Keypair.fromSecretKey(new Uint8Array(authorityKeypairData));

async function main() {
  console.log('🚀 Initializing Sperm Game on Solana Devnet...\n');
  console.log('Authority:', authority.publicKey.toString());

  // Setup Anchor provider
  const connection = new anchor.web3.Connection('https://api.devnet.solana.com', 'confirmed');
  const wallet = new anchor.Wallet(authority);
  const provider = new anchor.AnchorProvider(connection, wallet, {
    commitment: 'confirmed',
  });
  anchor.setProvider(provider);

  // Create program instance
  const program = new anchor.Program(idl, programId, provider);

  // Check balance
  const balance = await connection.getBalance(authority.publicKey);
  console.log(`Balance: ${balance / 1e9} SOL\n`);

  if (balance < 0.5 * 1e9) {
    console.error('❌ Insufficient balance. Need at least 0.5 SOL for initialization.');
    process.exit(1);
  }

  // Step 1: Create SPL Token Mint
  console.log('📝 Step 1: Creating SPL token mint...');
  const mint = await createMint(
    connection,
    authority,
    authority.publicKey, // mint authority
    null, // freeze authority (null = none)
    9 // 9 decimals (like SOL)
  );
  console.log('✅ Token mint created:', mint.toString());

  // Save mint address to .env files
  const envPath = path.join(__dirname, '../.env.local');
  let envContent = fs.readFileSync(envPath, 'utf-8');
  envContent = envContent.replace(
    /# NEXT_PUBLIC_TOKEN_MINT=.*/,
    `NEXT_PUBLIC_TOKEN_MINT=${mint.toString()}`
  );
  fs.writeFileSync(envPath, envContent);
  console.log('✅ Updated .env.local with token mint\n');

  // Step 2: Get game state PDA
  const [gameStatePDA, gameStateBump] = PublicKey.findProgramAddressSync(
    [Buffer.from('game_state')],
    programId
  );
  console.log('📝 Step 2: Game State PDA:', gameStatePDA.toString());

  // Step 3: Create house vault keypair (must be a signer for init)
  const houseVaultKeypair = Keypair.generate();
  console.log('📝 Step 3: House Vault:', houseVaultKeypair.publicKey.toString());

  // Step 4: Initialize the program
  console.log('\n📝 Step 4: Initializing program...');
  try {
    const tx = await program.methods
      .initialize()
      .accounts({
        gameState: gameStatePDA,
        authority: authority.publicKey,
        mint: mint,
        houseVault: houseVaultKeypair.publicKey,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
        rent: anchor.web3.SYSVAR_RENT_PUBKEY,
      })
      .signers([authority, houseVaultKeypair])
      .rpc();

    console.log('✅ Program initialized!');
    console.log('Transaction:', tx);
  } catch (err) {
    console.error('❌ Initialization failed:', err);
    process.exit(1);
  }

  // Step 5: Mint some test tokens to authority
  console.log('\n📝 Step 5: Minting test tokens to authority...');
  const authorityTokenAccount = await getOrCreateAssociatedTokenAccount(
    connection,
    authority,
    mint,
    authority.publicKey
  );

  await mintTo(
    connection,
    authority,
    mint,
    authorityTokenAccount.address,
    authority,
    1_000_000_000_000 // 1000 tokens (with 9 decimals)
  );
  console.log('✅ Minted 1000 test tokens to authority');
  console.log('Token account:', authorityTokenAccount.address.toString());

  // Summary
  console.log('\n🎉 Initialization complete!');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('Program ID:', programId.toString());
  console.log('Game State:', gameStatePDA.toString());
  console.log('Token Mint:', mint.toString());
  console.log('House Vault:', houseVaultKeypair.publicKey.toString());
  console.log('Authority:', authority.publicKey.toString());
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('\n✅ Server will now use real VRF from Magic Block!');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
