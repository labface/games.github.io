# OverTake relay

A tiny WebSocket relay for OverTake's online mode, on AWS (API Gateway WebSocket API, one Lambda, one DynamoDB table).

Players connect to each other directly (WebRTC) wherever their networks allow. The relay introduces them
(`sig` messages, about 10 to 20 per player), and carries the whole race only for players whose networks block direct links.

## Files

- `src/core.mjs`: the rules (checks, rate limits, routing), with nothing AWS-specific in it.
- `src/handler.mjs`: runs those rules on Lambda; also holds the kill switch.
- `template.yaml`: the CloudFormation stack (API, Lambdas, table, alarms, kill switch, budget).
- `deploy.sh`: creates or updates the stack and uploads the code.
- `dev/server.mjs`: a local stand-in relay that also serves the game, for testing without AWS.
- `test.mjs`: tests of the rules (`node --test test.mjs`).

## Safeguards

- **Connect:** the `Origin` header must be in `AllowedOrigins`. Room and player id must match the game's formats.
  At most 8 players a room, 4 connections an IP address, and 400 connections in all.
- **Each message:** at most 16 KB, valid JSON of a known type, and `from` must be the sender's own id. Only the room's
  host may send `lobby`, `start`, `snap`, `ev` and `full`. 40 messages a second a connection (burst 60), and a
  connection that keeps going over is cut.
- **Routing:** guest messages go only to the host; `sig` only to the one player named.
- **Account:** API Gateway throttles at 300 messages a second (burst 500), and `$connect` at 5 a second.
- **Kill switch:** more than 200,000 messages an hour (about $0.20), more than 5,000 connections an hour, or the
  monthly budget passing 100% runs `overtake-relay-kill`. It refuses new connections, throttles the API to 0 and
  drops everyone. Alerts are emailed to the address you deploy with.
- **Budget:** $10 a month; emails at 50%, 80% and a forecast over 100%.

## Set up (once)

1. In the management account, create a member account in the organization (AWS Organizations, Add an AWS account),
   for example named `overtake-relay`.
2. In IAM Identity Center, give yourself a permission set on it (AdministratorAccess is simplest for the first
   deploy), then add a profile on the Mac:
   ```bash
   aws configure sso --profile overtake-relay
   ```
3. Deploy, allowing localhost too while testing:
   ```bash
   AWS_PROFILE=overtake-relay ORIGINS="https://labface.github.io,http://localhost:*" ./deploy.sh you@example.com
   ```
   Confirm the "AWS Notification - Subscription Confirmation" email, or alerts will not arrive.
4. Test: open the game with `?relay=wss://…` (the URL deploy.sh prints) in two browsers on different networks,
   such as a laptop and a phone on mobile data. Add `&p2p=0` on one to test the relay-only path.
5. Go live: set `NET_RELAY` in OverTake.html to that URL, publish it, then re-deploy without the localhost origin.

## Test locally (no AWS)

```bash
cd dev && npm install && node server.mjs
```
Open http://localhost:8787/?relay=ws://localhost:8787 in two tabs, host in one and join in the other.
http://localhost:8787/stats shows what went through the relay.

## Reopen after the kill switch

```bash
AWS_PROFILE=overtake-relay ./reopen.sh
```

## Take it all down

```bash
AWS_PROFILE=overtake-relay aws cloudformation delete-stack --stack-name overtake-relay
```
