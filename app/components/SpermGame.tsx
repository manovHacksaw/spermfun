'use client';

import { FC, useState, useEffect, useRef, useCallback } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { useConnection } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { PublicKey } from '@solana/web3.js';
import { io, Socket } from 'socket.io-client';
import {
  placeBets,
  getPlayerBalance,
  getGameState,
  subscribeToColumnResults,
  unsubscribeFromEvents,
  PROGRAM_ID,
} from '../lib/solana';
import { mulberry32, hexToBytes, vrfToSeed, computeYAtStep, computeColumnEndY } from '../lib/prng';

interface BoxData {
  id: string;
  multiplier: number;
  row: number;
  colIndex: number;
}

interface ColumnData {
  index: number;
  boxes: BoxData[];
}

interface GameStats {
  hits: number;
  misses: number;
  profit: number;
}

interface FlashMessage {
  type: 'win' | 'lose';
  message: string;
}

interface PlayerState {
  address: string;
  balance: number;
  currentBet: number;
}

interface ColumnResult {
  columnIndex: number;
  winningBox: number;
  vrfSeed: string;
  boxes?: BoxData[]; // Server-provided box data with multipliers
  roundId: number;
  onChain?: boolean;
}

const SNAKE_X_PERCENT = 33.33;

// Token mint address - update with your SPL token mint
const TOKEN_MINT = process.env.NEXT_PUBLIC_TOKEN_MINT
  ? new PublicKey(process.env.NEXT_PUBLIC_TOKEN_MINT)
  : null;

