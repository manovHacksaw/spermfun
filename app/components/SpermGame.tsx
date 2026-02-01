'use client';

import { FC, useState, useEffect, useRef, useCallback } from 'react';
import { useWallet } from '@solana/wallet-adapter-react';
import { useConnection } from '@solana/wallet-adapter-react';
import { WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { PublicKey, Transaction } from '@solana/web3.js';
import { io, Socket } from 'socket.io-client';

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

const SNAKE_X_PERCENT = 33.33;

export const SpermGame: FC = () => {
  const { publicKey, signTransaction, connected } = useWallet();
  const { connection } = useConnection();
  
  const [balance, setBalance] = useState(10000000);
  const [currentBid, setCurrentBid] = useState(100000);
  const [selectedBoxes, setSelectedBoxes] = useState<Set<string>>(new Set());
  const [stats, setStats] = useState<GameStats>({ hits: 0, misses: 0, profit: 0 });
  const [flashMessage, setFlashMessage] = useState<FlashMessage | null>(null);
  const [gridColumns, setGridColumns] = useState<ColumnData[]>([]);
  const [roundId, setRoundId] = useState<number>(0);
  const [activePlayers, setActivePlayers] = useState<PlayerState[]>([]);
  
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const linePathRef = useRef<Array<{ x: number; y: number; timestamp: number }>>([]);
  const currentYRef = useRef(50);
  const scrollPositionRef = useRef(0);
  const animationRef = useRef<number | null>(null);
  const processedBoxesRef = useRef<Set<string>>(new Set());
  const columnCounterRef = useRef(0);
  const socketRef = useRef<Socket | null>(null);

  // WebSocket connection for real-time multiplayer
  useEffect(() => {
    socketRef.current = io('http://localhost:3001', {
      transports: ['websocket'],
    });

    socketRef.current.on('connect', () => {
      console.log('Connected to game server');
      if (publicKey) {
        socketRef.current?.emit('join', {
          address: publicKey.toString(),
          balance,
        });
      }
    });

    socketRef.current.on('players-update', (players: PlayerState[]) => {
      setActivePlayers(players);
    });

    socketRef.current.on('round-settled', (data: any) => {
      if (data.player === publicKey?.toString()) {
        handleRoundSettlement(data);
      }
    });

    socketRef.current.on('column-result', (data: { columnIndex: number; winningBox: number }) => {
      processColumnResult(data.columnIndex, data.winningBox);
    });

    return () => {
      socketRef.current?.disconnect();
    };
  }, [publicKey]);

  const generateColumn = useCallback((): ColumnData => {
    const boxes: BoxData[] = [];
    const index = columnCounterRef.current++;
    for (let i = 0; i < 5; i++) {
      const multiplier = parseFloat((1.1 + Math.random() * 0.9).toFixed(2));
      boxes.push({
        id: `col${index}-row${i}`,
        multiplier,
        row: i,
        colIndex: index,
      });
    }
    return { index, boxes };
  }, []);

  useEffect(() => {
    const initialColumns: ColumnData[] = [];
    for (let i = 0; i < 25; i++) {
      initialColumns.push(generateColumn());
    }
    setGridColumns(initialColumns);
  }, [generateColumn]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width;
    canvas.height = rect.height;

    let lastTime = Date.now();
    const scrollSpeed = 35;
    const maxTrailPoints = 150;
    const snakeX = canvas.width * (SNAKE_X_PERCENT / 100);

    const animate = () => {
      const now = Date.now();
      const delta = (now - lastTime) / 1000;
      lastTime = now;

      ctx.clearRect(0, 0, canvas.width, canvas.height);

      scrollPositionRef.current -= scrollSpeed * delta;

      if (scrollContainerRef.current) {
        scrollContainerRef.current.style.transform = `translateX(${scrollPositionRef.current}px)`;
      }

      if (scrollPositionRef.current < -80) {
        scrollPositionRef.current += 80;
        setGridColumns((prev) => {
          const newColumns = [...prev];
          newColumns.shift();
          newColumns.push(generateColumn());
          return newColumns;
        });
      }

      const targetChange = (Math.random() - 0.5) * 100;
      const change = targetChange * delta * 2.5;
      currentYRef.current = Math.max(5, Math.min(95, currentYRef.current + change));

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
  }, [gridColumns, generateColumn]);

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

  const handleRoundSettlement = (data: any) => {
    if (data.won) {
      setBalance((prev) => prev + data.payoutAmount);
      showFlash('win', `Won $${data.payoutAmount.toLocaleString()}!`);
    }
  };

  const processColumnResult = (columnIndex: number, winningBox: number) => {
    console.log(`Column ${columnIndex} result: Box ${winningBox} wins`);
  };

  const showFlash = (type: 'win' | 'lose', message: string) => {
    setFlashMessage({ type, message });
    setTimeout(() => setFlashMessage(null), 800);
  };

  const toggleBox = (boxId: string, element: HTMLElement) => {
    if (element.classList.contains('passed')) {
      return;
    }

    setSelectedBoxes((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(boxId)) {
        newSet.delete(boxId);
        setBalance((b) => b + currentBid);
        processedBoxesRef.current.delete(boxId);
      } else {
        if (balance >= currentBid) {
          newSet.add(boxId);
          setBalance((b) => b - currentBid);
          
          // Emit bet to server for on-chain processing
          socketRef.current?.emit('place-bet', {
            address: publicKey?.toString(),
            boxId,
            amount: currentBid,
            roundId,
          });
        } else {
          showFlash('lose', 'Insufficient Balance!');
        }
      }
      return newSet;
    });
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
          <span className="text-red-500">🔴 LIVE</span>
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
                  }`}
                  onClick={(e) => toggleBox(box.id, e.currentTarget)}
                >
                  <div className={`text-sm font-black ${selectedBoxes.has(box.id) ? 'text-yellow-400' : 'text-white'}`}>
                    {box.multiplier}x
                  </div>
                  {selectedBoxes.has(box.id) && (
                    <div className="absolute top-1 right-1 text-[10px] font-bold text-yellow-400 bg-black/70 rounded-full w-4 h-4 flex items-center justify-center">
                      ✓
                    </div>
                  )}
                </div>
              ))}
            </div>
          ))}
        </div>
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
              −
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
