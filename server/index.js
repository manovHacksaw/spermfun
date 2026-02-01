const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { Connection, PublicKey, Keypair } = require('@solana/web3.js');
const { AnchorProvider, Program, web3 } = require('@coral-xyz/anchor');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

// Game state
const activePlayers = new Map();
const currentRound = {
  id: Date.now(),
  columnIndex: 0,
  bets: [],
};

// Solana connection
const connection = new Connection('https://api.devnet.solana.com', 'confirmed');

// VRF simulation (replace with Magic Block integration)
function generateVRF() {
  // This is a placeholder - integrate with Magic Block VRF
  const randomValue = Math.random();
  const winningBox = Math.floor(randomValue * 5); // 0-4
  const proof = Buffer.alloc(64); // Placeholder proof
  return { winningBox, proof, randomValue };
}

// Process column and determine winner
async function processColumn(columnIndex) {
  console.log(`Processing column ${columnIndex}...`);
  
  // Get VRF result
  const { winningBox, proof } = generateVRF();
  
  console.log(`Column ${columnIndex}: Box ${winningBox} wins!`);
  
  // Emit result to all clients
  io.emit('column-result', {
    columnIndex,
    winningBox,
    proof: proof.toString('hex'),
  });
  
  // Settle bets on-chain for this column
  const columnBets = currentRound.bets.filter(bet => bet.columnIndex === columnIndex);
  
  for (const bet of columnBets) {
    try {
      // TODO: Call Solana program to settle the bet
      // await settleRoundOnChain(bet, winningBox, proof);
      
      const player = activePlayers.get(bet.player);
      if (player) {
        const won = bet.boxIndex === winningBox;
        const payout = won ? bet.amount * bet.multiplier : 0;
        
        io.to(bet.socketId).emit('round-settled', {
          player: bet.player,
          roundId: currentRound.id,
          columnIndex,
          winningBox,
          won,
          payoutAmount: payout,
        });
      }
    } catch (error) {
      console.error('Error settling bet:', error);
    }
  }
  
  // Clean up processed bets
  currentRound.bets = currentRound.bets.filter(bet => bet.columnIndex !== columnIndex);
}

// Column processing interval (every 2.3 seconds matches the scroll speed)
setInterval(() => {
  processColumn(currentRound.columnIndex);
  currentRound.columnIndex++;
}, 2300);

io.on('connection', (socket) => {
  console.log('Player connected:', socket.id);

  socket.on('join', (data) => {
    activePlayers.set(data.address, {
      socketId: socket.id,
      address: data.address,
      balance: data.balance,
      lastSeen: Date.now(),
    });
    
    // Send active players list to all clients
    const playersList = Array.from(activePlayers.values()).map(p => ({
      address: p.address,
      balance: p.balance,
    }));
    io.emit('players-update', playersList);
    
    console.log(`Player joined: ${data.address}`);
  });

  socket.on('place-bet', (data) => {
    const player = activePlayers.get(data.address);
    if (!player) return;
    
    // Add bet to current round
    currentRound.bets.push({
      socketId: socket.id,
      player: data.address,
      boxId: data.boxId,
      boxIndex: parseInt(data.boxId.split('-row')[1]),
      columnIndex: parseInt(data.boxId.split('col')[1].split('-')[0]),
      amount: data.amount,
      multiplier: 1.5, // This should come from the box data
      roundId: data.roundId,
      timestamp: Date.now(),
    });
    
    console.log(`Bet placed: ${data.address} on ${data.boxId} for $${data.amount}`);
  });

  socket.on('player-win', (data) => {
    const player = activePlayers.get(data.address);
    if (player) {
      player.balance += data.amount;
      
      // Broadcast updated player list
      const playersList = Array.from(activePlayers.values()).map(p => ({
        address: p.address,
        balance: p.balance,
      }));
      io.emit('players-update', playersList);
    }
  });

  socket.on('disconnect', () => {
    // Remove player
    for (const [address, player] of activePlayers.entries()) {
      if (player.socketId === socket.id) {
        activePlayers.delete(address);
        console.log(`Player disconnected: ${address}`);
        break;
      }
    }
    
    // Update player list
    const playersList = Array.from(activePlayers.values()).map(p => ({
      address: p.address,
      balance: p.balance,
    }));
    io.emit('players-update', playersList);
  });
});

const PORT = process.env.PORT || 3001;
server.listen(PORT, () => {
  console.log(`🎮 Game server running on port ${PORT}`);
  console.log(`📡 WebSocket ready for connections`);
});
