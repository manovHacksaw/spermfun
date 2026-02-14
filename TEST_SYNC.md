# Snake Synchronization Testing Guide

## Quick Test (2 minutes)

### Step 1: Start Services
```bash
# Terminal 1 - Start server
cd server
node index.js

# Terminal 2 - Start Next.js app
npm run dev
```

### Step 2: Open Multiple Browser Windows

Open **2-3 browser tabs** to `http://localhost:3000` and arrange them side-by-side:
- Chrome tab 1
- Chrome tab 2 (incognito mode)
- Firefox (optional)

### Step 3: Open Browser Console (F12)

In each tab, open the console (press F12) and watch for logs like:
```
Clock synced: offset=15ms
Game state synced: column=5, seeds loaded=10
[SYNC] Step=0, Column=0, Y=50.00, Seed=YES
[SYNC] Step=60, Column=1, Y=45.23, Seed=YES
[SYNC] Step=120, Column=2, Y=52.18, Seed=YES
```

### Step 4: Compare Values

**✅ SUCCESS INDICATORS:**

| Metric | What to Check | Expected Result |
|--------|---------------|-----------------|
| **Clock Offset** | All tabs show similar offset | Within ±100ms |
| **Step Counter** | Step numbers at same time | Identical across tabs |
| **Snake Y Position** | Y values at same step | Within ±2 units |
| **Column Index** | Current column | Identical across tabs |
| **Seed Status** | Seed=YES or NO | Same for all tabs |

**Example of PERFECT SYNC:**

**Tab 1 Console:**
```
[SYNC] Step=180, Column=3, Y=48.75, Seed=YES
[SYNC] Step=240, Column=4, Y=55.21, Seed=YES
```

**Tab 2 Console:**
```
[SYNC] Step=180, Column=3, Y=48.75, Seed=YES
[SYNC] Step=240, Column=4, Y=55.21, Seed=YES
```
☝️ **Identical Y values = Perfect synchronization!**

---

## Manual Visual Test

1. Watch the snake in all windows simultaneously
2. The snake should:
   - Follow **identical paths** (same curves)
   - Reach boxes at the **same moment**
   - Have **same Y position** when at same X position

---

## Advanced Test: Record and Compare

### Option 1: Manual Recording
Record 10 consecutive sync logs from each tab and compare Y values:

```
// Tab 1
Step=0,   Y=50.00
Step=60,  Y=47.32
Step=120, Y=51.88
Step=180, Y=49.15
Step=240, Y=54.03

// Tab 2
Step=0,   Y=50.00  ✅ Match
Step=60,  Y=47.32  ✅ Match
Step=120, Y=51.88  ✅ Match
Step=180, Y=49.15  ✅ Match
Step=240, Y=54.03  ✅ Match
```

### Option 2: Automated Recording
Paste this in browser console to record 30 seconds of data:

```javascript
const syncData = [];
const originalLog = console.log;
console.log = function(...args) {
  if (args[0]?.includes('[SYNC]')) {
    syncData.push(args[0]);
  }
  originalLog.apply(console, args);
};

setTimeout(() => {
  console.log = originalLog;
  console.log('=== SYNC DATA RECORDED ===');
  syncData.forEach(line => console.log(line));
  console.log('=== END DATA ===');
  console.log(`Total samples: ${syncData.length}`);
}, 30000);

console.log('Recording for 30 seconds...');
```

Then compare the output from multiple tabs.

---

## Common Issues

### Issue: Different Y values across tabs
**Cause:** Clock offset too large or VRF seeds not matching
**Fix:** Refresh both tabs to resync clocks

### Issue: No [SYNC] logs appearing
**Cause:** Game not started or console not open
**Fix:** Make sure canvas is visible and game is running

### Issue: One tab shows Seed=NO
**Cause:** Tab joined mid-game, seed buffer not yet filled
**Fix:** Wait 10 seconds for seeds to populate

---

## Expected Performance

- **Path Identity:** 100% identical snake paths across all clients
- **Y Position Accuracy:** Within ±0.1 units (pixel-perfect)
- **Clock Drift:** <50ms over 1-hour session
- **Frame Timing:** Snake reaches boxes within ±16ms (1 frame @ 60fps)

---

## Troubleshooting

### Server logs show "using fallback"
- **Status:** Working for testing (deterministic fallback)
- **Impact:** Synchronization still works perfectly
- **To fix for production:** Configure Magic Block VRF oracle

### Different snake paths in different tabs
1. Check clock offset: Should be <200ms
2. Refresh both tabs to resync
3. Check server is running and processing columns
4. Verify both tabs receiving same VRF seeds

### Tabs desynchronize after 10+ minutes
- Normal clock drift detected
- Heartbeat should auto-correct every 5 seconds
- Check console for "Clock drift detected" messages
