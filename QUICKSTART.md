# 🚀 Quick Start Guide - Sperm Game

Get your Solana betting game running in minutes!

## Prerequisites

Make sure you have these installed:
- **Node.js 18+** - [Download](https://nodejs.org/)
- **Rust 1.75+** - [Install](https://rustup.rs/)
- **Solana CLI** - [Install Guide](https://docs.solana.com/cli/install-solana-cli-tools)
- **Anchor 0.30+** - [Install Guide](https://www.anchor-lang.com/docs/installation)
- **Phantom Wallet** - [Install Extension](https://phantom.app/)

## 🎯 Step-by-Step Setup

### 1. Clone & Install

```bash
cd /home/eshan/workdump/spermfun

# Install all dependencies
npm run setup
```

### 2. Run Setup Script

```bash
./scripts/setup.sh
```

This will:
- ✓ Check prerequisites
- ✓ Configure Solana to devnet
- ✓ Request SOL airdrop if needed
- ✓ Build the Solana program
- ✓ Create SPL token (optional)
- ✓ Update all configuration files

### 3. Deploy Solana Program

```bash
anchor deploy
```

Copy the Program ID from the output and verify it's updated in:
- `programs/sperm-game/src/lib.rs`
- `Anchor.toml`
- `app/lib/solana.ts`
- `.env.local`

### 4. Start Servers

Open **two terminals**:

**Terminal 1 - WebSocket Server:**
```bash
npm run server
```

You should see:
```
🎮 Game server running on port 3001
📡 WebSocket ready for connections
```

**Terminal 2 - Next.js Frontend:**
```bash
npm run dev
```

You should see:
```
  ▲ Next.js 16.1.6
  - Local:        http://localhost:3000
```

### 5. Connect & Play!

1. Open http://localhost:3000 in your browser
2. Click "Connect Wallet" (top right)
3. Connect your Phantom wallet
4. Start betting on boxes!

## 🎮 How to Play

1. **Connect Wallet** - Click the wallet button and connect Phantom
2. **See the Snake** - A purple snake/pointer moves through columns
3. **Select Boxes** - Click boxes in upcoming columns to place bets
4. **Adjust Bet Amount** - Use +/- buttons to change bet per box
5. **Watch Results** - When snake hits your box, you win! (bet × multiplier)
6. **Track Stats** - See your hits, misses, and profit at the bottom

## 💡 Game Mechanics

- **Columns**: Continuously scroll from right to left
- **Boxes per Column**: 5 boxes, each with random multiplier (1.1x - 2.0x)
- **Snake Position**: Fixed at 1/3 from left, moves up/down randomly
- **Betting**: Click any box to bet (costs deducted immediately)
- **Winning**: If snake hits your box, you win bet × multiplier
- **Missing**: If snake misses your box, you lose the bet

## 🔧 Configuration

Edit `.env.local` to customize:

```env
# Network
NEXT_PUBLIC_SOLANA_NETWORK=devnet
NEXT_PUBLIC_SOLANA_RPC_URL=https://api.devnet.solana.com

# Your deployed program
NEXT_PUBLIC_PROGRAM_ID=YourProgramIDHere

# Your SPL token
NEXT_PUBLIC_TOKEN_MINT=YourTokenMintHere

# Game settings
NEXT_PUBLIC_MIN_BET=10000
NEXT_PUBLIC_MAX_BET=1000000
```

## 🐛 Troubleshooting

### "Connection refused" error
- Make sure WebSocket server is running: `npm run server`
- Check server logs for errors

### Wallet not connecting
- Ensure Phantom extension is installed
- Try refreshing the page
- Check browser console for errors

### Program errors
- Verify program is deployed: `solana program show <PROGRAM_ID>`
- Check you have SOL: `solana balance`
- Ensure .env.local has correct PROGRAM_ID

### Build errors
- Clear build cache: `anchor clean`
- Rebuild: `anchor build`
- Check Rust version: `rustc --version` (should be 1.75+)

### Token errors
- Create token if not exists: `spl-token create-token`
- Create account: `spl-token create-account <MINT>`
- Mint tokens: `spl-token mint <MINT> 1000000`

## 📊 Test on Devnet

Before mainnet:

1. **Get Devnet SOL**:
```bash
solana airdrop 2
```

2. **Create Test Token**:
```bash
spl-token create-token --decimals 6
spl-token create-account <MINT>
spl-token mint <MINT> 1000000000
```

3. **Deploy Program**:
```bash
anchor deploy
```

4. **Test Everything**:
- Connect wallet
- Place bets
- Check on-chain transactions
- Verify payouts

## 🚀 Deploy to Production

When ready for mainnet:

1. **Switch to Mainnet**:
```bash
solana config set --url mainnet-beta
```

2. **Update Configuration**:
```env
NEXT_PUBLIC_SOLANA_NETWORK=mainnet-beta
NEXT_PUBLIC_SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
```

3. **Deploy Program**:
```bash
anchor deploy --provider.cluster mainnet
```

4. **Deploy Frontend**:
```bash
npm run build
# Deploy to Vercel: vercel deploy
```

5. **Deploy Server**:
```bash
cd server
# Deploy to Railway/Heroku/AWS
```

## 🎯 Magic Block VRF Setup

For production verifiable randomness:

1. **Sign up**: https://magicblock.gg
2. **Get VRF Program ID**
3. **Update .env.local**:
```env
NEXT_PUBLIC_VRF_PROGRAM_ID=<VRF_PROGRAM_ID>
```
4. **Integrate in server/index.js** (see comments in code)

## 📚 Additional Resources

- **Solana Docs**: https://docs.solana.com
- **Anchor Docs**: https://www.anchor-lang.com
- **Magic Block**: https://docs.magicblock.gg
- **Phantom Wallet**: https://phantom.app/learn

## 🆘 Need Help?

- Check logs: `tail -f server/logs/*.log`
- Solana Explorer: https://explorer.solana.com/?cluster=devnet
- Anchor errors: https://www.anchor-lang.com/docs/errors

---

**Good luck and happy gaming! 🎮✨**
