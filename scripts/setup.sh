#!/bin/bash

echo "🎮 Sperm Game - Solana Setup Script"
echo "===================================="

# Colors
GREEN='\033[0;32m'
BLUE='\033[0;34m'
RED='\033[0;31m'
NC='\033[0m' # No Color

# Check prerequisites
echo -e "\n${BLUE}Checking prerequisites...${NC}"

if ! command -v node &> /dev/null; then
    echo -e "${RED}❌ Node.js not found. Please install Node.js 18+${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Node.js found: $(node --version)${NC}"

if ! command -v solana &> /dev/null; then
    echo -e "${RED}❌ Solana CLI not found. Install from: https://docs.solana.com/cli/install-solana-cli-tools${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Solana CLI found: $(solana --version)${NC}"

if ! command -v anchor &> /dev/null; then
    echo -e "${RED}❌ Anchor not found. Install from: https://www.anchor-lang.com/docs/installation${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Anchor found: $(anchor --version)${NC}"

if ! command -v cargo &> /dev/null; then
    echo -e "${RED}❌ Rust/Cargo not found. Install from: https://rustup.rs/${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Rust found: $(rustc --version)${NC}"

# Setup Solana
echo -e "\n${BLUE}Setting up Solana...${NC}"
solana config set --url devnet
echo -e "${GREEN}✓ Solana cluster set to devnet${NC}"

# Check balance
BALANCE=$(solana balance | awk '{print $1}')
echo -e "Current balance: ${BALANCE} SOL"

if (( $(echo "$BALANCE < 2" | bc -l) )); then
    echo -e "${BLUE}Requesting airdrop...${NC}"
    solana airdrop 2
    echo -e "${GREEN}✓ Airdrop successful${NC}"
fi

# Install dependencies
echo -e "\n${BLUE}Installing dependencies...${NC}"
npm install
cd server && npm install && cd ..
echo -e "${GREEN}✓ Dependencies installed${NC}"

# Build Anchor program
echo -e "\n${BLUE}Building Solana program...${NC}"
anchor build
echo -e "${GREEN}✓ Program built${NC}"

# Get program ID
PROGRAM_ID=$(solana address -k target/deploy/sperm_game-keypair.json 2>/dev/null)
if [ -n "$PROGRAM_ID" ]; then
    echo -e "${GREEN}Program ID: ${PROGRAM_ID}${NC}"
    
    # Update program ID in files
    echo -e "\n${BLUE}Updating program ID in files...${NC}"
    
    # Update lib.rs
    sed -i "s/Game11111111111111111111111111111111111111/${PROGRAM_ID}/g" programs/sperm-game/src/lib.rs
    
    # Update Anchor.toml
    sed -i "s/Game11111111111111111111111111111111111111/${PROGRAM_ID}/g" Anchor.toml
    
    # Update solana.ts
    sed -i "s/Game11111111111111111111111111111111111111/${PROGRAM_ID}/g" app/lib/solana.ts
    
    # Update .env.local
    sed -i "s/NEXT_PUBLIC_PROGRAM_ID=.*/NEXT_PUBLIC_PROGRAM_ID=${PROGRAM_ID}/g" .env.local
    
    echo -e "${GREEN}✓ Program ID updated in all files${NC}"
else
    echo -e "${RED}⚠️  Could not get program ID. You may need to update it manually.${NC}"
fi

# Create token mint (optional)
echo -e "\n${BLUE}Creating SPL Token...${NC}"
read -p "Do you want to create a new SPL token? (y/n): " CREATE_TOKEN

if [ "$CREATE_TOKEN" = "y" ]; then
    MINT_ADDRESS=$(spl-token create-token --decimals 6 | grep "Creating token" | awk '{print $3}')
    echo -e "${GREEN}✓ Token created: ${MINT_ADDRESS}${NC}"
    
    # Create token account
    spl-token create-account $MINT_ADDRESS
    echo -e "${GREEN}✓ Token account created${NC}"
    
    # Mint initial supply
    spl-token mint $MINT_ADDRESS 1000000000
    echo -e "${GREEN}✓ Minted 1,000,000,000 tokens${NC}"
    
    # Update .env.local
    sed -i "s/NEXT_PUBLIC_TOKEN_MINT=.*/NEXT_PUBLIC_TOKEN_MINT=${MINT_ADDRESS}/g" .env.local
    echo -e "${GREEN}✓ Token mint updated in .env.local${NC}"
fi

# Setup complete
echo -e "\n${GREEN}================================${NC}"
echo -e "${GREEN}✓ Setup complete!${NC}"
echo -e "${GREEN}================================${NC}"

echo -e "\n${BLUE}Next steps:${NC}"
echo -e "1. Update Magic Block VRF configuration in .env.local"
echo -e "2. Deploy the program: ${GREEN}anchor deploy${NC}"
echo -e "3. Initialize game state (create init script)"
echo -e "4. Start the WebSocket server: ${GREEN}npm run server${NC}"
echo -e "5. Start the frontend: ${GREEN}npm run dev${NC}"
echo -e "\n${BLUE}Visit http://localhost:3000 to play!${NC}"
