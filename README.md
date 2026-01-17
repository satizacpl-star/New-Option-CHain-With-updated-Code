# Option Chain Monitor

Live snapshot of walls, seller flow, and clustering for option chain analysis.

![Status](https://img.shields.io/badge/status-active-success)
![Node](https://img.shields.io/badge/node-22.x-blue)

## Features

- **Real-time Option Chain Monitoring** - Live data from Dhan API
- **Wall Detection** - Identify significant OI walls
- **Seller Flow Analysis** - Track dominant seller pressure
- **Cluster Detection** - Find strike clustering patterns
- **Reversal Engine** - Seller-failure based reversal signals
- **Execution Guards** - Spread, OI, volume, and slippage filters
- **Live Dashboard** - Real-time UI with auto-refresh

## Quick Start

### 1. Prerequisites
- Node.js 22.x or higher
- Dhan trading account with API access
- Active market data subscription

### 2. Get Dhan API Credentials
1. Log in to [Dhan MyAccount](https://myaccount.dhan.co/)
2. Navigate to API section
3. Copy your **Client ID** and **Access Token**

### 3. Setup
```bash
# Clone the repository
git clone https://github.com/satizvlr/MVP_optionchain.git
cd MVP_optionchain

# Install dependencies
npm install

# Create environment file
cp .env.example .env

# Edit .env and add your credentials
nano .env
```

### 4. Configure .env
```bash
# Required
DHAN_CLIENT_ID=your_client_id_here
DHAN_ACCESS_TOKEN=your_access_token_here
EXPIRY=2026-01-13  # Set to upcoming option expiry date
```

### 5. Run
```bash
# Development mode
npm run dev

# Production mode
npm start
```

### 6. Access
Open http://localhost:3005 in your browser

## Verify Setup

Check if the application is working:

```bash
# Health check
curl http://localhost:3005/health

# Detailed status
curl http://localhost:3005/api/v1/status
```

**Healthy response:**
```json
{
  "ok": true,
  "status": {
    "lastPollSuccess": true,
    "hasDataInCache": true,
    "lastError": null
  }
}
```

## Troubleshooting

### "No data" showing in UI?

**Most common causes:**

1. **Missing API credentials** - Check `.env` file
2. **Wrong expiry date** - Update `EXPIRY` to upcoming expiry
3. **Market is closed** - Data only available during market hours (9:15 AM - 3:30 PM IST)
4. **Invalid credentials** - Verify on Dhan portal

**Quick fix:**
```bash
# Check status endpoint for error details
curl http://localhost:3005/api/v1/status

# Check health endpoint
curl http://localhost:3005/health
```

See [SETUP_GUIDE.md](SETUP_GUIDE.md) for detailed troubleshooting.

## API Endpoints

### Main Endpoints
- `GET /` - Web UI dashboard
- `GET /health` - Health check with status
- `GET /api/v1/status` - Detailed system status
- `GET /api/v1/latest` - Complete snapshot
- `GET /api/v1/latest/summary` - Summary only
- `GET /api/v1/latest/option-chain` - Option chain data
- `GET /sse/updates` - Server-sent events

### Debug Endpoints
- `GET /api/v1/debug/chain` - Raw chain data
- `GET /api/v1/poll/trigger` - Manual poll trigger

## Configuration

Key environment variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `DHAN_CLIENT_ID` | - | Dhan client ID (required) |
| `DHAN_ACCESS_TOKEN` | - | Dhan access token (required) |
| `EXPIRY` | - | Option expiry date YYYY-MM-DD (required) |
| `UNDERLYING_NAME` | NIFTY | Underlying asset |
| `POLL_SEC` | 60 | Polling interval in seconds |
| `ATM_WINDOW` | 5 | Strikes around ATM |
| `PORT` | 3005 | Server port |

See `.env.example` for all options.

## Architecture

```
Dhan API → Poller → SQLite DB → API Routes → Frontend UI
                ↓
           SSE Stream (real-time updates)
```

**Components:**
- **Poller** (`src/core/poller.js`) - Fetches data from Dhan API
- **Database** (`data/app.sqlite`) - Stores time-series data
- **Engines** (`src/engines/`) - Wall, cluster, seller flow detection
- **API** (`src/routes/api.js`) - REST endpoints
- **UI** (`src/ui/public/`) - Dashboard frontend

## Data Flow

1. **Poller** fetches option chain from Dhan API every `POLL_SEC` seconds
2. **Data** is processed and stored in SQLite database
3. **Engines** compute walls, clusters, seller flow
4. **API** serves data to frontend
5. **UI** auto-refreshes every 30 seconds
6. **SSE** provides real-time updates

## Documentation

- [SETUP_GUIDE.md](SETUP_GUIDE.md) - Detailed setup and troubleshooting
- [README.txt](README.txt) - Quick reference

## Requirements

- **Node.js** 22.x or higher
- **Dhan API** credentials
- **Market data** subscription
- **Trading hours** for live data

## License

MIT

## Support

For issues:
1. Check [SETUP_GUIDE.md](SETUP_GUIDE.md) troubleshooting section
2. Verify Dhan API status
3. Check console logs for errors
4. Ensure market is open and expiry is valid

## Security

⚠️ **Never commit `.env` file**  
⚠️ **Keep access tokens secure**  
⚠️ **Rotate credentials periodically**
