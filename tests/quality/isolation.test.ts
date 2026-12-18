/** The isolation preload itself: it must refuse what it promises to refuse. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MongoClient } from 'mongodb';
import { IsolationError, mongoHosts } from './isolation.mjs';

test('fetch to the real ERP or any other host is refused before it is sent', async () => {
  for (const url of ['https://newerp.kluniversity.in/index.php', 'https://y25btech.klef.in/', 'https://example.com/']) {
    await assert.rejects(fetch(url), (e: Error) => e instanceof IsolationError, url);
  }
});

test('MongoDB clients for anything but localhost are refused', async () => {
  for (const uri of ['mongodb+srv://u:p@cluster0.example.mongodb.net/skipwise', 'mongodb://db.example.com:27017', 'mongodb://127.0.0.1:1,db.example.com:2']) {
    await assert.rejects(new MongoClient(uri, { serverSelectionTimeoutMS: 200 }).connect(), (e: Error) => e instanceof IsolationError, uri);
  }
  assert.deepEqual(mongoHosts('mongodb://a:b@127.0.0.1:27017,localhost:2/x?y=1'), ['127.0.0.1', 'localhost']);
});
