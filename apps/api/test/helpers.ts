import { CreateTableCommand, DynamoDBClient } from '@aws-sdk/client-dynamodb';
import type { AddressInfo } from 'node:net';
import type { Shelter } from '@alaav/core';
import { DynamoStore } from '../src/store/dynamo.js';

process.env.ALAAV_QUIET_LOGS = 'true';

export function shelter(id: string, men: number, extra: Partial<Shelter> = {}): Shelter {
  return {
    shelterId: id,
    name: id,
    area: 'test',
    location: { lat: 28.6, lng: 77.2 },
    capacity: { men, women: 2, family: 0 },
    available: { men, women: 2, family: 0 },
    wheelchairAccessible: true,
    medicalDesk: false,
    holds: {},
    version: 0,
    updatedAt: new Date(0).toISOString(),
    ...extra,
  };
}

/**
 * Spins up dynalite (an in-process DynamoDB implementation on LevelDB/memdown) and creates the same
 * tables/GSI as infra/template.yaml, so DynamoStore runs real conditional-write semantics in CI.
 */
export async function startDynalite() {
  // dynalite ships CommonJS without types.
  const dynalite = (await import('dynalite')).default as unknown as (opts: object) => import('node:http').Server;
  const server = dynalite({ createTableMs: 0, deleteTableMs: 0, updateTableMs: 0 });
  await new Promise<void>((res) => server.listen(0, res));
  const port = (server.address() as AddressInfo).port;
  const endpoint = `http://127.0.0.1:${port}`;
  const cfg = { endpoint, region: 'ap-south-1', credentials: { accessKeyId: 'x', secretAccessKey: 'x' } };
  const client = new DynamoDBClient(cfg);
  const suffix = Math.random().toString(36).slice(2, 7);
  const tables = { shelters: `shelters-${suffix}`, requests: `requests-${suffix}`, events: `events-${suffix}` };
  await client.send(
    new CreateTableCommand({
      TableName: tables.shelters,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [{ AttributeName: 'shelterId', AttributeType: 'S' }],
      KeySchema: [{ AttributeName: 'shelterId', KeyType: 'HASH' }],
    }),
  );
  await client.send(
    new CreateTableCommand({
      TableName: tables.requests,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: 'requestId', AttributeType: 'S' },
        { AttributeName: 'status', AttributeType: 'S' },
        { AttributeName: 'createdAt', AttributeType: 'S' },
      ],
      KeySchema: [{ AttributeName: 'requestId', KeyType: 'HASH' }],
      GlobalSecondaryIndexes: [
        {
          IndexName: 'byStatus',
          KeySchema: [
            { AttributeName: 'status', KeyType: 'HASH' },
            { AttributeName: 'createdAt', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
        },
      ],
    }),
  );
  await client.send(
    new CreateTableCommand({
      TableName: tables.events,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: [
        { AttributeName: 'day', AttributeType: 'S' },
        { AttributeName: 'sk', AttributeType: 'S' },
      ],
      KeySchema: [
        { AttributeName: 'day', KeyType: 'HASH' },
        { AttributeName: 'sk', KeyType: 'RANGE' },
      ],
    }),
  );
  const store = new DynamoStore(tables, cfg);
  return { store, close: () => new Promise<void>((res) => server.close(() => res())) };
}
