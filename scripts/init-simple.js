const {
  Connection,
  PublicKey,
  Keypair,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  SYSVAR_RENT_PUBKEY,
} = require('@solana/web3.js');
const { TOKEN_PROGRAM_ID } = require('@solana/spl-token');
const fs = require('fs');
const path = require('path');
const BN = require('bn.js');

const PROGRAM_ID = new PublicKey('7VfYActk3ZhYtJuRxGRriiZDMLgGDLonfEVddjfvPFWA');
const MINT = new PublicKey('3aARiwdjdFKcAePSr5c4JyisqrqawzY3mkC8noBXEUd3');

// Initialize instruction discriminator (first 8 bytes of sha256("global:initialize"))
const INITIALIZE_DISCRIMINATOR = Buffer.from([175, 175, 109, 31, 13, 152, 155, 237]);

async function main() {
  console.log('🚀 Initializing Sperm Game...\n');

  // Load authority
  const authorityData = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../server/authority.json'), 'utf-8')
  );
  const authority = Keypair.fromSecretKey(new Uint8Array(authorityData));
  console.log('Authority:', authority.publicKey.toString());

  // Connect
  const connection = new Connection('https://api.devnet.solana.com', 'confirmed');

  // Check balance
  const balance = await connection.getBalance(authority.publicKey);
  console.log(`Balance: ${balance / 1e9} SOL\n`);

  // Derive PDAs
  const [gameStatePDA] = PublicKey.findProgramAddressSync(
    [Buffer.from('game_state')],
    PROGRAM_ID
  );
  console.log('Game State PDA:', gameStatePDA.toString());

  // Create house vault keypair
  const houseVault = Keypair.generate();
  console.log('House Vault:', houseVault.publicKey.toString());
  console.log('Token Mint:', MINT.toString());

  // Build initialize instruction
  const keys = [
    { pubkey: gameStatePDA, isSigner: false, isWritable: true },
    { pubkey: authority.publicKey, isSigner: true, isWritable: true },
    { pubkey: MINT, isSigner: false, isWritable: false },
    { pubkey: houseVault.publicKey, isSigner: true, isWritable: true },
    { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
    { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
  ];

  const initializeIx = new TransactionInstruction({
    keys,
    programId: PROGRAM_ID,
    data: INITIALIZE_DISCRIMINATOR,
  });

  // Send transaction
  console.log('\n📝 Sending initialize transaction...');
  const tx = new Transaction().add(initializeIx);
  tx.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  tx.feePayer = authority.publicKey;
  tx.sign(authority, houseVault);

  try {
    const signature = await connection.sendRawTransaction(tx.serialize());
    console.log('Transaction sent:', signature);

    await connection.confirmTransaction(signature, 'confirmed');
    console.log('✅ Transaction confirmed!');

    // Update .env.local
    const envPath = path.join(__dirname, '../.env.local');
    let envContent = fs.readFileSync(envPath, 'utf-8');
    envContent = envContent.replace(
      /# NEXT_PUBLIC_TOKEN_MINT=.*/,
      `NEXT_PUBLIC_TOKEN_MINT=${MINT.toString()}`
    );
    fs.writeFileSync(envPath, envContent);
    console.log('✅ Updated .env.local');

    console.log('\n🎉 Initialization complete!');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('Program ID:', PROGRAM_ID.toString());
    console.log('Game State:', gameStatePDA.toString());
    console.log('Token Mint:', MINT.toString());
    console.log('House Vault:', houseVault.publicKey.toString());
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('\n✅ Server will now use real VRF!');
  } catch (err) {
    console.error('❌ Transaction failed:', err);
    if (err.logs) {
      console.error('Logs:', err.logs);
    }
    process.exit(1);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
