import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

export async function verifyGameRetention({scope,fixturePath,screenshot,rpc,evaluate,request,data,waitFor,clickNav}) {
  assert.equal(basename(fixturePath), 'nexus.sqlite');
  assert.match(basename(dirname(fixturePath)), /^focused-[a-f0-9]{32}$/);
  const db = new DatabaseSync(fixturePath, {timeout:5000});
  const sessions = () => db.prepare('SELECT id FROM gaming_sessions ORDER BY id').all().map(r => r.id);
  const rows = () => db.prepare('SELECT count(*) AS n FROM gaming_samples').get().n;
  const audit = () => db.prepare("SELECT action FROM optimization_logs WHERE target='游戏记录' ORDER BY id").all().map(r => r.action);
  const exported = async () => {
    const file = await data('export_history');
    assert.equal(dirname(file), dirname(fixturePath));
    return JSON.parse(readFileSync(file,'utf8')).gaming_sessions;
  };
  const query = "document.querySelector('select[aria-label=游戏记录保留期]')";
  const dialog = "document.querySelector('[role=alertdialog]')";
  const choose = async days => {
    await waitFor(`${query} && !${query}.disabled && !${dialog}`);
    await evaluate(`{ const s=${query}; s.scrollIntoView({block:'center'}); s.value='${days}'; s.dispatchEvent(new Event('change',{bubbles:true})); }`);
    await waitFor(`${dialog}?.innerText.includes('更改游戏记录保留期')`);
  };
  const click = async label => {
    await evaluate(`[...${dialog}.querySelectorAll('button')].find(b=>b.textContent==='${label}').click()`);
    await waitFor(`!${dialog} && !${query}.disabled`);
  };
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 14);
    if (scope === 'recordings-restart') {
      assert.equal(await data('game_retention'), 30);
      assert.equal((await data('settings')).paused, true);
      for (let i=0; i<60 && sessions().includes(5); i++) await delay(250);
      assert.deepEqual(sessions(), [3,4]);
      assert.equal(rows(), 1);
      assert.deepEqual(audit(), ['调整游戏记录保留期','清理过期游戏记录']);
      assert.deepEqual((await exported()).map(s => [s.id,s.samples.length]), [[4,1],[3,1]]);
      await clickNav('设置');
      await waitFor(`${query}?.value === '30'`);
      await choose(0);
      assert.ok((await evaluate(`${dialog}.innerText`)).includes('本次不会清除任何记录'));
      await click('确认更改');
      assert.equal(await data('game_retention'), 0);
      assert.deepEqual(sessions(), [3,4]);
      console.log('PASS paused restart pruned one expired session, preserved recent and interrupted recordings, export and opt-out');
      return;
    }
    assert.equal(await data('game_retention'), 0);
    assert.deepEqual(sessions(), []);
    const settings = await data('settings');
    await data('save_settings',{value:{...settings,paused:true,animations:false}});
    const now = Date.now();
    const old = now - 60*86400000;
    const add = db.prepare('INSERT INTO gaming_sessions(id,started,ended,process,samples) VALUES(?,?,?,?,?)');
    const sample = db.prepare("INSERT INTO gaming_samples(session_id,payload) VALUES(?,?)");
    add.run(1,old-100,old,'legacy.exe','[{"at":1},{"at":2}]');
    add.run(2,old-200,old,'modern.exe','[]');
    sample.run(2,'{"at":3}');
    add.run(3,now-100,now,'recent.exe','[{"at":4}]');
    add.run(4,old,null,'interrupted.exe','[]');
    sample.run(4,'{"at":5}');
    const commit = (batch,confirmed=true) => request('set_game_retention',{batch,confirmed});
    const preview = days => data('preview_game_retention',{days});
    assert.equal((await request('preview_game_retention',{days:7})).success,false);
    const first = await preview(30);
    assert.deepEqual([first.review.sessions,first.review.samples], [2,3]);
    assert.equal((await commit(first.batch,false)).success,false);
    assert.equal((await commit(first.batch)).success,false);
    const second = await preview(90);
    const third = await preview(30);
    assert.equal((await commit(second.batch)).success,false);
    sample.run(2,'{"at":6}');
    assert.equal((await commit(third.batch)).success,false);
    assert.equal((await commit(third.batch)).success,false);
    assert.equal(await data('game_retention'), 0);
    console.log('PASS unsupported, unconfirmed, superseded, changed and replayed recording previews rejected');
    await clickNav('设置');
    await waitFor(`${query}?.value === '0'`);
    await choose(30);
    assert.ok((await evaluate(`${dialog}.innerText`)).includes('2 次会话、4 条采样'));
    if (screenshot && screenshot !== '-') {
      const shot = await rpc('Page.captureScreenshot',{format:'png'});
      writeFileSync(screenshot, Buffer.from(shot.data,'base64'));
    }
    await click('取消');
    assert.equal((await commit(third.batch+1)).success,false);
    await choose(30);
    await rpc('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await rpc('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await waitFor(`!${dialog} && ${query}.value === '0'`);
    assert.equal((await commit(third.batch+2)).success,false);
    assert.equal(await data('game_retention'), 0);
    assert.deepEqual(sessions(), [1,2,3,4]);
    assert.deepEqual(audit(), []);
    assert.deepEqual((await exported()).map(s=>s.samples.length), [1,1,2,2]);
    console.log('PASS Cancel and Escape revoked the outstanding batch and preserved the full export');
    await choose(30);
    await click('确认并永久清除');
    assert.equal(await data('game_retention'), 30);
    assert.deepEqual(sessions(), [3,4]);
    assert.equal(rows(), 1);
    assert.equal((await request('game_samples',{id:1})).success,false);
    assert.deepEqual(audit(), ['调整游戏记录保留期']);
    assert.equal((await data('settings')).audit_retention, settings.audit_retention);
    assert.equal((await data('settings')).retention, settings.retention);
    add.run(5,old-200,old,'restart.exe','[]');
    sample.run(5,'{"at":7}');
    console.log('PASS dialog cancel preserved all sessions, confirmed exactly 2 recordings and 4 samples, independent audit and performance periods');
  } finally {
    db.close();
  }
}
