# Sperm Game - Solana On-Chain Betting Game

A real-time multiplayer betting game built on Solana blockchain with verifiable randomness using Magic Block VRF.

## 🎮 Game Mechanics

- **Real-time Multiplayer**: Multiple players bet simultaneously on scrolling columns
- **Column-based Betting**: Each column has 5 boxes with different multipliers (1.1x - 2.0x)
- **Snake Pointer**: A moving pointer selects which box wins in each column
- **Verifiable Randomness**: Magic Block VRF ensures fair, unpredictable outcomes
- **On-Chain Settlement**: All bets and payouts are settled on Solana blockchain
- **Custom SPL Token**: Game uses a custom SPL token that can be minted as needed

## 🏗️ Architecture

### Hybrid Approach (Optimal for Real-time + Low Cost)

1. **Off-Chain Game State** (WebSocket Server)
   - Real-time game rendering and animations
   - Player connections and bet tracking
   - Column progression and visual updates
   - Low latency, no blockchain fees for visuals

2. **On-Chain Settlement** (Solana Program)
   - Bet commitments (batch multiple bets per transaction)
   - VRF-based winner determination
   - Payout distribution
   - Game statistics and audit trail

### Cost Optimization

- **Batch Betting**: Players can bet on multiple boxes in one transaction (~0.000005 SOL)
- **Lazy Settlement**: Only settle when column completes (~0.000005 SOL per column)
- **Off-chain Visuals**: No blockchain calls for animations or real-time updates
- **Result**: ~$0.001 per round vs fully on-chain ~$0.10+ per action

## 📁 Project Structure

```
spermfun/
├── app/                          # Next.js frontend
│   ├── components/
│   │   └── SpermGame.tsx        # Main game component
│   ├── providers/
│   │   └── SolanaProvider.tsx   # Wallet adapter provider
│   ├── layout.tsx
│   └── page.tsx
├── programs/                     # Solana programs
│   └── sperm-game/
│       ├── src/
│       │   └── lib.rs           # Anchor program
│       └── Cargo.toml
├── server/                       # WebSocket server
│   ├── index.js                 # Game state & real-time sync
│   └── package.json
├── Anchor.toml
└── package.json
```

## 🚀 Quick Start

### Prerequisites

- Node.js 18+
- Rust 1.75+
- Solana CLI
- Anchor Framework 0.30+
- Phantom or Solflare wallet

### 1. Install Dependencies

```bash
# Frontend dependencies
npm install

# Server dependencies
cd server
npm install
cd ..
```

### 2. Setup Solana Wallet

```bash
# Generate a new keypair (if you don't have one)
solana-keygen new

# Set cluster to devnet
solana config set --url devnet

# Airdrop SOL for testing
solana airdrop 2
```

### 3. Build & Deploy Solana Program

```bash
# Build the program
anchor build

# Deploy to devnet
anchor deploy

# Note the Program ID and update it in:
# - programs/sperm-game/src/lib.rs (declare_id!)
# - Anchor.toml
```

### 4. Start Development Servers

```bash
# Terminal 1: Start WebSocket server
cd server
npm run dev

# Terminal 2: Start Next.js frontend
npm run dev
```

Visit `http://localhost:3000` and connect your wallet!

## 🔮 Magic Block VRF Integration

See full integration guide in the complete README above.

## 📊 Game Flow

```
1. Player connects wallet → WebSocket connection established
2. Player sees scrolling columns with multipliers
3. Player clicks boxes to place bets (multiple per column)
4. Frontend batches bets → Sends to Solana program
5. Solana program locks tokens in house vault
6. Column passes snake pointer → Server requests VRF
7. Magic Block VRF returns random number + proof
8. Server calls settle_round with VRF proof
9. Solana program verifies proof, determines winner
10. Winners receive: bet_amount × multiplier
11. Frontend updates balance in real-time
```

## 💰 Token Economics

- **Token**: Custom SPL token (e.g., SPERM)
- **House Edge**: 5% (configurable)
- **Min Bet**: 10,000 tokens
- **Max Bet**: 1,000,000 tokens
- **Multipliers**: 1.1x - 2.0x (randomly generated per box)

## 🚢 Production Deployment

1. Deploy Solana program to mainnet
2. Deploy WebSocket server to cloud provider
3. Deploy Next.js frontend to Vercel
4. Update all environment variables

---

**Built with ❤️ on Solana**


## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
