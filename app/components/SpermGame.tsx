'use client';

import { FC, useState, useEffect, useRef, useCallback } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { useConnection } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { PublicKey, SystemProgram } from '@solana/web3.js';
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
  const [currentBid, setCurrentBid] = useState(100000000); // 0.1 SOL default
  const [selectedBoxes, setSelectedBoxes] = useState<Set<string>>(new Set());
  const [stats, setStats] = useState<GameStats>({ hits: 0, misses: 0, profit: 0 });
  const [flashMessage, setFlashMessage] = useState<FlashMessage | null>(null);
  const [gridColumns, setGridColumns] = useState<ColumnData[]>([]);
  const [roundId, setRoundId] = useState<number>(Date.now());
  const [activePlayers, setActivePlayers] = useState<PlayerState[]>([]);
  const [mintAddress, setMintAddress] = useState<PublicKey | null>(TOKEN_MINT);
  const [isPlacingBet, setIsPlacingBet] = useState(false);
  const [solPrice, setSolPrice] = useState<number | null>(null);

  // VRF seeds for deterministic snake movement per column
  const [columnVrfSeeds, setColumnVrfSeeds] = useState<Map<number, Uint8Array>>(new Map());

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const linePathRef = useRef<Array<{ x: number; y: number; timestamp: number }>>([]);
  const currentYRef = useRef(50);
  const scrollPositionRef = useRef(0);
  const animationRef = useRef<number | null>(null);
  const isPlacingBetRef = useRef(false);
  const processedBoxesRef = useRef<Set<string>>(new Set());
  const lastColumnForCleanupRef = useRef<number>(-1);
  const socketRef = useRef<Socket | null>(null);
  const eventListenerIdRef = useRef<number | null>(null);
  const currentColumnRef = useRef(0);

  // Clock synchronization refs
  const clockOffsetRef = useRef<number>(0); // Client time - Server time offset
  const gameStartTimeRef = useRef<number>(0); // Server's game epoch
  const lastSyncTimeRef = useRef<number>(0); // Last successful sync
  const globalStepCounterRef = useRef<number>(0); // Global step counter
  const lastLoggedStepRef = useRef<number>(-1); // Last logged step for debug output
  const columnStartYCache = useRef<Map<number, number>>(new Map()); // Deprecated, kept for minimal refactor

  // Fetch real balance on wallet connect
  useEffect(() => {
    async function fetchBalance() {
      if (!publicKey) return;

      console.log(`[SpermGame] Fetching balance for ${publicKey.toString()}`);
      console.log(`[SpermGame] PROGRAM_ID: ${PROGRAM_ID.toString()}`);
      console.log(`[SpermGame] NEXT_PUBLIC_TOKEN_MINT: ${process.env.NEXT_PUBLIC_TOKEN_MINT || 'null'}`);
      console.log(`[SpermGame] Active mintAddress state: ${mintAddress?.toString() || 'null'}`);

      try {
        // ROBUST STRATEGY: If environment variable is not set, ALWAYS favor Native SOL
        // regardless of what the on-chain gameState.mint says.
        if (process.env.NEXT_PUBLIC_TOKEN_MINT) {
          const tokenBalance = await getPlayerBalance(connection, publicKey, mintAddress || new PublicKey(process.env.NEXT_PUBLIC_TOKEN_MINT));
          setBalance(Math.floor(tokenBalance * 1e9));
          console.log(`[SpermGame] Token balance: ${tokenBalance}`);
        } else {
          const lamports = await connection.getBalance(publicKey);
          setBalance(lamports);
          console.log(`[SpermGame] Native SOL balance: ${lamports / 1e9} SOL`);
        }
      } catch (error) {
        console.error('[SpermGame] Failed to fetch balance:', error);
      }
    }
    fetchBalance();

    // Refresh balance every 10 seconds
    const interval = setInterval(fetchBalance, 10000);
    return () => clearInterval(interval);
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

    async function fetchSolPrice() {
      try {
        const response = await fetch('https://api.jup.ag/price/v2?ids=So11111111111111111111111111111111111111112');
        const data = await response.json();
        const price = data?.data?.So11111111111111111111111111111111111111112?.price;
        if (price) {
          setSolPrice(Number(price));
        }
      } catch (error) {
        console.error('Failed to fetch SOL price:', error);
      }
    }

    fetchGameState();
    fetchSolPrice();

    const priceInterval = setInterval(fetchSolPrice, 30000); // 30s refresh
    return () => clearInterval(priceInterval);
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
      // Calculate scroll to keep character at its relative position (33% of canvas)
      // column width is 100px
      const columnWidth = 100;
      const progressInPx = currentColumn * columnWidth + (stepInColumn / COLUMN_DURATION_STEPS) * columnWidth;
      const scrollX = snakeX - progressInPx;
      scrollPositionRef.current = scrollX;

      if (scrollContainerRef.current) {
        scrollContainerRef.current.style.transform = `translateX(${scrollPositionRef.current}px)`;
      }

      // Trim old columns when we advance (throttled to once per column)
      if (currentColumn !== lastColumnForCleanupRef.current) {
        lastColumnForCleanupRef.current = currentColumn;
        setGridColumns((prev) => {
          if (prev.length > 25) {
            const minIndex = currentColumnRef.current - 5;
            const filtered = prev.filter(col => col.index >= minIndex);
            // Only update if something actually changed to avoid re-renders
            return filtered.length !== prev.length ? filtered : prev;
          }
          return prev;
        });
      }

      // Compute startY for current column (cached to avoid replaying entire history)
      const vrfSeed = columnVrfSeeds.get(currentColumn);

      if (vrfSeed) {
        // Pure deterministic Y at this exact step (Absolute positioning)
        // We pass 50 as dummy startY since the new physics ignores it
        currentYRef.current = computeYAtStep(vrfSeed, stepInColumn, 50, 3.0);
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

      const swimFrequency = 12; // Speed of tail oscillation
      const swimAmplitude = 6;  // Width of tail oscillation

      // Draw tail with wave physics
      if (linePathRef.current.length > 1) {
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        for (let i = linePathRef.current.length - 1; i > 0; i--) {
          const curr = linePathRef.current[i];
          const prev = linePathRef.current[i - 1];
          const distanceFromHead = linePathRef.current.length - i;
          const maxDistance = maxTrailPoints;
          const age = (maxDistance - distanceFromHead) / maxDistance;

          // Tail oscillation: deeper waves further from the head
          const waveOffset = Math.sin((distanceFromHead * 0.4) - (now * 0.015)) * (distanceFromHead * 0.5);
          const alpha = age * 0.6;
          const xOffset = -distanceFromHead * 2.5;

          // Tapered width: head is thick, tail is thin
          const tailWidth = 4 * age;

          ctx.beginPath();
          ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
          ctx.lineWidth = tailWidth;
          ctx.shadowBlur = 10 * age;
          ctx.shadowColor = `rgba(147, 51, 234, ${alpha})`; // Purple glow

          ctx.moveTo(prev.x + xOffset, prev.y + Math.sin((distanceFromHead + 1) * 0.4 - (now * 0.015)) * ((distanceFromHead + 1) * 0.5));
          ctx.lineTo(curr.x + xOffset, curr.y + waveOffset);
          ctx.stroke();
        }
      }

      // Draw Sperm Head (Oval/Teardrop)
      const headY = (currentYRef.current / 100) * canvas.height;
      const headWidth = 14;
      const headHeight = 10;

      // Outer Glow
      ctx.beginPath();
      ctx.ellipse(snakeX, headY, headWidth + 2, headHeight + 2, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(147, 51, 234, 0.4)';
      ctx.shadowBlur = 30;
      ctx.shadowColor = 'rgba(147, 51, 234, 1)';
      ctx.fill();

      // Core Body
      ctx.beginPath();
      ctx.ellipse(snakeX, headY, headWidth, headHeight, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.shadowBlur = 15;
      ctx.shadowColor = '#ffffff';
      ctx.fill();

      // Highlight/Nucleus
      ctx.beginPath();
      ctx.ellipse(snakeX + 2, headY - 2, 4, 3, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.8)';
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
    const increment = 100000000; // 0.1 SOL
    setCurrentBid((prev) => {
      if (direction === 'up') {
        return Math.min(prev + increment, balance);
      } else {
        return Math.max(prev - increment, increment);
      }
    });
  };

  const setBidPercentage = (percent: number) => {
    setCurrentBid(Math.floor(balance * (percent / 100)));
  };

  const multiplyBid = (factor: number) => {
    setCurrentBid((prev) => Math.floor(Math.min(prev * factor, balance)));
  };

  const handlePlaceBets = async () => {
    if (!wallet.connected || !publicKey || selectedBoxes.size === 0) return;

    setIsPlacingBet(true);
    try {
      const boxSelections = Array.from(selectedBoxes).map(boxId => {
        // Find box in gridColumns
        for (const col of gridColumns) {
          const box = col.boxes.find(b => b.id === boxId);
          if (box) {
            return {
              boxIndex: box.row,
              betAmount: currentBid,
              multiplier: box.multiplier
            };
          }
        }
        return null;
      }).filter(Boolean) as any[];

      const totalAmount = currentBid * selectedBoxes.size;
      const tx = await placeBets(
        connection,
        wallet as any,
        roundId,
        currentColumnRef.current,
        boxSelections,
        totalAmount,
        mintAddress || SystemProgram.programId // Use system program for native SOL
      );

      console.log('Bet placed successfully:', tx);
      setFlashMessage({ type: 'win', message: 'Bet Placed! Good Luck!' });
      // Clear after success? Usually good to keep for a second then clear
      setTimeout(() => setFlashMessage(null), 3000);
    } catch (error) {
      console.error('Failed to place bet:', error);
      setFlashMessage({ type: 'lose', message: 'Bet Failed! check balance.' });
      setTimeout(() => setFlashMessage(null), 3000);
    } finally {
      setIsPlacingBet(false);
    }
  };

  return (
    <div className="game-container flex flex-col h-screen bg-background text-foreground selection:bg-purple-500/30">
      {/* Top Header */}
      <header className="glass h-16 flex items-center justify-between px-6 z-30 shrink-0">
        <div className="flex items-center gap-4">
          <div className="text-2xl font-black tracking-tighter text-purple-500 glow-text italic">
            SPERM<span className="text-white">FUN</span>
          </div>
          <div className="hidden md:flex items-center gap-6 text-[10px] font-bold tracking-widest text-gray-500 uppercase ml-4">
            <span className="hover:text-purple-400 cursor-pointer transition-colors">Provably Fair</span>
            <span className="hover:text-purple-400 cursor-pointer transition-colors">How to play</span>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="flex flex-col items-end">
            <span className="text-[9px] font-bold text-gray-500 uppercase tracking-widest">Your Balance</span>
            <span className="text-lg font-black text-yellow-400 glow-text">
              {(balance / 1e9).toFixed(4)} <span className="text-[10px] text-yellow-400/60 font-medium">SOL</span>
            </span>
            {solPrice && (
              <span className="text-[10px] font-bold text-gray-500">
                ≈ ${((balance / 1e9) * solPrice).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD
              </span>
            )}
          </div>
          <WalletMultiButton className="!bg-purple-600 hover:!bg-purple-700 !h-10 !rounded-xl !text-sm !font-bold !transition-all" />
        </div>
      </header>

      <div className="flex flex-1 overflow-hidden">
        {/* Left Sidebar Controls */}
        <aside className="w-80 glass border-r border-white/5 flex flex-col gap-6 p-6 overflow-y-auto z-20 shrink-0">
          <div>
            <label className="text-[10px] font-black text-gray-500 uppercase tracking-[0.2em] mb-3 block">
              Bet Amount
            </label>
            <div className="relative group">
              <input
                type="number"
                step="0.01"
                value={currentBid / 1e9}
                onChange={(e) => setCurrentBid(Math.floor(Number(e.target.value) * 1e9))}
                className="w-full bg-black/40 border border-white/10 rounded-xl py-3 px-4 text-xl font-bold focus:outline-none focus:border-purple-500/50 transition-all group-hover:border-white/20"
              />
              <div className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold flex flex-col items-end">
                <span className="text-gray-400">SOL</span>
                {solPrice && (
                  <span className="text-[11px] text-green-500/80 font-black">
                    ≈ ${((currentBid / 1e9) * solPrice).toFixed(2)}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-4 gap-2 mt-3">
              {[10, 25, 50, 100].map((p) => (
                <button
                  key={p}
                  onClick={() => setBidPercentage(p)}
                  className="py-2 bg-white/5 hover:bg-white/10 rounded-lg text-[10px] font-bold transition-all border border-white/5 active:scale-95"
                >
                  {p === 100 ? 'MAX' : `${p}%`}
                </button>
              ))}
              <button
                onClick={() => multiplyBid(0.5)}
                className="py-2 bg-white/5 hover:bg-white/10 rounded-lg text-[10px] font-bold transition-all border border-white/5 active:scale-95"
              >
                1/2
              </button>
              <button
                onClick={() => multiplyBid(2)}
                className="py-1.5 bg-white/5 hover:bg-white/10 rounded-lg text-[10px] font-bold transition-all border border-white/5 active:scale-95"
              >
                2X
              </button>
              <button
                onClick={() => adjustBid('down')}
                className="py-1.5 bg-white/5 hover:bg-white/10 rounded-lg text-lg font-bold transition-all border border-white/5 active:scale-95"
              >
                -
              </button>
              <button
                onClick={() => adjustBid('up')}
                className="py-1.5 bg-white/5 hover:bg-white/10 rounded-lg text-lg font-bold transition-all border border-white/5 active:scale-95"
              >
                +
              </button>
            </div>
          </div>

          <div className="flex-1 flex flex-col gap-4">
            <div className="glass-card p-4">
              <div className="flex items-center justify-between mb-4">
                <span className="text-[10px] font-black text-gray-500 uppercase tracking-widest flex items-center gap-2">
                  <span className="w-1.5 h-1.5 bg-green-500 rounded-full animate-pulse"></span>
                  Live Players
                </span>
                <span className="text-[10px] font-bold text-purple-400">{activePlayers.length} online</span>
              </div>
              <div className="flex flex-col gap-3">
                {activePlayers.slice(0, 5).map((player, i) => (
                  <div key={i} className="flex items-center justify-between text-xs">
                    <span className="text-gray-400 font-mono">
                      {player.address.slice(0, 4)}...{player.address.slice(-4)}
                    </span>
                    <div className="flex flex-col items-end">
                      <span className="text-green-400 font-bold">{(player.balance / 1e9).toFixed(2)} SOL</span>
                      {solPrice && (
                        <span className="text-[9px] text-gray-500 font-bold">
                          ≈ ${((player.balance / 1e9) * solPrice).toFixed(2)}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-3">
              <div className="glass-card p-3 flex flex-col items-center justify-center gap-1 border-yellow-500/20 bg-yellow-500/5">
                <div className="text-[9px] font-black text-gray-500 uppercase">Selected Bet</div>
                <div className="text-xl font-black text-yellow-400">
                  {(selectedBoxes.size * (currentBid / 1e9)).toFixed(2)} SOL
                </div>
                {solPrice && (
                  <div className="text-[10px] font-bold text-gray-500 italic">
                    ≈ ${((selectedBoxes.size * currentBid / 1e9) * solPrice).toFixed(2)} USD
                  </div>
                )}
              </div>

              <div className="glass-card p-4 grid grid-cols-2 gap-4">
                <div className="text-center">
                  <div className="text-[9px] font-black text-gray-500 uppercase mb-1">Hits</div>
                  <div className="text-xl font-black text-green-400">{stats.hits}</div>
                </div>
                <div className="text-center">
                  <div className="text-[9px] font-black text-gray-500 uppercase mb-1">Misses</div>
                  <div className="text-xl font-black text-red-500">{stats.misses}</div>
                </div>
                <div className="col-span-2 pt-2 border-t border-white/5 text-center">
                  <div className="text-[9px] font-black text-gray-500 uppercase mb-1">Net Profit</div>
                  <div className={`text-2xl font-black ${stats.profit >= 0 ? 'text-green-400' : 'text-red-500'}`}>
                    {stats.profit >= 0 ? '+' : ''}{(stats.profit / 1e9).toFixed(4)}
                  </div>
                  {solPrice && (
                    <div className={`text-xs font-black ${stats.profit >= 0 ? 'text-green-400/80' : 'text-red-500/80'} mt-1`}>
                      ≈ {stats.profit >= 0 ? '+' : '-'}${Math.abs((stats.profit / 1e9) * solPrice).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-2 border-t border-white/5">
              <button
                onClick={handlePlaceBets}
                disabled={isPlacingBet || !connected || selectedBoxes.size === 0}
                className={`w-full py-4 rounded-2xl font-black text-lg transition-all active:scale-95 shadow-lg relative overflow-hidden group
                  ${selectedBoxes.size > 0 && connected && !isPlacingBet
                    ? 'bg-green-500 hover:bg-green-400 text-black shadow-green-900/40'
                    : 'bg-white/5 text-gray-500 cursor-not-allowed'
                  }`}
              >
                {isPlacingBet ? (
                  <span className="flex items-center justify-center gap-2">
                    <span className="w-4 h-4 border-2 border-black/30 border-t-black rounded-full animate-spin"></span>
                    PLACING...
                  </span>
                ) : (
                  'PLACE BET'
                )}
                <div className="absolute inset-0 bg-white/20 translate-x-[-100%] group-hover:translate-x-[100%] transition-transform duration-500 skew-x-[-20deg]"></div>
              </button>

              <button
                onClick={() => setSelectedBoxes(new Set())}
                disabled={selectedBoxes.size === 0 || isPlacingBet}
                className="w-full py-2 rounded-xl font-bold text-xs text-gray-500 hover:text-red-400 hover:bg-red-400/5 transition-all active:scale-95"
              >
                CLEAR SELECTION
              </button>
            </div>
          </div>

          <div className="mt-auto">
            <button
              onClick={() => window.open('https://github.com/Eshan276/spermfun', '_blank')}
              className="w-full bg-white/5 hover:bg-white/10 text-gray-400 font-bold py-3 rounded-xl border border-white/5 transition-all text-xs uppercase tracking-widest"
            >
              How it works
            </button>
          </div>
        </aside>

        {/* Main Game Area */}
        <main className="flex-1 relative flex flex-col bg-black/40 overflow-hidden">
          {/* Chart Header Info */}
          <div className="absolute top-6 left-6 right-6 z-20 flex justify-between pointer-events-none">
            <div className="glass-card px-4 py-2 border-purple-500/30 flex items-center gap-3">
              <div className="text-[10px] font-bold text-gray-500 uppercase">Multiplier</div>
              <div className="text-xl font-black text-purple-400">{(currentYRef.current / 10).toFixed(2)}x</div>
            </div>
            {flashMessage && (
              <div className={`px-6 py-2 rounded-xl font-black text-lg shadow-2xl animate-bounce glass border-2 ${flashMessage.type === 'win' ? 'border-green-500 text-green-400' : 'border-red-500 text-red-400'
                }`}>
                {flashMessage.message}
              </div>
            )}
            <div className="glass-card px-4 py-2 border-yellow-500/30 flex items-center gap-3">
              <div className="text-[10px] font-bold text-gray-500 uppercase">Round</div>
              <div className="text-xl font-black text-yellow-400">#{roundId.toString().slice(-6)}</div>
            </div>
          </div>

          {/* Actual Game Canvas Container */}
          <div className="relative flex-1 cursor-crosshair overflow-hidden">
            <canvas ref={canvasRef} className="absolute top-0 left-0 w-full h-full z-10 pointer-events-none" />
            <div className="grid-scroll-container absolute h-full flex" ref={scrollContainerRef}>
              {gridColumns.map((column) => (
                <div key={column.index} className="grid-column min-w-[100px] h-full flex flex-col gap-2 p-2 flex-shrink-0">
                  {column.boxes.map((box) => (
                    <div
                      key={box.id}
                      data-box-id={box.id}
                      className={`grid-box flex-1 glass border-2 border-purple-500/10 rounded-xl flex flex-col items-center justify-center cursor-pointer relative overflow-hidden group ${selectedBoxes.has(box.id) ? 'selected !border-yellow-400 !bg-yellow-500/10' : ''
                        } ${isPlacingBet ? 'pointer-events-none opacity-50' : ''}`}
                      onClick={(e) => toggleBox(box.id, e.currentTarget)}
                    >
                      <div className={`text-base font-black transition-all ${selectedBoxes.has(box.id) ? 'text-yellow-400 scale-110' : 'text-white/40 group-hover:text-white'}`}>
                        {box.multiplier}x
                      </div>

                      {solPrice && (
                        <div className="text-[8px] font-bold text-gray-500 opacity-0 group-hover:opacity-100 transition-opacity absolute top-1">
                          ${((currentBid / 1e9) * box.multiplier * solPrice).toFixed(2)}
                        </div>
                      )}

                      {selectedBoxes.has(box.id) && (
                        <div className="absolute inset-0 bg-yellow-400/5 animate-pulse pointer-events-none"></div>
                      )}

                      <div className="absolute bottom-1 right-1 h-3 flex gap-0.5">
                        <div className="w-1 h-full bg-purple-500/20 rounded-full"></div>
                        <div className="w-1 h-full bg-purple-500/10 rounded-full"></div>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>

          {/* Winning Area Visual Indicator */}
          <div className="absolute left-[33.33%] top-0 bottom-0 w-[2px] bg-gradient-to-b from-transparent via-purple-500/30 to-transparent pointer-events-none z-0"></div>

          {/* Footer Status Bar */}
          <footer className="h-10 glass border-t border-white/5 px-6 flex items-center justify-between text-[10px] font-bold text-gray-400 uppercase tracking-widest z-20 shrink-0">
            <div className="flex gap-4">
              <span className="flex items-center gap-2">
                <span className="w-2 h-2 bg-green-500 rounded-full"></span>
                Network: Solana Devnet
              </span>
              <span className="text-gray-600">|</span>
              <span>Latency: 42ms</span>
            </div>
            <div className="flex gap-4">
              <span className="text-purple-400">Program ID: {PROGRAM_ID.toString()}</span>
            </div>
          </footer>
        </main>
      </div>

      <style jsx global>{`
        .selected::before {
          content: '';
          position: absolute;
          inset: 0;
          background: radial-gradient(circle at center, rgba(234, 179, 8, 0.2) 0%, transparent 70%);
          pointer-events: none;
        }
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
          0%, 100% { box-shadow: 0 0 15px rgba(0, 255, 136, 0.3); }
          50% { box-shadow: 0 0 35px rgba(0, 255, 136, 1), 0 0 60px rgba(0, 255, 136, 0.6); }
        }
        @keyframes missShake {
          0%, 100% { transform: translateX(0) scale(1.05); }
          25% { transform: translateX(-4px) scale(1.05); }
          75% { transform: translateX(4px) scale(1.05); }
        }
      `}</style>
    </div>
  );
};