export const SpermGame: FC = () => {
  const wallet = useWallet();
  const { publicKey, signTransaction, connected } = wallet;
  const { connection } = useConnection();

  const [balance, setBalance] = useState(10000000);
  const [currentBid, setCurrentBid] = useState(100000);
  const [selectedBoxes, setSelectedBoxes] = useState<Set<string>>(new Set());
  const [stats, setStats] = useState<GameStats>({ hits: 0, misses: 0, profit: 0 });
  const [flashMessage, setFlashMessage] = useState<FlashMessage | null>(null);
  const [gridColumns, setGridColumns] = useState<ColumnData[]>([]);
  const [roundId, setRoundId] = useState<number>(Date.now());
  const [activePlayers, setActivePlayers] = useState<PlayerState[]>([]);
  const [mintAddress, setMintAddress] = useState<PublicKey | null>(TOKEN_MINT);
  const [isPlacingBet, setIsPlacingBet] = useState(false);

  // VRF seeds for deterministic snake movement per column
  const [columnVrfSeeds, setColumnVrfSeeds] = useState<Map<number, Uint8Array>>(new Map());

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const linePathRef = useRef<Array<{ x: number; y: number; timestamp: number }>>([]);
  const currentYRef = useRef(50);
  const scrollPositionRef = useRef(0);
  const animationRef = useRef<number | null>(null);
  const processedBoxesRef = useRef<Set<string>>(new Set());
  const socketRef = useRef<Socket | null>(null);
  const eventListenerIdRef = useRef<number | null>(null);
  const currentColumnRef = useRef(0);

  // Clock synchronization refs
  const clockOffsetRef = useRef<number>(0); // Client time - Server time offset
  const gameStartTimeRef = useRef<number>(0); // Server's game epoch
  const lastSyncTimeRef = useRef<number>(0); // Last successful sync
  const globalStepCounterRef = useRef<number>(0); // Global step counter
  const lastLoggedStepRef = useRef<number>(-1); // Last logged step for debug output
  const columnStartYCache = useRef<Map<number, number>>(new Map()); // Cache startY per column

  // Fetch real token balance on wallet connect
  useEffect(() => {
    async function fetchBalance() {
      if (publicKey && mintAddress) {
        try {
          const onChainBalance = await getPlayerBalance(connection, publicKey, mintAddress);
          // Convert to smallest unit based on token decimals (assuming 9)
          setBalance(Math.floor(onChainBalance * 1e9));
        } catch (error) {
          console.error('Failed to fetch balance:', error);
        }
      }
    }
    fetchBalance();
  }, [publicKey, mintAddress, connection]);

  // Fetch game state on mount
  useEffect(() => {
    async function fetchGameState() {
      try {
        const state = await getGameState(connection);
        if (state) {
          setMintAddress(state.mint);
          setRoundId(state.currentRoundId || Date.now());
        }
      } catch (error) {
        console.error('Failed to fetch game state:', error);
      }
    }
    fetchGameState();
  }, [connection]);

  // Subscribe to on-chain ColumnResult events
  useEffect(() => {
    const listenerId = subscribeToColumnResults(connection, (event) => {
      console.log('On-chain ColumnResult:', event);
      setColumnVrfSeeds((prev) => new Map(prev).set(event.columnIndex, event.vrfSeed));
      processColumnResult(event.columnIndex, event.winningBox);
    });

    eventListenerIdRef.current = listenerId;

    return () => {
      if (eventListenerIdRef.current !== null) {
        unsubscribeFromEvents(connection, eventListenerIdRef.current);
      }
    };
  }, [connection]);

  // WebSocket connection for real-time multiplayer
  useEffect(() => {
    socketRef.current = io('http://localhost:3001', {
      transports: ['websocket'],
    });

    socketRef.current.on('connect', async () => {
      console.log('Connected to game server');

      // Perform NTP-style clock synchronization (5 samples)
      const syncResults: number[] = [];
      for (let i = 0; i < 5; i++) {
        const t0 = Date.now();

        await new Promise<void>((resolve) => {
          socketRef.current?.emit('clock-sync-request', t0);
          socketRef.current?.once('clock-sync-response', (data: {
            clientTimestamp: number;
            serverTime: number;
            serverReceiveTime: number;
          }) => {
            const t3 = Date.now();
            const rtt = t3 - t0; // Round-trip time
            const serverTime = data.serverTime + rtt / 2; // Estimate server time at midpoint
            const offset = serverTime - t3; // Offset to add to client time to get server time
            syncResults.push(offset);
            resolve();
          });
        });

        await new Promise(r => setTimeout(r, 100)); // 100ms between samples
      }

      // Use median offset to filter outliers
      syncResults.sort((a, b) => a - b);
      clockOffsetRef.current = syncResults[Math.floor(syncResults.length / 2)];
      lastSyncTimeRef.current = Date.now();

      console.log(`Clock synced: offset=${clockOffsetRef.current}ms`);

      // Now join the game with synchronized time
      if (publicKey) {
        socketRef.current?.emit('join', {
          address: publicKey.toString(),
          balance,
        });
      } else {
        // Join as guest to receive game state
        console.log('Joining as guest (wallet not connected)');
        socketRef.current?.emit('join', {
          address: 'guest-' + Date.now(),
          balance: 0,
        });
      }
    });

    socketRef.current.on('players-update', (players: PlayerState[]) => {
      setActivePlayers(players);
    });

    socketRef.current.on('round-info', (data: {
      roundId: number;
      columnIndex: number;
      serverTime: number;
      gameStartTime: number;
      vrfSeeds: Record<number, string>;
      boxData?: Record<number, BoxData[]>;
    }) => {
      setRoundId(data.roundId);
      gameStartTimeRef.current = data.gameStartTime;

      // Load VRF seed buffer
      const seedMap = new Map<number, Uint8Array>();
      for (const [colIndex, seedHex] of Object.entries(data.vrfSeeds)) {
        seedMap.set(parseInt(colIndex), hexToBytes(seedHex));
      }
      setColumnVrfSeeds(seedMap);

      // Load box data from server
      if (data.boxData) {
        const newColumns: ColumnData[] = [];
        for (const [colIndex, boxes] of Object.entries(data.boxData)) {
          newColumns.push({ index: parseInt(colIndex), boxes });
        }
        newColumns.sort((a, b) => a.index - b.index);
        if (newColumns.length > 0) {
          setGridColumns(newColumns);
        }
      }
    });

    socketRef.current.on('round-settled', (data: {
      player: string;
      roundId: number;
      columnIndex: number;
      winningBox: number;
      won: boolean;
      payoutAmount: number;
      txSignature?: string;
    }) => {
      if (data.player === publicKey?.toString()) {
        handleRoundSettlement(data);
      }
    });

    socketRef.current.on('column-result', (data: ColumnResult) => {
      // Store VRF seed for deterministic snake
      if (data.vrfSeed) {
        const seedBytes = hexToBytes(data.vrfSeed);
        setColumnVrfSeeds((prev) => new Map(prev).set(data.columnIndex, seedBytes));
      }

      // If server provides box data, add column with server boxes
      if (data.boxes && data.boxes.length > 0) {
        setGridColumns((prev) => {
          // Check if column already exists
          if (prev.some(col => col.index === data.columnIndex)) {
            return prev;
          }
          // Add new column with server-provided boxes
          return [...prev, { index: data.columnIndex, boxes: data.boxes }];
        });
      }

      processColumnResult(data.columnIndex, data.winningBox);
    });

    // Heartbeat handler for drift correction
    socketRef.current.on('game-heartbeat', (data: {
      serverTime: number;
      gameTime: number;
      currentColumn: number;
      roundId: number;
    }) => {
      const now = Date.now();
      const estimatedServerTime = now + clockOffsetRef.current;
      const drift = data.serverTime - estimatedServerTime;

      // If drift exceeds threshold, apply smooth correction
      if (Math.abs(drift) > 50) { // 50ms threshold
        console.log(`Clock drift detected: ${drift}ms, correcting...`);
        clockOffsetRef.current += drift * 0.5; // Smooth correction (50% adjustment)
      }

      // Verify column sync
      if (Math.abs(data.currentColumn - currentColumnRef.current) > 1) {
        console.warn(`Column desync: server=${data.currentColumn}, client=${currentColumnRef.current}`);
        currentColumnRef.current = data.currentColumn; // Snap to server
      }

      lastSyncTimeRef.current = now;
    });

    return () => {
      socketRef.current?.disconnect();
    };
  }, [publicKey, balance]);

  // Columns are loaded from server via 'round-info' and 'column-result' events

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width;
    canvas.height = rect.height;

    const maxTrailPoints = 150;
    const snakeX = canvas.width * (SNAKE_X_PERCENT / 100);

    let lastColumnForCleanup = -1;

    const animate = () => {
      const now = Date.now();

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Calculate server time using clock offset
      const serverTime = now + clockOffsetRef.current;
      const gameTime = serverTime - gameStartTimeRef.current;

      // Constants for deterministic position
      const STEPS_PER_SECOND = 60;
      const COLUMN_DURATION_STEPS = Math.floor(STEPS_PER_SECOND * 2.3); // 138 steps per column
      const MOVEMENT_SCALE = 3.0;

      const globalStep = Math.floor((gameTime / 1000) * STEPS_PER_SECOND);
      globalStepCounterRef.current = globalStep;

      // Derive current column and step-within-column purely from globalStep
      const currentColumn = Math.floor(globalStep / COLUMN_DURATION_STEPS);
      const stepInColumn = globalStep % COLUMN_DURATION_STEPS;

      // Update scroll position to match (visual sync)
      currentColumnRef.current = currentColumn;
      scrollPositionRef.current = -(stepInColumn / COLUMN_DURATION_STEPS) * 80;

      if (scrollContainerRef.current) {
        scrollContainerRef.current.style.transform = `translateX(${scrollPositionRef.current}px)`;
      }

      // Trim old columns when we advance
      if (currentColumn !== lastColumnForCleanup) {
        lastColumnForCleanup = currentColumn;
        setGridColumns((prev) => {
          if (prev.length > 25) {
            return prev.filter(col => col.index >= currentColumn - 5);
          }
          return prev;
        });
      }

      // Compute startY for current column (cached to avoid replaying entire history)
      const vrfSeed = columnVrfSeeds.get(currentColumn);

      if (vrfSeed) {
        let startY = columnStartYCache.current.get(currentColumn);
        if (startY === undefined) {
          // Compute by chaining from previous column's cached endY
          const prevStartY = columnStartYCache.current.get(currentColumn - 1);
          const prevSeed = columnVrfSeeds.get(currentColumn - 1);
          if (prevStartY !== undefined && prevSeed) {
            startY = computeColumnEndY(prevSeed, prevStartY, COLUMN_DURATION_STEPS, MOVEMENT_SCALE);
          } else {
            startY = 50;
          }
          columnStartYCache.current.set(currentColumn, startY);
        }

        // Pure deterministic Y at this exact step
        currentYRef.current = computeYAtStep(vrfSeed, stepInColumn, startY, MOVEMENT_SCALE);
      }
      // If no seed, hold last known Y position

      // Sync log (every 1 second) - must match across all clients
      if (globalStep % 60 === 0 && globalStep !== lastLoggedStepRef.current) {
        const ts = new Date().toLocaleTimeString('en-US', { hour12: false });
        const row = Math.floor(currentYRef.current / 20);
        const colData = gridColumns.find(col => col.index === currentColumn);
        const mults = colData?.boxes.map(b => b.multiplier).join(',') || '-';
        console.log(`[${ts}] Col=${currentColumn} Step=${stepInColumn} Row=${row} Y=${currentYRef.current.toFixed(1)} M=[${mults}]`);
        lastLoggedStepRef.current = globalStep;
      }

      const newPoint = {
        x: snakeX,
        y: (currentYRef.current / 100) * canvas.height,
        timestamp: now,
      };

      linePathRef.current.push(newPoint);

      if (linePathRef.current.length > maxTrailPoints) {
        linePathRef.current.shift();
      }

      // Draw trail
      if (linePathRef.current.length > 1) {
        for (let i = linePathRef.current.length - 1; i > 0; i--) {
          const curr = linePathRef.current[i];
          const prev = linePathRef.current[i - 1];
          const distanceFromHead = linePathRef.current.length - i;
          const maxDistance = maxTrailPoints;
          const age = (maxDistance - distanceFromHead) / maxDistance;
          const alpha = age * 0.8;
          const xOffset = -distanceFromHead * 2;

          ctx.beginPath();
          ctx.strokeStyle = `rgba(255, 0, 255, ${alpha})`;
          ctx.lineWidth = 3;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.shadowBlur = 12 * age;
          ctx.shadowColor = `rgba(255, 0, 255, ${alpha * 0.8})`;
          ctx.moveTo(prev.x + xOffset, prev.y);
          ctx.lineTo(curr.x + xOffset, curr.y);
          ctx.stroke();
        }
      }

      // Draw snake head
      const headY = (currentYRef.current / 100) * canvas.height;
      ctx.beginPath();
      ctx.arc(snakeX, headY, 11, 0, Math.PI * 2);
      ctx.fillStyle = '#ff00ff';
      ctx.shadowBlur = 30;
      ctx.shadowColor = 'rgba(255, 0, 255, 1)';
      ctx.fill();

      ctx.beginPath();
      ctx.arc(snakeX, headY, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.shadowBlur = 20;
      ctx.shadowColor = '#ffffff';
      ctx.fill();

      checkCollisions(snakeX, headY);

      animationRef.current = requestAnimationFrame(animate);
    };

    animate();

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
    };
  }, [gridColumns, columnVrfSeeds]);

  const checkCollisions = (snakeX: number, snakeY: number) => {
    const gridBoxElements = document.querySelectorAll('.grid-box');
    const canvasRect = canvasRef.current?.getBoundingClientRect();
    if (!canvasRect) return;

    gridBoxElements.forEach((element) => {
      const rect = element.getBoundingClientRect();
      const boxLeft = rect.left - canvasRect.left;
      const boxRight = rect.right - canvasRect.left;
      const boxTop = rect.top - canvasRect.top;
      const boxBottom = rect.bottom - canvasRect.top;
      const boxCenterX = (boxLeft + boxRight) / 2;
      const boxId = element.getAttribute('data-box-id');

      if (!boxId) return;

      if (boxCenterX < snakeX - 20) {
        element.classList.add('passed');
      } else {
        element.classList.remove('passed');
      }

      const tolerance = 8;
      const isInBox =
        snakeX >= boxLeft - tolerance &&
        snakeX <= boxRight + tolerance &&
        snakeY >= boxTop - tolerance &&
        snakeY <= boxBottom + tolerance;

      if (isInBox && selectedBoxes.has(boxId) && !processedBoxesRef.current.has(boxId)) {
        processedBoxesRef.current.add(boxId);
        handleHit(boxId, element as HTMLElement);
      }

      if (boxRight < snakeX - 30 && selectedBoxes.has(boxId) && !processedBoxesRef.current.has(boxId)) {
        processedBoxesRef.current.add(boxId);
        handleMiss(boxId, element as HTMLElement);
      }
    });
  };

  const handleHit = (boxId: string, element: HTMLElement) => {
    let boxData: BoxData | null = null;
    for (const column of gridColumns) {
      const found = column.boxes.find((b) => b.id === boxId);
      if (found) {
        boxData = found;
        break;
      }
    }

    if (!boxData) return;

    const winAmount = currentBid * boxData.multiplier;
    const profit = winAmount - currentBid;

    setBalance((prev) => prev + winAmount);
    setStats((prev) => ({
      hits: prev.hits + 1,
      misses: prev.misses,
      profit: prev.profit + profit,
    }));

    element.classList.add('hit');
    setTimeout(() => {
      element.classList.remove('hit');
    }, 600);

    showFlash('win', `+$${Math.floor(profit).toLocaleString()}`);

    setSelectedBoxes((prev) => {
      const newSet = new Set(prev);
      newSet.delete(boxId);
      return newSet;
    });

    // Emit win to server
    socketRef.current?.emit('player-win', {
      address: publicKey?.toString(),
      amount: profit,
    });
  };

  const handleMiss = (boxId: string, element: HTMLElement) => {
    setStats((prev) => ({
      hits: prev.hits,
      misses: prev.misses + 1,
      profit: prev.profit - currentBid,
    }));

    element.classList.add('miss');
    setTimeout(() => {
      element.classList.remove('miss');
    }, 500);

    showFlash('lose', `-$${currentBid.toLocaleString()}`);

    setSelectedBoxes((prev) => {
      const newSet = new Set(prev);
      newSet.delete(boxId);
      return newSet;
    });
  };

  const handleRoundSettlement = async (data: {
    won: boolean;
    payoutAmount: number;
    txSignature?: string;
  }) => {
    if (data.won) {
      setBalance((prev) => prev + data.payoutAmount);
      showFlash('win', `Won $${data.payoutAmount.toLocaleString()}!`);
    }

    // Refresh balance from chain if we have a tx signature
    if (data.txSignature && publicKey && mintAddress) {
      try {
        const newBalance = await getPlayerBalance(connection, publicKey, mintAddress);
        setBalance(Math.floor(newBalance * 1e9));
      } catch (error) {
        console.error('Failed to refresh balance:', error);
      }
    }
  };

  const processColumnResult = (columnIndex: number, winningBox: number) => {
    console.log(`Column ${columnIndex} result: Box ${winningBox} wins`);
  };

  const showFlash = (type: 'win' | 'lose', message: string) => {
    setFlashMessage({ type, message });
    setTimeout(() => setFlashMessage(null), 800);
  };

  const toggleBox = async (boxId: string, element: HTMLElement) => {
    if (element.classList.contains('passed') || isPlacingBet) {
      return;
    }

    const isSelecting = !selectedBoxes.has(boxId);

    if (isSelecting) {
      if (balance < currentBid) {
        showFlash('lose', 'Insufficient Balance!');
        return;
      }

      // Parse box info
      const match = boxId.match(/col(\d+)-row(\d+)/);
      if (!match) return;

      const colIndex = parseInt(match[1]);
      const rowIndex = parseInt(match[2]);

      // Find box data for multiplier
      let boxMultiplier = 1.5;
      for (const column of gridColumns) {
        const found = column.boxes.find((b) => b.id === boxId);
        if (found) {
          boxMultiplier = found.multiplier;
          break;
        }
      }

      // Optimistically update UI
      setSelectedBoxes((prev) => new Set(prev).add(boxId));
      setBalance((prev) => prev - currentBid);

      // Try on-chain bet placement if wallet connected and mint available
      let txSignature: string | undefined;
      if (connected && publicKey && mintAddress && signTransaction) {
        setIsPlacingBet(true);
        try {
          txSignature = await placeBets(
            connection,
            wallet,
            roundId,
            colIndex,
            [{ boxIndex: rowIndex, betAmount: currentBid, multiplier: boxMultiplier }],
            currentBid,
            mintAddress
          );
          console.log('Bet placed on-chain:', txSignature);
        } catch (error) {
          console.error('On-chain bet failed, continuing with server-side:', error);
          // Don't revert - server will handle
        } finally {
          setIsPlacingBet(false);
        }
      }

      // Emit bet to server for tracking/settlement coordination
      socketRef.current?.emit('place-bet', {
        address: publicKey?.toString(),
        boxId,
        amount: currentBid,
        multiplier: boxMultiplier,
        roundId,
        txSignature,
      });
    } else {
      // Deselecting - refund locally
      setSelectedBoxes((prev) => {
        const newSet = new Set(prev);
        newSet.delete(boxId);
        return newSet;
      });
      setBalance((prev) => prev + currentBid);
      processedBoxesRef.current.delete(boxId);
    }
  };

  const adjustBid = (direction: 'up' | 'down') => {
    const increment = 10000;
    setCurrentBid((prev) => {
      if (direction === 'up') {
        return Math.min(prev + increment, 1000000);
      } else {
        return Math.max(prev - increment, 10000);
      }
    });
  };

  return (
    <div className="game-container min-h-screen bg-gradient-to-br from-[#0a0118] via-[#1a0a2e] to-[#0a0118] text-white">
      {/* Header */}
      <div className="header bg-black/40 backdrop-blur-lg border-b border-purple-500/30 p-4">
        <div className="flex justify-between items-center mb-2 text-xs text-gray-400">
          <span>{new Date().toLocaleTimeString()}</span>
          <span className="text-red-500">LIVE</span>
          <WalletMultiButton className="!bg-purple-600 !text-white !text-xs !py-1 !px-3" />
        </div>
        <div className="text-center">
          <div className="text-[10px] text-gray-400 uppercase tracking-wider mb-1">Balance</div>
          <div className="text-3xl font-black bg-gradient-to-r from-yellow-400 via-yellow-200 to-yellow-400 bg-clip-text text-transparent">
            ${balance.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Leaderboard */}
      <div className="bg-black/30 p-3 border-b border-purple-500/20">
        <div className="flex items-center gap-2 text-[9px] text-gray-500 uppercase tracking-wider mb-2">
          <span className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse"></span>
          LIVE PLAYERS
        </div>
        <div className="flex gap-3 text-xs overflow-x-auto">
          {activePlayers.slice(0, 3).map((player, i) => (
            <div key={i} className="flex-1 min-w-0">
              <div className="text-yellow-400 font-bold truncate">
                {player.address.slice(0, 4)}...{player.address.slice(-4)}
              </div>
              <div className="text-green-400 text-[10px]">${player.balance.toLocaleString()}</div>
            </div>
          ))}
        </div>
      </div>

      {/* Game Area */}
      <div className="chart-container relative flex-1 overflow-hidden bg-black/20" style={{ height: 'calc(100vh - 280px)' }}>
        <canvas ref={canvasRef} className="absolute top-0 left-0 w-full h-full z-10 pointer-events-none" />
        <div className="grid-scroll-container absolute h-full flex" ref={scrollContainerRef}>
          {gridColumns.map((column) => (
            <div key={column.index} className="grid-column min-w-[80px] h-full flex flex-col gap-1 p-1 flex-shrink-0">
              {column.boxes.map((box) => (
                <div
                  key={box.id}
                  data-box-id={box.id}
                  className={`grid-box flex-1 border-2 border-purple-500/25 rounded-lg bg-black/30 backdrop-blur-sm flex flex-col items-center justify-center cursor-pointer transition-all duration-300 hover:border-purple-500/50 hover:bg-purple-500/15 ${
                    selectedBoxes.has(box.id) ? 'selected bg-yellow-500/30 border-yellow-400 scale-105 shadow-lg shadow-yellow-500/40' : ''
                  } ${isPlacingBet ? 'pointer-events-none opacity-70' : ''}`}
                  onClick={(e) => toggleBox(box.id, e.currentTarget)}
                >
                  <div className={`text-sm font-black ${selectedBoxes.has(box.id) ? 'text-yellow-400' : 'text-white'}`}>
                    {box.multiplier}x
                  </div>
                  {selectedBoxes.has(box.id) && (
                    <div className="absolute top-1 right-1 text-[10px] font-bold text-yellow-400 bg-black/70 rounded-full w-4 h-4 flex items-center justify-center">
                      OK
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>

        {/* Loading overlay when placing bet */}
        {isPlacingBet && (
          <div className="absolute inset-0 bg-black/50 flex items-center justify-center z-20">
            <div className="text-white text-sm animate-pulse">Placing bet on-chain...</div>
          </div>
        )}
      </div>

      {/* Control Panel */}
      <div className="control-panel bg-black/50 backdrop-blur-lg border-t border-purple-500/30 p-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <div className="text-[10px] text-gray-400 uppercase tracking-wider mb-1">Bid Per Box</div>
            <div className="text-2xl font-black text-white">${(currentBid / 1000).toFixed(1)}K</div>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => adjustBid('down')}
              className="w-10 h-10 bg-purple-500/30 border border-purple-500/50 rounded-lg text-white font-bold text-lg hover:bg-purple-500/50 transition-all active:scale-95"
            >
              -
            </button>
            <button
              onClick={() => adjustBid('up')}
              className="w-10 h-10 bg-purple-500/30 border border-purple-500/50 rounded-lg text-white font-bold text-lg hover:bg-purple-500/50 transition-all active:scale-95"
            >
              +
            </button>
          </div>
        </div>

        <div className="flex justify-around bg-black/30 rounded-lg p-3 text-center text-xs">
          <div>
            <div className="text-lg font-bold text-green-400">{stats.hits}</div>
            <div className="text-[9px] text-gray-400 uppercase">Hits</div>
          </div>
          <div>
            <div className="text-lg font-bold text-red-400">{stats.misses}</div>
            <div className="text-[9px] text-gray-400 uppercase">Misses</div>
          </div>
          <div>
            <div className={`text-lg font-bold ${stats.profit >= 0 ? 'text-green-400' : 'text-red-400'}`}>
              {stats.profit >= 0 ? '+' : ''}${stats.profit.toLocaleString()}
            </div>
            <div className="text-[9px] text-gray-400 uppercase">Net Profit</div>
          </div>
        </div>
      </div>

      {/* Flash Notification */}
      {flashMessage && (
        <div
          className={`fixed top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 px-10 py-5 rounded-2xl font-black text-2xl z-50 animate-pulse ${
            flashMessage.type === 'win'
              ? 'bg-gradient-to-br from-green-400 to-cyan-400 text-black shadow-lg shadow-green-400/80'
              : 'bg-gradient-to-br from-red-500 to-pink-500 text-white shadow-lg shadow-red-500/80'
          }`}
        >
          {flashMessage.message}
        </div>
      )}

      <style jsx global>{`
        .grid-box.passed {
          opacity: 0.3;
          cursor: not-allowed;
          pointer-events: none;
        }

        .grid-box.hit {
          animation: hitFlash 0.6s ease-out;
          background: linear-gradient(135deg, rgba(0, 255, 136, 0.6), rgba(0, 255, 255, 0.4)) !important;
          border-color: #00ff88 !important;
        }

        .grid-box.miss {
          animation: missShake 0.5s ease-out;
          background: linear-gradient(135deg, rgba(255, 0, 85, 0.6), rgba(255, 68, 68, 0.4)) !important;
          border-color: #ff0055 !important;
        }

        @keyframes hitFlash {
          0%,
          100% {
            box-shadow: 0 0 15px rgba(0, 255, 136, 0.3);
          }
          50% {
            box-shadow: 0 0 35px rgba(0, 255, 136, 1), 0 0 60px rgba(0, 255, 136, 0.6);
          }
        }

        @keyframes missShake {
          0%,
          100% {
            transform: translateX(0) scale(1.05);
          }
          25% {
            transform: translateX(-4px) scale(1.05);
          }
          75% {
            transform: translateX(4px) scale(1.05);
          }
        }
      `}</style>
    </div>
  );
};
