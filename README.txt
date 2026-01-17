RUN
1) npm install
2) copy .env.example -> .env and fill values
3) npm run dev
4) open http://localhost:3005/ for the UI

Endpoints
- http://localhost:3005/health
- http://localhost:3005/sse/updates
- http://localhost:3005/api/v1/latest/summary
- http://localhost:3005/api/v1/debug/chain
- http://localhost:3005/api/v1/debug/write
- http://localhost:3005/ (UI dashboard)

Notes
- DB path defaults to ./data/app.sqlite
- Schema auto-runs from src/schema.p0.sql on startup
