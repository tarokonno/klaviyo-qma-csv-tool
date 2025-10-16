qma-to-csv-tool

A simple Express server that calls Klaviyo Query Metric Aggregates API and returns CSV.

Setup
1) Copy .env.example to .env and set KLAVIYO_PRIVATE_API_KEY
2) npm install
3) npm run start (or npm run dev)

Endpoint
- POST /metrics/csv – Body defaults to provided payload if omitted. Responds with text/csv.

Docs
- Klaviyo Query Metric Aggregates: https://developers.klaviyo.com/en/reference/query_metric_aggregates
