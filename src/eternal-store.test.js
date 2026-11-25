import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonicalPhone, phoneVariants, guestMatches, openStore } from './eternal-store.js';

test('Mexican phone variants are equivalent; LIDs alone are not trusted',()=>{
  assert.equal(canonicalPhone('+525512345678'),'525512345678');
  assert.equal(canonicalPhone('5215512345678'),'525512345678');
  assert.deepEqual(phoneVariants('525512345678'),['525512345678','5215512345678']);
  assert.equal(canonicalPhone('1234'),null);
  assert.equal(canonicalPhone('52 5512345678'),null);
  assert.equal(guestMatches(['5215512345678@s.whatsapp.net'],['525512345678']),true);
  assert.equal(guestMatches(['525512345678@lid'],['525512345678']),false);
  assert.equal(guestMatches(['525512345679@s.whatsapp.net'],['525512345678']),false);
});
test('Persistent allowlist and concurrent counters',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'eternal-test-'));
  try {
    const path=join(dir,'store.json'),s=await openStore(path);
    assert.equal(s.snapshot().guests.length,0);
    assert.equal(await s.add('525512345678'),true);
    assert.equal(await s.add('525512345678'),false);
    await assert.rejects(s.add('invalid'));
    await Promise.all(Array.from({length:10},()=>s.record('audio')));
    await s.record('silent');
    const reopened=await openStore(path);
    assert.equal(reopened.snapshot().stats.audio,10);
    assert.equal(reopened.snapshot().stats.silent,1);
    assert.equal(await reopened.remove('525512345678'),true);
    assert.deepEqual((await openStore(path)).snapshot().guests,[]);
    await assert.rejects(reopened.record('bad'));
  } finally {await rm(dir,{recursive:true,force:true});}
});
