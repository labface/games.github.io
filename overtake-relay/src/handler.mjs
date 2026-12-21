// AWS adapter for core.mjs: API Gateway WebSocket routes ($connect, $disconnect, $default) and the kill switch.
// Node.js 22 on Lambda ships the AWS SDK v3, so there is nothing to bundle.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, DeleteCommand, QueryCommand, UpdateCommand, TransactWriteCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ApiGatewayManagementApiClient, PostToConnectionCommand, DeleteConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { ApiGatewayV2Client, UpdateStageCommand } from '@aws-sdk/client-apigatewayv2';
import { onConnect, onDisconnect, onMessage } from './core.mjs';

const T = process.env.TABLE;
const ORIGINS = (process.env.ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const ttl = () => Math.floor(Date.now() / 1000) + 3 * 3600;

// small caches in the warm Lambda: connection records never change; rooms and hosts are re-read after a second
const connC = new Map(), roomC = new Map(), hostC = new Map();
let closedC = { v: false, at: 0 };
const fresh = (e, ms) => e && Date.now() - e.at < ms;

const store = {
  async isClosed() {
    if (fresh(closedC, 10000)) return closedC.v;
    const r = await db.send(new GetCommand({ TableName: T, Key: { pk: 'S', sk: 'closed' } }));
    closedC = { v: !!r.Item?.on, at: Date.now() }; return closedC.v;
  },
  async members(room) {
    const e = roomC.get(room); if (fresh(e, 1000)) return e.v;
    const r = await db.send(new QueryCommand({ TableName: T, KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': 'R#' + room } }));
    const v = (r.Items || []).map(i => ({ cid: i.sk, pid: i.pid }));
    roomC.set(room, { v, at: Date.now() }); if (roomC.size > 2000) roomC.clear(); return v;
  },
  async ipCount(ip) {
    const r = await db.send(new QueryCommand({ TableName: T, KeyConditionExpression: 'pk = :p', ExpressionAttributeValues: { ':p': 'I#' + ip }, Select: 'COUNT' }));
    return r.Count || 0;
  },
  async addTotal(d, max) {
    try {
      await db.send(new UpdateCommand({ TableName: T, Key: { pk: 'S', sk: 'total' }, UpdateExpression: 'ADD n :d',
        ...(d > 0 ? { ConditionExpression: 'attribute_not_exists(n) OR n < :max', ExpressionAttributeValues: { ':d': d, ':max': max } } : { ExpressionAttributeValues: { ':d': d } }) }));
      return true;
    } catch (e) { if (e.name === 'ConditionalCheckFailedException') return false; throw e }
  },
  async addConn({ cid, room, pid, ip }) {
    const t = ttl();
    await db.send(new TransactWriteCommand({ TransactItems: [
      { Put: { TableName: T, Item: { pk: 'C#' + cid, sk: '-', room, pid, ip, ttl: t } } },
      { Put: { TableName: T, Item: { pk: 'R#' + room, sk: cid, pid, ttl: t } } },
      { Put: { TableName: T, Item: { pk: 'I#' + ip, sk: cid, ttl: t } } },
    ] }));
    roomC.delete(room);
  },
  async conn(cid) {
    if (connC.has(cid)) return connC.get(cid);
    const r = await db.send(new GetCommand({ TableName: T, Key: { pk: 'C#' + cid, sk: '-' } }));
    const v = r.Item ? { cid, room: r.Item.room, pid: r.Item.pid, ip: r.Item.ip } : null;
    if (v) { connC.set(cid, v); if (connC.size > 5000) connC.clear() }
    return v;
  },
  async delConn(c) {
    await db.send(new TransactWriteCommand({ TransactItems: [
      { Delete: { TableName: T, Key: { pk: 'C#' + c.cid, sk: '-' } } },
      { Delete: { TableName: T, Key: { pk: 'R#' + c.room, sk: c.cid } } },
      { Delete: { TableName: T, Key: { pk: 'I#' + c.ip, sk: c.cid } } },
    ] }));
    connC.delete(c.cid); roomC.delete(c.room);
  },
  async host(room) {
    const e = hostC.get(room); if (fresh(e, 1000)) return e.v;
    const r = await db.send(new GetCommand({ TableName: T, Key: { pk: 'H#' + room, sk: '-' } }));
    const v = r.Item?.cid || null; hostC.set(room, { v, at: Date.now() }); if (hostC.size > 2000) hostC.clear(); return v;
  },
  // onlyIfNone: claim the room for cid unless it already has a host
  async setHost(room, cid, onlyIfNone) {
    hostC.delete(room);
    if (!cid) { await db.send(new DeleteCommand({ TableName: T, Key: { pk: 'H#' + room, sk: '-' } })); return true }
    try {
      await db.send(new PutCommand({ TableName: T, Item: { pk: 'H#' + room, sk: '-', cid, ttl: ttl() },
        ...(onlyIfNone ? { ConditionExpression: 'attribute_not_exists(pk)' } : {}) }));
      return true;
    } catch (e) { if (e.name === 'ConditionalCheckFailedException') return false; throw e }
  },
};

let mgmt;
const io = ctx => {
  mgmt ||= new ApiGatewayManagementApiClient({ endpoint: `https://${ctx.domainName}/${ctx.stage}` });
  return {
    async post(cid, body) {
      try { await mgmt.send(new PostToConnectionCommand({ ConnectionId: cid, Data: body })); return 'ok' }
      catch (e) { if (e.name === 'GoneException' || e.$metadata?.httpStatusCode === 410) return 'gone'; throw e }
    },
    async cut(cid) { try { await mgmt.send(new DeleteConnectionCommand({ ConnectionId: cid })) } catch { } },
  };
};

export async function relay(event) {
  const ctx = event.requestContext, cid = ctx.connectionId;
  if (ctx.routeKey === '$connect') {
    const q = event.queryStringParameters || {}, h = event.headers || {};
    const r = await onConnect(store, { cid, room: q.room, id: q.id, ip: ctx.identity?.sourceIp || '?', origin: h.Origin || h.origin }, { origins: ORIGINS });
    if (!r.ok) console.log('reject', r.why, ctx.identity?.sourceIp);
    return { statusCode: r.ok ? 200 : r.status };
  }
  if (ctx.routeKey === '$disconnect') { await onDisconnect(store, cid); return { statusCode: 200 } }
  const r = await onMessage(store, io(ctx), cid, event.isBase64Encoded ? null : event.body);
  if (r.startsWith('cut')) console.log(r, cid);
  return { statusCode: 200 };
}

// The kill switch: the message alarm (through SNS) or a person (aws lambda invoke) calls this.
// It refuses new connections, throttles the stage to zero and drops every open connection.
// To reopen: see README.md.
export async function kill() {
  await db.send(new PutCommand({ TableName: T, Item: { pk: 'S', sk: 'closed', on: true, at: new Date().toISOString() } }));
  await new ApiGatewayV2Client({}).send(new UpdateStageCommand({ ApiId: process.env.API_ID, StageName: process.env.STAGE,
    DefaultRouteSettings: { ThrottlingRateLimit: 0, ThrottlingBurstLimit: 0 } }));
  const m = new ApiGatewayManagementApiClient({ endpoint: process.env.WS_ENDPOINT });
  let start, n = 0;
  do {
    const r = await db.send(new ScanCommand({ TableName: T, FilterExpression: 'begins_with(pk, :c)', ExpressionAttributeValues: { ':c': 'C#' }, ExclusiveStartKey: start }));
    for (const i of r.Items || []) { try { await m.send(new DeleteConnectionCommand({ ConnectionId: i.pk.slice(2) })); n++ } catch { } }
    start = r.LastEvaluatedKey;
  } while (start);
  console.log('relay closed; connections dropped:', n);
  return { closed: true, dropped: n };
}
