# 🎮 Sperm Game - Solana Betting Game

## What You Have

✅ **Next.js Frontend** - Real-time game with wallet integration  
✅ **Solana Program** - On-chain betting & settlement logic  
✅ **WebSocket Server** - Multiplayer real-time sync  
✅ **Hybrid Architecture** - Off-chain visuals + on-chain money

## Quick Commands

```bash
# Build & Deploy Solana Program
anchor build
anchor deploy

# Start Game
npm run server  # Terminal 1
npm run dev     # Terminal 2

# Visit: http://localhost:3000
```

## How It Works

1. Players connect wallet & join game
2. Columns scroll with 5 boxes (1.1x-2.0x multipliers)
3. Click boxes to bet → Transaction sent to Solana
4. Snake pointer moves randomly
5. Hit your box = win (bet × multiplier)
6. Miss = lose bet

## Key Features

- **Real-time**: WebSocket for instant updates
- **Cheap**: Batch bets, only ~$0.001 per round
- **Fair**: VRF verifiable randomness
- **Multiplayer**: Play with others simultaneously
- **Custom Token**: SPL token you can mint

Built with Solana + Anchor + Next.js + Socket.io
